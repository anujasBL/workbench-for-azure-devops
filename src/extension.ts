import * as vscode from 'vscode';
import { AuthManager } from './auth/authManager';
import { ConnectionStatusBar, registerConnectionCommands } from './commands/connectionCommands';
import { ConnectionManager } from './connection';
import { registerNotifications } from './notifications';
import { registerPipelines } from './pipelines';
import { registerPullRequests } from './pr';
import { registerReleases } from './releases';
import { registerSprint } from './sprint';
import { log } from './util/log';
import { registerWiki } from './wiki';
import { registerWorkItems } from './workitems';

/** Returned from activate() so the extension-host smoke tests can observe state. Not a public API. */
export interface TestApi {
  connections: ConnectionManager;
}

export async function activate(context: vscode.ExtensionContext): Promise<TestApi> {
  log.init(context);
  void vscode.commands.executeCommand('setContext', 'adoWorkbench.state', 'loading');

  const auth = new AuthManager(context.secrets, context.globalState);
  const connections = new ConnectionManager(auth, context.workspaceState);
  context.subscriptions.push(auth, connections, new ConnectionStatusBar(connections));

  registerConnectionCommands(context, auth, connections);
  const pullRequests = registerPullRequests(context, connections);
  const pipelines = registerPipelines(context, connections);
  const releases = registerReleases(context, connections);
  const workItems = registerWorkItems(context, connections);
  registerSprint(context, connections, workItems.actions, workItems.editor);
  registerWiki(context, connections);
  registerNotifications(context, connections, {
    pullRequests: pullRequests.view,
    pipelines: pipelines.view,
    releases: releases.view,
  });

  await connections.initialize();
  return { connections };
}

export function deactivate(): void {
  // Disposables registered on the context are cleaned up by VS Code.
}
