import * as vscode from 'vscode';
import { isAdoError } from '../api/errors';
import { log } from '../util/log';
import { WikiCatalog } from './wikiTree';
import { pageName, uriPathToPagePath } from './wikiModel';

interface PageEntry {
  /** From the last read or save; an update must send it so it cannot overwrite someone else's change. */
  eTag?: string;
  mtime: number;
  size: number;
  /** Content fetched by stat, handed to the readFile that follows it. */
  pending?: Uint8Array;
}

/**
 * Wiki pages as markdown files: adowiki://{wikiId}/{page path}.md. Reading
 * fetches the page and saving updates it in Azure DevOps. A page is only
 * updated from the version that was read, so a save after someone else's
 * change fails instead of replacing their text.
 */
export class WikiFileSystem implements vscode.FileSystemProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.emitter.event;
  private readonly entries = new Map<string, PageEntry>();
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();

  constructor(private readonly catalog: WikiCatalog) {}

  dispose(): void {
    this.emitter.dispose();
  }

  watch(): vscode.Disposable {
    return new vscode.Disposable(() => undefined);
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    let entry = this.entries.get(uri.toString());
    if (!entry) {
      const content = await this.fetch(uri);
      entry = this.entries.get(uri.toString())!;
      entry.pending = content;
    }
    return { type: vscode.FileType.File, ctime: 0, mtime: entry.mtime, size: entry.size };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const entry = this.entries.get(uri.toString());
    if (entry?.pending) {
      const content = entry.pending;
      entry.pending = undefined;
      return content;
    }
    return this.fetch(uri);
  }

  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    const { wiki, location, path } = await this.resolve(uri);
    const entry = this.entries.get(uri.toString());
    if (!entry?.eTag) {
      // Pages are created from the Wiki view; a save is always an update of what was read.
      throw new vscode.FileSystemError('Open the page again from the Wiki view before saving it.');
    }
    try {
      const conn = this.catalog.requireConnection();
      const saved = await conn.client.putWikiPage(location, path, this.decoder.decode(content), {
        eTag: entry.eTag,
        comment: `Updated ${pageName(path)}`,
      });
      const eTag = saved.eTag ?? (await conn.client.getWikiPage(location, path)).eTag;
      this.entries.set(uri.toString(), { eTag, mtime: Date.now(), size: content.byteLength });
      log.info(`Saved wiki page ${path}`);
      vscode.window.setStatusBarMessage(
        location.branch
          ? `$(check) Saved ${pageName(path)} to ${wiki.name} (committed to ${location.branch})`
          : `$(check) Saved ${pageName(path)} to ${wiki.name}`,
        5000,
      );
    } catch (e) {
      // 412: the If-Match ETag is out of date. A 409 can mean other things, such as a branch policy.
      if (isAdoError(e) && e.status === 412) {
        throw new vscode.FileSystemError(
          'Someone else changed this page in Azure DevOps after you opened it. Copy your changes, then use Revert File to load their version and add your changes again.',
        );
      }
      throw this.toFsError(e, 'Could not save the page');
    }
  }

  readDirectory(): never {
    throw vscode.FileSystemError.NoPermissions('Browse wiki pages in the Wiki view.');
  }

  createDirectory(): never {
    throw vscode.FileSystemError.NoPermissions('Add pages from the Wiki view.');
  }

  delete(): never {
    throw vscode.FileSystemError.NoPermissions('Delete wiki pages in Azure DevOps.');
  }

  rename(): never {
    throw vscode.FileSystemError.NoPermissions('Rename wiki pages in Azure DevOps.');
  }

  /** Forgets what was read, so the next open fetches the page again. */
  forget(uri: vscode.Uri): void {
    this.entries.delete(uri.toString());
  }

  private async fetch(uri: vscode.Uri): Promise<Uint8Array> {
    const { location, path } = await this.resolve(uri);
    try {
      const conn = this.catalog.requireConnection();
      const { page, eTag } = await conn.client.getWikiPage(location, path);
      const content = this.encoder.encode(page.content ?? '');
      const previous = this.entries.get(uri.toString());
      const changed = previous && previous.eTag !== eTag;
      this.entries.set(uri.toString(), { eTag, mtime: changed || !previous ? Date.now() : previous.mtime, size: content.byteLength });
      return content;
    } catch (e) {
      throw this.toFsError(e, 'Could not open the page', uri);
    }
  }

  private async resolve(uri: vscode.Uri) {
    const path = uriPathToPagePath(uri.path);
    if (!path) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    let found;
    try {
      found = await this.catalog.locate(uri.authority);
    } catch (e) {
      throw this.toFsError(e, 'Could not list the wikis');
    }
    if (!found) {
      throw new vscode.FileSystemError('This wiki is not in the Azure DevOps project you are connected to.');
    }
    return { ...found, path };
  }

  private toFsError(e: unknown, action: string, uri?: vscode.Uri): vscode.FileSystemError {
    log.error(action, e);
    if (isAdoError(e) && e.kind === 'notFound' && uri) {
      return vscode.FileSystemError.FileNotFound(uri);
    }
    const message = isAdoError(e) ? e.userMessage : e instanceof Error ? e.message : String(e);
    return new vscode.FileSystemError(`${action}. ${message}`);
  }
}
