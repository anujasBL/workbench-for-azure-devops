import * as vscode from 'vscode';
import { WikiLocation } from '../api/client';
import { isAdoError } from '../api/errors';
import { WikiPage, WikiV2 } from '../api/types';
import { AdoConnection, ConnectionManager } from '../connection';
import { log } from '../util/log';
import { pageName, pagePathToUriPath, sortedSubPages, sortWikis, WIKI_SCHEME, wikiLocation } from './wikiModel';

export type WikiTreeNode =
  | { kind: 'wiki'; wiki: WikiV2 }
  | { kind: 'page'; wiki: WikiV2; page: WikiPage }
  | { kind: 'message'; text: string; icon?: string; command?: vscode.Command };

/**
 * The wikis of the connected project and their page trees, loaded once and
 * shared by the Wiki view and the editor's file system.
 */
export class WikiCatalog implements vscode.Disposable {
  private wikis: Promise<WikiV2[]> | undefined;
  private readonly trees = new Map<string, Promise<WikiPage>>();
  private connection: AdoConnection | undefined;
  private readonly disposable: vscode.Disposable;

  constructor(private readonly connections: ConnectionManager) {
    this.disposable = connections.onDidChange(() => this.clear());
  }

  dispose(): void {
    this.disposable.dispose();
  }

  clear(): void {
    this.wikis = undefined;
    this.trees.clear();
  }

  /** The current connection, or an error the caller can show. */
  requireConnection(): AdoConnection {
    const conn = this.connections.connection;
    if (!conn) {
      throw new Error('Sign in to Azure DevOps first.');
    }
    if (conn !== this.connection) {
      this.connection = conn;
      this.clear();
    }
    return conn;
  }

  listWikis(): Promise<WikiV2[]> {
    const conn = this.requireConnection();
    if (!this.wikis) {
      const loading = conn.client.listWikis().then(sortWikis);
      this.wikis = loading;
      loading.catch(() => {
        if (this.wikis === loading) {
          this.wikis = undefined;
        }
      });
    }
    return this.wikis;
  }

  async findWiki(id: string): Promise<WikiV2 | undefined> {
    return (await this.listWikis()).find((w) => w.id.toLowerCase() === id.toLowerCase());
  }

  async locate(id: string): Promise<{ wiki: WikiV2; location: WikiLocation } | undefined> {
    const wiki = await this.findWiki(id);
    return wiki ? { wiki, location: wikiLocation(wiki) } : undefined;
  }

  pageTree(wiki: WikiV2): Promise<WikiPage> {
    const conn = this.requireConnection();
    let tree = this.trees.get(wiki.id);
    if (!tree) {
      const loading = conn.client.getWikiPageTree(wikiLocation(wiki));
      tree = loading;
      this.trees.set(wiki.id, loading);
      loading.catch(() => {
        if (this.trees.get(wiki.id) === loading) {
          this.trees.delete(wiki.id);
        }
      });
    }
    return tree;
  }

  forgetTree(wikiId: string): void {
    this.trees.delete(wikiId);
  }
}

/** The editor URI of a page. */
export function pageUri(wiki: WikiV2, pagePath: string): vscode.Uri {
  return vscode.Uri.from({ scheme: WIKI_SCHEME, authority: wiki.id, path: pagePathToUriPath(pagePath) });
}

