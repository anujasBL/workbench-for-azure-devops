import * as vscode from 'vscode';
import { ConnectionManager } from '../connection';
import { log } from '../util/log';
import { parsePrUri } from './prUri';

/** Serves file contents at a commit for PR diffs. Content at a commit never changes, so it is cached. */
export class PrContentProvider implements vscode.TextDocumentContentProvider {
  private readonly cache = new Map<string, string>();
  private static readonly MAX_CACHE = 200;

  constructor(private readonly connections: ConnectionManager) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const params = parsePrUri(uri);
    if (!params || !params.commit) {
      return '';
    }
    const key = `${params.repoId}@${params.commit}:${params.contentPath}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const conn = this.connections.connection;
    if (!conn) {
      return '// Not connected to Azure DevOps.';
    }
    try {
      const { content, isBinary } = await conn.client.getFileContent(params.repoId, params.contentPath, params.commit);
      const text = isBinary ? '(binary file not shown)' : content;
      if (this.cache.size >= PrContentProvider.MAX_CACHE) {
        this.cache.delete(this.cache.keys().next().value as string);
      }
      this.cache.set(key, text);
      return text;
    } catch (e) {
      log.error(`Could not load ${params.contentPath} at ${params.commit.slice(0, 8)}`, e);
      return `// Could not load ${params.contentPath}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
}
