import * as vscode from 'vscode';
import { TimelineIssue, TimelineRecord } from '../api/types';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { log } from '../util/log';
import { cleanLogText, findLogLocations, workspaceCandidates } from './pipelineModel';

export const LOG_SCHEME = 'ado-log';

export function logUri(buildId: number, logId: number, name: string, final: boolean): vscode.Uri {
  const safe = name.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'log';
  return vscode.Uri.from({ scheme: LOG_SCHEME, path: `/${buildId}/${logId}/${safe}.log`, query: final ? 'final' : '' });
}

function parseLogUri(uri: vscode.Uri): { buildId: number; logId: number; final: boolean } | undefined {
  const m = /^\/(\d+)\/(\d+)\//.exec(uri.path);
  return m ? { buildId: Number(m[1]), logId: Number(m[2]), final: uri.query === 'final' } : undefined;
}

/** Serves step logs as read-only documents (".log" so VS Code applies log highlighting). */
export class LogContentProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  private readonly cache = new Map<string, string>();

  constructor(private readonly connections: ConnectionManager) {}

  dispose(): void {
    this.emitter.dispose();
  }

  /** Re-reads a log that is still being written. */
  refresh(uri: vscode.Uri): void {
    this.cache.delete(uri.toString());
    this.emitter.fire(uri);
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const cached = this.cache.get(uri.toString());
    if (cached !== undefined) {
      return cached;
    }
    const params = parseLogUri(uri);
    const conn = this.connections.connection;
    if (!params || !conn) {
      return 'Not connected to Azure DevOps.';
    }
    try {
      const text = cleanLogText(await conn.client.getBuildLog(params.buildId, params.logId));
      if (params.final) {
        this.cache.set(uri.toString(), text);
      }
      return text;
    } catch (e) {
      log.error(`Could not load log ${params.logId} of run ${params.buildId}`, e);
      return `Could not load the log: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
}

class LocationLink extends vscode.DocumentLink {
  constructor(
    range: vscode.Range,
    readonly rawPath: string,
    readonly line: number,
    readonly column: number | undefined,
  ) {
    super(range);
    this.tooltip = 'Open file in workspace';
  }
}

/** Makes file:line references in logs clickable. Targets are resolved lazily, on click. */
export class LogLinkProvider implements vscode.DocumentLinkProvider<LocationLink> {
  constructor(private readonly resolver: LocationResolver) {}

  provideDocumentLinks(document: vscode.TextDocument): LocationLink[] {
    const links: LocationLink[] = [];
    const max = Math.min(document.lineCount, 50_000);
    for (let i = 0; i < max && links.length < 5000; i++) {
      const text = document.lineAt(i).text;
      if (text.length > 2000) {
        continue;
      }
      for (const loc of findLogLocations(text)) {
        links.push(new LocationLink(new vscode.Range(i, loc.start, i, loc.end), loc.path, loc.line, loc.column));
      }
    }
    return links;
  }

  async resolveDocumentLink(link: LocationLink): Promise<LocationLink> {
    const uri = await this.resolver.resolve(link.rawPath, false);
    if (uri) {
      link.target = uri.with({ fragment: `L${link.line}${link.column ? `,${link.column}` : ''}` });
    } else {
      const args = encodeURIComponent(JSON.stringify([link.rawPath, link.line, link.column]));
      link.target = vscode.Uri.parse(`command:adoWorkbench.pipelines.openLocation?${args}`);
    }
    return link;
  }
}

/** Maps a path printed by a build agent to a file in the local repository. */
export class LocationResolver {
  constructor(private readonly connections: ConnectionManager) {}

  async resolve(rawPath: string, interactive: boolean): Promise<vscode.Uri | undefined> {
    const root = this.connections.connection?.gitRepo.rootUri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!root) {
      return undefined;
    }
    for (const candidate of workspaceCandidates(rawPath)) {
      const uri = vscode.Uri.joinPath(root, ...candidate.split('/'));
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        if (stat.type & vscode.FileType.File) {
          return uri;
        }
      } catch {
        // not there; try the next candidate
      }
    }
    if (!interactive) {
      return undefined;
    }
    // Last resort: search by file name.
    const name = rawPath.replace(/\\/g, '/').split('/').pop();
    if (!name) {
      return undefined;
    }
    const matches = await vscode.workspace.findFiles(new vscode.RelativePattern(root, `**/${name}`), '**/node_modules/**', 20);
    if (matches.length <= 1) {
      return matches[0];
    }
    const pick = await vscode.window.showQuickPick(
      matches.map((uri) => ({ label: vscode.workspace.asRelativePath(uri), uri })),
      { title: `Which file is ${rawPath}?` },
    );
    return pick?.uri;
  }

  async open(rawPath: string, line: number, column?: number): Promise<void> {
    const uri = await this.resolve(rawPath, true);
    if (!uri) {
      void vscode.window.showWarningMessage(`Could not find ${rawPath} in the workspace.`);
      return;
    }
    const pos = new vscode.Position(Math.max(0, line - 1), Math.max(0, (column ?? 1) - 1));
    await vscode.window.showTextDocument(uri, { selection: new vscode.Range(pos, pos), preview: true });
  }
}

/** Opens a step log, optionally revealing a line (1-based) or the first line containing some text. */
export async function openLog(
  buildId: number,
  record: TimelineRecord,
  buildFinished: boolean,
  reveal?: { line?: number; text?: string },
): Promise<void> {
  if (!record.log) {
    void vscode.window.showInformationMessage(`"${record.name}" has no log yet.`);
    return;
  }
  try {
    const uri = logUri(buildId, record.log.id, record.name, buildFinished && record.state === 'completed');
    const doc = await vscode.workspace.openTextDocument(uri);
    let line: number | undefined;
    if (reveal?.line && reveal.line <= doc.lineCount) {
      line = reveal.line - 1;
    } else if (reveal?.text) {
      const needle = reveal.text.split('\n')[0].trim().slice(0, 120);
      for (let i = 0; i < doc.lineCount && needle; i++) {
        if (doc.lineAt(i).text.includes(needle)) {
          line = i;
          break;
        }
      }
    }
    const selection = line !== undefined ? new vscode.Range(line, 0, line, 0) : undefined;
    await vscode.window.showTextDocument(doc, { preview: true, selection });
  } catch (e) {
    showError(`Could not open the log for "${record.name}"`, e);
  }
}

/** Jumps from a failing step's issue to the source location, or to the log line if it has none. */
export async function openIssue(
  resolver: LocationResolver,
  buildId: number,
  record: TimelineRecord,
  issue: TimelineIssue,
  buildFinished: boolean,
): Promise<void> {
  const data = issue.data ?? {};
  if (data.sourcepath && data.linenumber) {
    const uri = await resolver.resolve(data.sourcepath, true);
    if (uri) {
      return resolver.open(data.sourcepath, Number(data.linenumber), data.columnnumber ? Number(data.columnnumber) : undefined);
    }
  }
  const fromMessage = findLogLocations(issue.message)[0];
  if (fromMessage) {
    const uri = await resolver.resolve(fromMessage.path, false);
    if (uri) {
      return resolver.open(fromMessage.path, fromMessage.line, fromMessage.column);
    }
  }
  return openLog(buildId, record, buildFinished, {
    line: data.logFileLineNumber ? Number(data.logFileLineNumber) : undefined,
    text: issue.message,
  });
}
