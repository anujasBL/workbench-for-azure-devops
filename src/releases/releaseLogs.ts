import * as vscode from 'vscode';
import { Release, ReleaseEnvironment } from '../api/types';
import { ConnectionManager } from '../connection';
import { cleanLogText, formatDuration } from '../pipelines/pipelineModel';
import { showError } from '../util/errors';
import { log } from '../util/log';
import { deploymentTasks, isActiveStage, lastAttempt, stageLogsUrl } from './releaseModel';

export const RELEASE_LOG_SCHEME = 'ado-release-log';

interface LogParams {
  releaseId: number;
  environmentId: number;
  phaseId: number;
  taskId: number;
  final: boolean;
}

function logUri(p: Omit<LogParams, 'final'>, name: string, final: boolean): vscode.Uri {
  const safe = name.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'log';
  return vscode.Uri.from({
    scheme: RELEASE_LOG_SCHEME,
    path: `/${p.releaseId}/${p.environmentId}/${p.phaseId}/${p.taskId}/${safe}.log`,
    query: final ? 'final' : '',
  });
}

function parse(uri: vscode.Uri): LogParams | undefined {
  const m = /^\/(\d+)\/(\d+)\/(\d+)\/(\d+)\//.exec(uri.path);
  return m
    ? { releaseId: Number(m[1]), environmentId: Number(m[2]), phaseId: Number(m[3]), taskId: Number(m[4]), final: uri.query === 'final' }
    : undefined;
}

const TASK_ICON: Record<string, string> = {
  succeeded: '$(pass)',
  success: '$(pass)',
  failed: '$(error)',
  failure: '$(error)',
  partiallySucceeded: '$(warning)',
  inProgress: '$(sync~spin)',
  canceled: '$(circle-slash)',
  skipped: '$(debug-step-over)',
};

/** Serves release task logs as read-only documents, like pipeline step logs. */
export class ReleaseLogProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  private readonly cache = new Map<string, string>();
  /** The service's own log URL for each document, when it gave one. */
  private readonly urls = new Map<string, string>();

  constructor(private readonly connections: ConnectionManager) {}

  dispose(): void {
    this.emitter.dispose();
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const key = uri.toString();
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const params = parse(uri);
    const conn = this.connections.connection;
    if (!params || !conn) {
      return 'Not connected to Azure DevOps.';
    }
    try {
      const text = cleanLogText(await conn.client.getReleaseTaskLog(params, this.urls.get(key)));
      if (params.final) {
        this.cache.set(key, text);
      }
      return text;
    } catch (e) {
      log.error(`Could not load the log of release task ${params.taskId}`, e);
      return `Could not load the log: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** Lists the tasks of a stage's latest deployment and opens the chosen task's log. */
  async pickAndOpen(release: Release, env: ReleaseEnvironment): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    const tasks = deploymentTasks(env);
    const browser = { label: '$(link-external) Open the logs in the browser', task: undefined };
    if (tasks.length === 0) {
      const open = await vscode.window.showInformationMessage(`${env.name} has no deployment logs yet.`, 'Open in Browser');
      if (open) {
        await vscode.env.openExternal(vscode.Uri.parse(stageLogsUrl(conn.remote.orgUrl, conn.client.project, release.id, env.id)));
      }
      return;
    }
    const attempt = lastAttempt(env)?.attempt;
    const failed = tasks.find((t) => t.task.status === 'failed' || t.task.status === 'failure');
    const pick = await vscode.window.showQuickPick(
      [
        ...tasks.map((t) => ({
          label: `${TASK_ICON[t.task.status ?? ''] ?? '$(circle-outline)'} ${t.task.name}`,
          description: [t.jobName && t.jobName !== t.phaseName ? `${t.phaseName} › ${t.jobName}` : t.phaseName, formatDuration(t.task.startTime, t.task.finishTime)]
            .filter(Boolean)
            .join(' · '),
          picked: t === failed,
          task: t,
        })),
        browser,
      ],
      {
        title: `Logs of ${release.name} › ${env.name}${attempt && attempt > 1 ? ` (attempt ${attempt})` : ''}`,
        placeHolder: failed ? `Select a task (${failed.task.name} failed)` : 'Select a task',
        matchOnDescription: true,
      },
    );
    if (!pick) {
      return;
    }
    if (!pick.task) {
      await vscode.env.openExternal(vscode.Uri.parse(stageLogsUrl(conn.remote.orgUrl, conn.client.project, release.id, env.id)));
      return;
    }
    const t = pick.task;
    const final = !isActiveStage(env) && !!t.task.finishTime;
    const uri = logUri({ releaseId: release.id, environmentId: env.id, phaseId: t.phaseId, taskId: t.task.id }, t.task.name, final);
    if (t.task.logUrl) {
      this.urls.set(uri.toString(), t.task.logUrl);
    }
    if (!final) {
      // A running task's log grows: read it afresh each time it is opened.
      this.cache.delete(uri.toString());
      this.emitter.fire(uri);
    }
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: true });
    } catch (e) {
      showError(`Could not open the log of ${t.task.name}`, e);
    }
  }
}
