import * as vscode from 'vscode';
import { AuthManager } from '../auth/authManager';
import { ConnectionManager } from '../connection';
import { log } from '../util/log';

function orgOrWarn(connections: ConnectionManager): string | undefined {
  const org = connections.connection?.remote.organization ?? connections.pendingOrganization();
  if (!org) {
    void vscode.window.showInformationMessage(
      'Open a folder whose git remote points at Azure DevOps (dev.azure.com or visualstudio.com) first.',
    );
  }
  return org;
}

export function registerConnectionCommands(
  context: vscode.ExtensionContext,
  auth: AuthManager,
  connections: ConnectionManager,
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('adoWorkbench.signIn', async () => {
      const org = orgOrWarn(connections);
      if (!org) {
        return;
      }
      try {
        await auth.signIn(org);
        await connections.refresh();
        if (connections.state === 'ready') {
          void vscode.window.showInformationMessage(
            `Signed in to Azure DevOps as ${connections.connection?.user.displayName}.`,
          );
        } else if (connections.lastError) {
          void vscode.window.showErrorMessage(connections.lastError);
        }
      } catch (e) {
        log.error('Sign-in failed', e);
        void vscode.window.showErrorMessage(`Sign-in failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.setPat', async () => {
      const org = orgOrWarn(connections);
      if (org && (await auth.promptForPat(org))) {
        await connections.refresh();
      }
    }),

    vscode.commands.registerCommand('adoWorkbench.signOut', async () => {
      const org = orgOrWarn(connections);
      if (!org) {
        return;
      }
      await auth.signOut(org);
      await connections.refresh();
      void vscode.window.showInformationMessage(
        `Signed out of ${org}. A personal access token for this organization, if any, was deleted. Your VS Code Microsoft account stays signed in; manage it from the Accounts menu.`,
      );
    }),

    vscode.commands.registerCommand('adoWorkbench.selectRepository', () => connections.selectRepository()),

    vscode.commands.registerCommand('adoWorkbench.refreshConnection', () => connections.refresh()),

    vscode.commands.registerCommand('adoWorkbench.showLog', () => log.show()),

    vscode.commands.registerCommand('adoWorkbench.showConnection', async () => {
      const c = connections.connection;
      type Item = vscode.QuickPickItem & { run?: () => unknown };
      const items: Item[] = [];
      if (c) {
        items.push(
          {
            label: `$(repo) ${c.remote.organization}/${c.repo.project.name}/${c.repo.name}`,
            detail: `Signed in as ${c.user.displayName}${c.user.uniqueName ? ` (${c.user.uniqueName})` : ''} with ${
              c.auth.method === 'microsoft' ? `Microsoft account ${c.auth.account ?? ''}` : 'a personal access token'
            }`,
          },
          {
            label: '$(link-external) Open Repository in Browser',
            run: () => vscode.env.openExternal(vscode.Uri.parse(c.repo.webUrl ?? c.remote.webUrl)),
          },
        );
      } else {
        items.push({ label: `$(warning) Not connected (${connections.state})`, detail: connections.lastError });
        items.push({ label: '$(sign-in) Sign In', run: () => vscode.commands.executeCommand('adoWorkbench.signIn') });
      }
      if (connections.candidates().length > 1) {
        items.push({ label: '$(list-selection) Select Repository…', run: () => connections.selectRepository() });
      }
      items.push(
        { label: '$(key) Set Personal Access Token…', run: () => vscode.commands.executeCommand('adoWorkbench.setPat') },
        { label: '$(refresh) Reconnect', run: () => connections.refresh() },
        { label: '$(output) Show Output', run: () => log.show() },
      );
      if (c) {
        items.push({ label: '$(sign-out) Sign Out', run: () => vscode.commands.executeCommand('adoWorkbench.signOut') });
      }
      const pick = await vscode.window.showQuickPick(items, { title: 'Azure DevOps connection' });
      await pick?.run?.();
    }),
  );
}

/** Status bar item showing the connected org/project, or a sign-in prompt. */
export class ConnectionStatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('adoWorkbench.connection', vscode.StatusBarAlignment.Left, 90);
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly connections: ConnectionManager) {
    this.item.name = 'Azure DevOps Connection';
    this.item.command = 'adoWorkbench.showConnection';
    this.subscriptions = [connections.onDidChange(() => this.update()), connections.onDidChangeState(() => this.update())];
    this.update();
  }

  update(): void {
    const c = this.connections.connection;
    switch (this.connections.state) {
      case 'ready':
        this.item.text = `$(azure-devops) ${c?.repo.project.name}`;
        this.item.tooltip = `Azure DevOps: ${c?.remote.organization}/${c?.repo.project.name}/${c?.repo.name}\nSigned in as ${c?.user.displayName}`;
        this.item.show();
        break;
      case 'signedOut':
        this.item.text = '$(azure-devops) Sign in';
        this.item.tooltip = 'Sign in to Azure DevOps';
        this.item.show();
        break;
      case 'error':
        this.item.text = '$(azure-devops) $(warning)';
        this.item.tooltip = `Azure DevOps: ${this.connections.lastError ?? 'connection failed'}`;
        this.item.show();
        break;
      default:
        this.item.hide();
    }
  }

  dispose(): void {
    this.subscriptions.forEach((s) => s.dispose());
    this.item.dispose();
  }
}