/** The project wiki and code wikis, each with its pages in the wiki's own order. */
export class WikiTreeProvider implements vscode.TreeDataProvider<WikiTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<WikiTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly connections: ConnectionManager,
    private readonly catalog: WikiCatalog,
  ) {
    this.disposables.push(this.emitter, connections.onDidChange(() => this.emitter.fire(undefined)));
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  refresh(): void {
    this.catalog.clear();
    this.emitter.fire(undefined);
  }

  /** Reloads one wiki's pages, after a page was added. */
  refreshWiki(wikiId: string): void {
    this.catalog.forgetTree(wikiId);
    this.emitter.fire(undefined);
  }

  getTreeItem(node: WikiTreeNode): vscode.TreeItem {
    switch (node.kind) {
      case 'wiki': {
        const w = node.wiki;
        const item = new vscode.TreeItem(w.name, vscode.TreeItemCollapsibleState.Expanded);
        item.id = `wiki:${w.id}`;
        const branch = wikiLocation(w).branch;
        item.description = w.type === 'codeWiki' ? [branch, w.mappedPath].filter(Boolean).join(' · ') : undefined;
        item.tooltip =
          w.type === 'codeWiki'
            ? `Code wiki, published from the ${branch ?? 'default'} branch${w.mappedPath ? `, folder ${w.mappedPath}` : ''}. Saving a page makes a commit.`
            : 'Project wiki';
        item.iconPath = new vscode.ThemeIcon(w.type === 'codeWiki' ? 'repo' : 'book');
        item.contextValue = 'wiki';
        return item;
      }
      case 'page': {
        const p = node.page;
        const hasChildren = (p.subPages?.length ?? 0) > 0 || p.isParentPage === true;
        const item = new vscode.TreeItem(
          pageName(p.path),
          hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
        );
        item.id = `wikiPage:${node.wiki.id}:${p.path.toLowerCase()}`;
        const tip = new vscode.MarkdownString();
        tip.appendText(p.path);
        tip.appendMarkdown(
          node.wiki.type === 'codeWiki'
            ? '\n\nClick to open and edit. Saving (Ctrl+S) commits the page to the wiki branch.'
            : '\n\nClick to open and edit. Saving (Ctrl+S) updates the page in Azure DevOps.',
        );
        item.tooltip = tip;
        item.iconPath = new vscode.ThemeIcon(hasChildren ? 'files' : 'file');
        item.contextValue = 'wikiPage';
        item.command = { command: 'vscode.open', title: 'Open Page', arguments: [pageUri(node.wiki, p.path)] };
        return item;
      }
      case 'message': {
        const item = new vscode.TreeItem(node.text);
        item.iconPath = node.icon ? new vscode.ThemeIcon(node.icon) : undefined;
        item.command = node.command;
        return item;
      }
    }
  }

  async getChildren(node?: WikiTreeNode): Promise<WikiTreeNode[]> {
    if (!this.connections.connection || node?.kind === 'message') {
      return [];
    }
    try {
      if (!node) {
        const wikis = await this.catalog.listWikis();
        if (wikis.length === 0) {
          return [
            {
              kind: 'message',
              icon: 'info',
              text: 'This project has no wiki yet. Create it in Azure DevOps.',
              command: { command: 'adoWorkbench.wiki.openInBrowser', title: 'Open in Browser' },
            },
          ];
        }
        return wikis.map((wiki) => ({ kind: 'wiki', wiki }));
      }
      if (node.kind === 'wiki') {
        const root = await this.catalog.pageTree(node.wiki);
        const pages = sortedSubPages(root);
        if (pages.length === 0) {
          return [
            {
              kind: 'message',
              icon: 'info',
              text: 'No pages yet. Add one.',
              command: { command: 'adoWorkbench.wiki.newPage', title: 'New Page', arguments: [node] },
            },
          ];
        }
        return pages.map((page) => ({ kind: 'page', wiki: node.wiki, page }));
      }
      return sortedSubPages(node.page).map((page) => ({ kind: 'page', wiki: node.wiki, page }));
    } catch (e) {
      log.error('Could not load the wiki', e);
      const forbidden = isAdoError(e) && (e.kind === 'forbidden' || e.kind === 'auth');
      return [
        {
          kind: 'message',
          icon: 'error',
          text: forbidden
            ? 'No access to the wiki. A token needs Wiki (read and write).'
            : `Could not load the wiki: ${isAdoError(e) ? e.userMessage : e instanceof Error ? e.message : String(e)}`,
        },
      ];
    }
  }
}
