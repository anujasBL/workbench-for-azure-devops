import * as vscode from 'vscode';
import { ConnectionManager } from '../connection';
import { log } from '../util/log';
import { parsePrUri } from './prUri';

interface FileText {
  text: string;
  isBinary: boolean;
}

/** Serves file contents at a commit for PR diffs. Content at a commit never changes, so it is cached. */
export class PrContentProvider implements vscode.TextDocumentContentProvider {
  private readonly cache = new Map<string, Promise<FileText>>();
  private static readonly MAX_CACHE = 200;

  constructor(private readonly connections: ConnectionManager) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const params = parsePrUri(uri);
    if (!params || !params.commit) {
      return '';
    }
    if (!this.connections.connection) {
      return '// Not connected to Azure DevOps.';
    }
    try {
      const { text, isBinary } = await this.read(params.repoId, params.contentPath, params.commit);
      return isBinary ? '(binary file not shown)' : text;
    } catch (e) {
      log.error(`Could not load ${params.contentPath} at ${params.commit.slice(0, 8)}`, e);
      return `// Could not load ${params.contentPath}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  /** A file at a commit; no commit means the file does not exist on that side of the diff. */
  read(repoId: string, path: string, commit: string): Promise<FileText> {
    if (!commit) {
      return Promise.resolve({ text: '', isBinary: false });
    }
    const key = `${repoId}@${commit}:${path}`;
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }
    const conn = this.connections.connection;
    if (!conn) {
      return Promise.reject(new Error('Not connected to Azure DevOps.'));
    }
    const file = conn.client.getFileContent(repoId, path, commit).then(({ content, isBinary }) => ({ text: content, isBinary }));
    if (this.cache.size >= PrContentProvider.MAX_CACHE) {
      this.cache.delete(this.cache.keys().next().value as string);
    }
    this.cache.set(key, file);
    file.catch(() => {
      if (this.cache.get(key) === file) {
        this.cache.delete(key);
      }
    });
    return file;
  }
}
