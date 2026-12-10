import * as vscode from 'vscode';
import { AdoClient } from './api/client';
import { isAdoError } from './api/errors';
import { CurrentUser, GitRepository } from './api/types';
import { AuthManager, SignInStatus } from './auth/authManager';
import { GitAPI, GitExtension, Repository } from './git/gitTypes';
import { AdoRemote, parseAdoRemote } from './remote/parseRemote';
import { log } from './util/log';

export type ConnectionState = 'loading' | 'noRepo' | 'signedOut' | 'error' | 'ready';

export interface AdoConnection {
  remote: AdoRemote;
  remoteName: string;
  gitRepo: Repository;
  repo: GitRepository;
  user: CurrentUser;
  client: AdoClient;
  auth: SignInStatus;
}

interface Candidate {
  gitRepo: Repository;
  remoteName: string;
  remote: AdoRemote;
}

const SELECTED_REPO_KEY = 'adoWorkbench.selectedRepo';

/**
 * Works out which Azure DevOps repository the workspace belongs to (from git
 * remotes), signs in, and exposes a ready AdoClient to the views.
 */
export class ConnectionManager implements vscode.Disposable {
  private readonly changeEmitter = new vscode.EventEmitter<AdoConnection | undefined>();
  /** Fires when the connection is established, lost or switched. */
  readonly onDidChange = this.changeEmitter.event;
  private readonly headEmitter = new vscode.EventEmitter<string | undefined>();
  /** Fires with the new branch name (refs/heads/...) when HEAD of the connected repo changes. */
  readonly onDidChangeHead = this.headEmitter.event;

  private readonly disposables: vscode.Disposable[] = [];
  private repoListeners: vscode.Disposable[] = [];
  /** Per open repository, until connected: remotes load after the repository opens. */
  private readonly pendingRepoListeners = new Map<string, vscode.Disposable>();
  private git: GitAPI | undefined;
  private _state: ConnectionState = 'loading';
  private _connection: AdoConnection | undefined;
  private _lastError: string | undefined;
  private refreshTimer: NodeJS.Timeout | undefined;
  private refreshing: Promise<void> | undefined;
  private refreshQueued = false;
  private lastHead: string | undefined;
  /** Set when sign-in changed, so the next refresh re-checks who the credentials belong to. */
  private authChanged = false;
  private readonly patOffered = new Set<string>();
  private readonly stateEmitter = new vscode.EventEmitter<ConnectionState>();
  /** Fires whenever the state changes, including transitions with no connection (loading -> signedOut). */
  readonly onDidChangeState = this.stateEmitter.event;

