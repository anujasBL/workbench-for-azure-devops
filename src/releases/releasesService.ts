import * as vscode from 'vscode';
import { Release, ReleaseApproval, ReleaseDefinition } from '../api/types';
import { AdoConnection as Connection, ConnectionManager } from '../connection';
import { isActiveRelease } from './releaseModel';

/**
 * Loads and caches release pipelines, releases and approvals for the tree.
 * Data is fetched lazily (only for nodes that are expanded) and refreshed on
 * a timer while the Releases view is visible and the window has focus:
 * quickly while a deployment is running, slowly otherwise.
 */
export class ReleasesService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [];

  private definitions: Promise<ReleaseDefinition[]> | undefined;
  private approvals: Promise<ReleaseApproval[]> | undefined;
  private readonly releaseLists = new Map<number, Promise<Release[]>>();
  private readonly releaseDetails = new Map<number, Promise<Release>>();

  /** Last loaded values, used to decide how soon to poll and which approvals are mine. */
  private readonly loadedLists = new Map<number, Release[]>();
  private readonly loadedDetails = new Map<number, Release>();
  private loadedApprovals: ReleaseApproval[] = [];

  private timer: NodeJS.Timeout | undefined;
  private lastRefresh = Date.now();
  private expectActivity = false;
  private visible = false;
  private disposed = false;
  private conn: Connection | undefined;

  constructor(private readonly connections: ConnectionManager) {
    this.disposables.push(
      this.emitter,
      connections.onDidChange(() => this.refresh(true)),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused && this.visible) {
          this.tick();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('adoWorkbench.pipelines')) {
          this.schedule();
        }
      }),
    );
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.disposables.forEach((d) => d.dispose());
  }

  /** The tree view tells the service when it is shown, so nothing polls while it is hidden. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    if (visible) {
      this.tick();
    } else {
      clearTimeout(this.timer);
    }
  }

  private connection(): Connection | undefined {
    const conn = this.connections.connection;
    if (conn !== this.conn) {
      this.clear(true);
      this.conn = conn;
    }
    return conn;
  }

  private clear(all: boolean): void {
    if (all) {
      this.definitions = undefined;
    }
    this.approvals = undefined;
    this.releaseLists.clear();
    this.releaseDetails.clear();
    this.loadedLists.clear();
    this.loadedDetails.clear();
  }

  /** Drops cached data and redraws; `all` also reloads the list of release pipelines. */
  refresh(all = false): void {
    if (this.disposed) {
      return;
    }
    this.clear(all);
    this.lastRefresh = Date.now();
    this.emitter.fire();
    this.schedule();
  }

  /** After an action on a release: reload it and poll quickly for a while. */
  invalidate(): void {
    this.expectActivity = true;
    this.refresh(false);
  }

  getDefinitions(): Promise<ReleaseDefinition[]> {
    const conn = this.connection();
    if (!conn) {
      return Promise.resolve([]);
    }
    if (!this.definitions) {
      const p = conn.client.listReleaseDefinitions();
      this.definitions = p;
      p.catch(() => {
        if (this.definitions === p) {
          this.definitions = undefined;
        }
      });
    }
    return this.definitions;
  }

  /** Pending approvals for the signed-in user (directly or through a group). */
  getApprovals(): Promise<ReleaseApproval[]> {
    const conn = this.connection();
    if (!conn) {
      return Promise.resolve([]);
    }
    if (!this.approvals) {
      const p = conn.client.listPendingApprovals(conn.user.id).then((list) => {
        if (this.approvals === p) {
          this.loadedApprovals = list;
        }
        return list;
      });
      this.approvals = p;
      p.catch(() => {
        if (this.approvals === p) {
          this.approvals = undefined;
        }
      });
    }
    return this.approvals;
  }

  getReleases(definitionId: number): Promise<Release[]> {
    const conn = this.connection();
    if (!conn) {
      return Promise.resolve([]);
    }
    let p = this.releaseLists.get(definitionId);
    if (!p) {
      const created = conn.client.listReleases(definitionId).then((list) => {
        if (this.releaseLists.get(definitionId) === created) {
          this.loadedLists.set(definitionId, list);
        }
        return list;
      });
      created.catch(() => {
        if (this.releaseLists.get(definitionId) === created) {
          this.releaseLists.delete(definitionId);
        }
      });
      this.releaseLists.set(definitionId, created);
      p = created;
    }
    return p;
  }

  getRelease(releaseId: number): Promise<Release> {
    const conn = this.connection();
    if (!conn) {
      return Promise.reject(new Error('Not connected'));
    }
    let p = this.releaseDetails.get(releaseId);
    if (!p) {
      const created = conn.client.getRelease(releaseId).then((release) => {
        if (this.releaseDetails.get(releaseId) === created) {
          this.loadedDetails.set(releaseId, release);
        }
        return release;
      });
      created.catch(() => {
        if (this.releaseDetails.get(releaseId) === created) {
          this.releaseDetails.delete(releaseId);
        }
      });
      this.releaseDetails.set(releaseId, created);
      p = created;
    }
    return p;
  }

  /** My pending approval for a stage of a release, if the approvals list has one. */
  approvalFor(releaseId: number, environmentId: number): ReleaseApproval | undefined {
    return this.loadedApprovals.find((a) => a.release?.id === releaseId && a.releaseEnvironment?.id === environmentId);
  }

  /** The approval with this id if it is in my pending approvals, i.e. I can act on it. */
  myApproval(approvalId: number): ReleaseApproval | undefined {
    return this.loadedApprovals.find((a) => a.id === approvalId);
  }

  private hasActivity(): boolean {
    for (const list of this.loadedLists.values()) {
      if (list.some(isActiveRelease)) {
        return true;
      }
    }
    for (const release of this.loadedDetails.values()) {
      if (isActiveRelease(release)) {
        return true;
      }
    }
    return false;
  }

  private intervals(): { fast: number; idle: number } {
    const config = vscode.workspace.getConfiguration('adoWorkbench.pipelines');
    return {
      fast: Math.max(5, config.get<number>('pollIntervalSeconds') ?? 15) * 1000,
      idle: Math.max(30, config.get<number>('idlePollIntervalSeconds') ?? 120) * 1000,
    };
  }

  /** Checks whether it is time to refresh; the next check is one fast interval away. */
  private tick(): void {
    if (this.disposed || !this.visible || !this.connections.connection) {
      return;
    }
    const { fast, idle } = this.intervals();
    const due = this.expectActivity || this.hasActivity() ? fast : idle;
    if (vscode.window.state.focused && Date.now() - this.lastRefresh >= due) {
      this.expectActivity = false;
      this.refresh(false); // reschedules
      return;
    }
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.disposed || !this.visible || !this.connections.connection) {
      return;
    }
    this.timer = setTimeout(() => this.tick(), this.intervals().fast);
  }
}
