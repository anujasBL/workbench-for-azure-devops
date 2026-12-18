import * as vscode from 'vscode';
import { isAdoError } from '../api/errors';
import { WikiV2 } from '../api/types';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { WikiEditing } from './wikiEditing';
import { WikiFileSystem } from './wikiFileSystem';
import { childPagePath, findPage, pageName, pageWebUrl, uriPathToPagePath, validatePageName, WIKI_SCHEME } from './wikiModel';
import { pageUri, WikiCatalog, WikiTreeNode, WikiTreeProvider } from './wikiTree';

const VIEW_ID = 'adoWorkbench.wiki';

export function registerWiki(context: vscode.ExtensionContext, connections: ConnectionManager): void {
  const catalog = new WikiCatalog(connections);
  const tree = new WikiTreeProvider(connections, catalog);
  const fs = new WikiFileSystem(catalog);
  const editing = new WikiEditing();
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: tree, showCollapseAll: true });

  /** A wiki from a tree node, or picked from the project's wikis. */
  const chooseWiki = async (node: WikiTreeNode | undefined): Promise<WikiV2 | undefined> => {
    if (node?.kind === 'wiki' || node?.kind === 'page') {
      return node.wiki;
    }
    const wikis = await catalog.listWikis();
    if (wikis.length <= 1) {
      return wikis[0];
    }
    const pick = await vscode.window.showQuickPick(
      wikis.map((wiki) => ({
        label: `$(${wiki.type === 'codeWiki' ? 'repo' : 'book'}) ${wiki.name}`,
        description: wiki.type === 'codeWiki' ? 'code wiki' : 'project wiki',
        wiki,
      })),
      { title: 'Add the page to' },
    );
    return pick?.wiki;
  };

  context.subscriptions.push(
    catalog,
    tree,
    fs,
    editing,
    view,
    vscode.workspace.registerFileSystemProvider(WIKI_SCHEME, fs, { isCaseSensitive: false }),
    // Closing a page forgets its version, so opening it again shows the latest text.
    vscode.workspace.onDidCloseTextDocument((doc) => {
      if (doc.uri.scheme === WIKI_SCHEME) {
        fs.forget(doc.uri);
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.wiki.refresh', () => tree.refresh()),

    vscode.commands.registerCommand('adoWorkbench.wiki.newPage', async (node?: WikiTreeNode) => {
      try {
        if (!connections.connection) {
          void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
          return;
        }
        const wiki = await chooseWiki(node);
        if (!wiki) {
          void vscode.window.showInformationMessage('This project has no wiki yet. Create it in Azure DevOps first.');
          return;
        }
        const parentPath = node?.kind === 'page' ? node.page.path : '/';
        const root = await catalog.pageTree(wiki);
        const siblings = (findPage(root, parentPath)?.subPages ?? []).map((p) => pageName(p.path));
        const name = await vscode.window.showInputBox({
          title: parentPath === '/' ? `New page in ${wiki.name}` : `New page under ${pageName(parentPath)}`,
          prompt:
            wiki.type === 'codeWiki'
              ? 'Page name. The page is added to the wiki branch as a commit.'
              : 'Page name. It is the page title in the wiki.',
          validateInput: (value) => validatePageName(value, siblings),
        });
        if (name === undefined) {
          return;
        }
        const path = childPagePath(parentPath, name);
        const conn = catalog.requireConnection();
        const found = await catalog.locate(wiki.id);
        if (!found) {
          return;
        }
        await vscode.window.withProgress({ location: { viewId: VIEW_ID } }, () =>
          conn.client.putWikiPage(found.location, path, '', { comment: `Added ${name}` }),
        );
        tree.refreshWiki(wiki.id);
        const uri = pageUri(wiki, path);
        editing.startEditing(uri); // a new page opens ready to write
        await vscode.window.showTextDocument(uri, { preview: false });
      } catch (e) {
        showError(
          isAdoError(e) && e.status === 412 ? 'Could not add the page: a page with that name already exists' : 'Could not add the page',
          e,
        );
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.wiki.openInBrowser', async (target?: WikiTreeNode | vscode.Uri) => {
      const conn = connections.connection;
      if (!conn) {
        return;
      }
      const projectUrl = `${conn.remote.orgUrl}/${encodeURIComponent(conn.repo.project.name)}`;
      try {
        let url = `${projectUrl}/_wiki`;
        if (target instanceof vscode.Uri) {
          const found = await catalog.locate(target.authority);
          const path = uriPathToPagePath(target.path);
          if (found && path) {
            const page = findPage(await catalog.pageTree(found.wiki), path);
            url = pageWebUrl(found.wiki, page ?? { path }, projectUrl);
          }
        } else if (target?.kind === 'wiki') {
          url = pageWebUrl(target.wiki, undefined, projectUrl);
        } else if (target?.kind === 'page') {
          url = pageWebUrl(target.wiki, target.page, projectUrl);
        }
        await vscode.env.openExternal(vscode.Uri.parse(url));
      } catch (e) {
        showError('Could not open the wiki', e);
      }
    }),
  );
}