  constructor(
    private readonly auth: AuthManager,
    private readonly workspaceState: vscode.Memento,
  ) {
    this.disposables.push(this.changeEmitter, this.headEmitter, this.stateEmitter);
    this.disposables.push(
      auth.onDidChange(() => {
        this.authChanged = true;
        this.scheduleRefresh();
      }),
    );
    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('adoWorkbench.remoteName')) {
          this.scheduleRefresh();
        }
      }),
    );
  }

  get state(): ConnectionState {
    return this._state;
  }

  get connection(): AdoConnection | undefined {
    return this._connection;
  }

  get lastError(): string | undefined {
    return this._lastError;
  }

  /** The current branch of the connected repo as refs/heads/..., if any. */
  get currentBranchRef(): string | undefined {
    const name = this._connection?.gitRepo.state.HEAD?.name;
    return name ? `refs/heads/${name}` : undefined;
  }

  async initialize(): Promise<void> {
    const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
    if (!ext) {
      this.setState('noRepo');
      return;
    }
    const gitExt = ext.isActive ? ext.exports : await ext.activate();
    this.git = gitExt.getAPI(1);
    const watchUntilConnected = (repo: Repository) => {
      const key = repo.rootUri.toString();
      if (this.pendingRepoListeners.has(key)) {
        return;
      }
      // The git extension can report a repository before reading its remotes.
      // Without this, a folder opened that way stays "no repository" until
      // some other git event happens.
      this.pendingRepoListeners.set(
        key,
        repo.state.onDidChange(() => {
          if (this._state === 'noRepo' || this._state === 'loading') {
            this.scheduleRefresh();
          }
        }),
      );
    };
    this.git.repositories.forEach(watchUntilConnected);
    this.disposables.push(
      this.git.onDidOpenRepository((repo) => {
        watchUntilConnected(repo);
        this.scheduleRefresh();
      }),
      this.git.onDidCloseRepository((repo) => {
        const key = repo.rootUri.toString();
        this.pendingRepoListeners.get(key)?.dispose();
        this.pendingRepoListeners.delete(key);
        this.scheduleRefresh();
      }),
      this.git.onDidChangeState(() => this.scheduleRefresh()),
    );
    await this.refresh();
  }

  dispose(): void {
    clearTimeout(this.refreshTimer);
    this.repoListeners.forEach((d) => d.dispose());
    this.pendingRepoListeners.forEach((d) => d.dispose());
    this.disposables.forEach((d) => d.dispose());
  }

  /** Debounced refresh, used for bursts of git/auth events. */
  scheduleRefresh(): void {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => void this.refresh(), 300);
  }

  /** Every Azure DevOps remote in every open git repository. */
  candidates(): Candidate[] {
    const preferred = vscode.workspace.getConfiguration('adoWorkbench').get<string>('remoteName') || 'origin';
    const result: Candidate[] = [];
    for (const gitRepo of this.git?.repositories ?? []) {
      const remotes = [...gitRepo.state.remotes].sort((a, b) =>
        a.name === preferred ? -1 : b.name === preferred ? 1 : a.name.localeCompare(b.name),
      );
      for (const r of remotes) {
        const remote = parseAdoRemote(r.fetchUrl) ?? parseAdoRemote(r.pushUrl);
        if (remote) {
          result.push({ gitRepo, remoteName: r.name, remote });
          break; // one Azure DevOps remote per local repository
        }
      }
    }
    return result;
  }

  async refresh(): Promise<void> {
    if (this.refreshing) {
      this.refreshQueued = true;
      return this.refreshing;
    }
    this.refreshing = this.doRefresh().finally(() => {
      this.refreshing = undefined;
      if (this.refreshQueued) {
        this.refreshQueued = false;
        void this.refresh();
      }
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    if (!this.git || this.git.state !== 'initialized') {
      this.setState(this.git ? 'loading' : 'noRepo');
      return;
    }
    const candidates = this.candidates();
    if (candidates.length === 0) {
      this.setConnection(undefined, 'noRepo');
      return;
    }
    const selected = this.workspaceState.get<string>(SELECTED_REPO_KEY);
    const candidate = candidates.find((c) => c.gitRepo.rootUri.toString() === selected) ?? candidates[0];
    const org = candidate.remote.organization;

    const status = await this.auth.getStatus(org);
    if (!status) {
      this.setConnection(undefined, 'signedOut');
      return;
    }

    // Keep the connection (and every open panel, thread and draft) when nothing
    // relevant changed. The client reads credentials lazily, so a refreshed
    // token or replaced PAT is picked up without rebuilding anything.
    const existing = this._connection;
    const authChanged = this.authChanged;
    this.authChanged = false;
    if (
      existing &&
      existing.gitRepo === candidate.gitRepo &&
      existing.remote.webUrl === candidate.remote.webUrl &&
      existing.auth.method === status.method &&
      existing.auth.account === status.account
    ) {
      if (!authChanged || (await this.sameUser(existing))) {
        this.watchRepo(existing);
        this.setState('ready');
        return;
      }
      if (this._state === 'signedOut') {
        return; // sameUser found the credentials rejected
      }
    }

    const client = new AdoClient(candidate.remote.orgUrl, candidate.remote.project, this.auth.providerFor(org), {
      logger: log,
    });
    try {
      const [repo, user] = await Promise.all([
        client.getRepository(candidate.remote.repository),
        client.getCurrentUser(),
      ]);
      const connection: AdoConnection = {
        remote: candidate.remote,
        remoteName: candidate.remoteName,
        gitRepo: candidate.gitRepo,
        repo,
        user,
        client,
        auth: status,
      };
      log.info(
        `Connected to ${candidate.remote.organization}/${repo.project.name}/${repo.name} as ${user.displayName} (${status.method === 'microsoft' ? 'Microsoft account' : 'personal access token'})`,
      );
      this._lastError = undefined;
      this.setConnection(connection, 'ready');
    } catch (e) {
      if (isAdoError(e) && e.kind === 'auth') {
        log.warn(`Azure DevOps rejected the credentials for ${org}.`);
        this._lastError = e.userMessage;
        this.setConnection(undefined, 'signedOut');
        if (status.method === 'microsoft' && !this.patOffered.has(org.toLowerCase())) {
          this.patOffered.add(org.toLowerCase());
          void this.offerPatAfterMicrosoftFailure(org);
        }
        return;
      }
      this._lastError = isAdoError(e) ? e.userMessage : e instanceof Error ? e.message : String(e);
      log.error(`Could not connect to ${candidate.remote.webUrl}`, e);
      this.setConnection(undefined, 'error');
    }
  }

  /**
   * After a sign-in change, checks that the credentials still belong to the
   * connected user. A different user (e.g. a PAT of another account) needs a
   * new connection; rejected credentials mean signed out.
   */
  private async sameUser(existing: AdoConnection): Promise<boolean> {
    existing.client.clearCurrentUser();
    try {
      const user = await existing.client.getCurrentUser();
      return user.id === existing.user.id;
    } catch (e) {
      if (isAdoError(e) && e.kind === 'auth') {
        this._lastError = e.userMessage;
        this.setConnection(undefined, 'signedOut');
        return false;
      }
      // Network trouble etc.: keep the connection; the views report their own errors.
      log.warn(`Could not re-check the signed-in user: ${e instanceof Error ? e.message : String(e)}`);
      return true;
    }
  }

  private async offerPatAfterMicrosoftFailure(org: string): Promise<void> {
    const usePat = 'Use a Personal Access Token';
    const choice = await vscode.window.showWarningMessage(
      `Azure DevOps rejected your Microsoft sign-in for "${org}". Personal Microsoft accounts and accounts outside the organization's tenant are not supported by Entra sign-in. You can set "adoWorkbench.tenant", or use a personal access token instead.`,
      usePat,
    );
    if (choice === usePat) {
      await this.auth.promptForPat(org);
    }
  }

  async selectRepository(): Promise<void> {
    const candidates = this.candidates();
    if (candidates.length === 0) {
      void vscode.window.showInformationMessage('No git repository with an Azure DevOps remote is open.');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      candidates.map((c) => ({
        label: `${c.remote.project}/${c.remote.repository}`,
        description: c.remote.organization,
        detail: vscode.workspace.asRelativePath(c.gitRepo.rootUri, true) || c.gitRepo.rootUri.fsPath,
        candidate: c,
      })),
      { title: 'Select the Azure DevOps repository' },
    );
    if (pick) {
      await this.workspaceState.update(SELECTED_REPO_KEY, pick.candidate.gitRepo.rootUri.toString());
      await this.refresh();
    }
  }

  /** The organization the workspace would connect to, even when signed out. */
  pendingOrganization(): string | undefined {
    const candidates = this.candidates();
    const selected = this.workspaceState.get<string>(SELECTED_REPO_KEY);
    return (candidates.find((c) => c.gitRepo.rootUri.toString() === selected) ?? candidates[0])?.remote.organization;
  }

  private watchRepo(connection: AdoConnection): void {
    this.repoListeners.forEach((d) => d.dispose());
    this.lastHead = this.currentBranchRef;
    this.repoListeners = [
      connection.gitRepo.state.onDidChange(() => {
        const head = this.currentBranchRef;
        if (head !== this.lastHead) {
          this.lastHead = head;
          this.headEmitter.fire(head);
        }
        // remotes changed (e.g. remote URL edited): re-resolve
        const stillThere = connection.gitRepo.state.remotes.some(
          (r) => r.name === connection.remoteName && parseAdoRemote(r.fetchUrl ?? r.pushUrl)?.webUrl === connection.remote.webUrl,
        );
        if (!stillThere) {
          this.scheduleRefresh();
        }
      }),
    ];
  }

  private setConnection(connection: AdoConnection | undefined, state: ConnectionState): void {
    const changed = this._connection !== connection;
    this._connection = connection;
    if (connection) {
      this.watchRepo(connection);
    } else {
      this.repoListeners.forEach((d) => d.dispose());
      this.repoListeners = [];
    }
    this.setState(state);
    if (changed) {
      this.changeEmitter.fire(connection);
    }
  }

  private setState(state: ConnectionState): void {
    const changed = state !== this._state;
    if (changed) {
      log.debug(`Connection state: ${this._state} -> ${state}`);
    }
    this._state = state;
    void vscode.commands.executeCommand('setContext', 'adoWorkbench.state', state);
    if (changed) {
      this.stateEmitter.fire(state);
    }
  }
}
