import * as vscode from 'vscode';
import { Build, PipelineApproval, TimelineRecord } from '../api/types';
import { ConnectionManager } from '../connection';
import { log } from '../util/log';
import { buildStatusKind } from './pipelineModel';

/**
 * Polls recent runs for the current branch: quickly while one is running,
 * slowly otherwise, and not at all while the window is unfocused. The tree
 * and the status bar both read from here, so there is one poll loop.
 */
export class PipelinesService implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly disposables: vscode.Disposable[] = [];
  private timer: NodeJS.Timeout | undefined;
  private _builds: Build[] = [];
  private _branch: string | undefined;
  private _error: unknown;
  private _approvals: PipelineApproval[] = [];
  private approvalsFailed = false;
  private readonly timelines = new Map<number, { records: TimelineRecord[]; final: boolean }>();
  private inFlight: Promise<void> | undefined;
  private pending = false;
  private disposed = false;

  constructor(private readonly connections: ConnectionManager) {
    this.disposables.push(
      this.emitter,
      connections.onDidChange(() => {
        this.timelines.clear();
        void this.refresh();
      }),
      connections.onDidChangeHead(() => void this.refresh()),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused) {
          void this.refresh();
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

  get builds(): Build[] {
    return this._builds;
  }

  get branch(): string | undefined {
    return this._branch;
  }

  get error(): unknown {
    return this._error;
  }

  get latest(): Build | undefined {
    return this._builds[0];
  }

  /** Pending YAML pipeline approvals I can act on, in any pipeline of the project. */
  get approvals(): PipelineApproval[] {
    return this._approvals;
  }

  /** Fetches runs now and reschedules the next poll. */
  refresh(): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    if (this.inFlight) {
      // Something changed mid-fetch (e.g. the branch); fetch again afterwards.
      this.pending = true;
      return this.inFlight;
    }
    this.inFlight = this.doRefresh().finally(() => {
      this.inFlight = undefined;
      if (this.pending) {
        this.pending = false;
        void this.refresh();
      } else {
        this.schedule();
      }
    });
    return this.inFlight;
  }

  private async doRefresh(): Promise<void> {
    clearTimeout(this.timer);
    const conn = this.connections.connection;
    this._branch = this.connections.currentBranchRef;
    if (!conn) {
      this._builds = [];
      this._approvals = [];
      this._error = undefined;
      this.emitter.fire();
      return;
    }
    try {
      const approvals = await conn.client.listMyPipelineApprovals(conn.user.id);
      if (conn === this.connections.connection) {
        this._approvals = approvals.filter((a) => a.status === 'pending');
        this.approvalsFailed = false;
      }
    } catch (e) {
      if (!this.approvalsFailed) {
        log.warn(`Could not load pipeline approvals: ${e instanceof Error ? e.message : String(e)}`);
      }
      this.approvalsFailed = true;
      this._approvals = [];
    }
    if (!this._branch) {
      this._builds = [];
      this._error = undefined;
      this.emitter.fire();
      return;
    }
    try {
      const builds = await conn.client.listBuilds({ repositoryId: conn.repo.id, branchName: this._branch, top: 20 });
      if (this.disposed || conn !== this.connections.connection) {
        return; // stale: the connection changed while fetching
      }
      this._builds = builds;
      this._error = undefined;
      // Timelines of unfinished runs are stale after a poll.
      for (const [id, t] of this.timelines) {
        if (!t.final) {
          this.timelines.delete(id);
        }
      }
    } catch (e) {
      this._error = e;
      log.warn(`Could not refresh pipeline runs: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!this.disposed) {
      this.emitter.fire();
    }
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.disposed || !this.connections.connection) {
      return;
    }
    const config = vscode.workspace.getConfiguration('adoWorkbench.pipelines');
    const running = this._builds.some((b) => {
      const k = buildStatusKind(b);
      return k === 'running' || k === 'queued';
    });    const seconds = running
      ? Math.max(5, config.get<number>('pollIntervalSeconds') ?? 15)
      : Math.max(30, config.get<number>('idlePollIntervalSeconds') ?? 120);
    this.timer = setTimeout(() => {
      if (vscode.window.state.focused) {
        void this.refresh();
      } else {
        this.schedule(); // check again later; no requests while unfocused
      }
    }, seconds * 1000);
  }

  /** Timeline records of a run; cached for good once the run has finished. */
  async timeline(build: Build): Promise<TimelineRecord[]> {
    const cached = this.timelines.get(build.id);
    if (cached) {
      return cached.records;
    }
    const conn = this.connections.connection;
    if (!conn) {
      return [];
    }
    const records = await conn.client.getTimeline(build.id);
    this.timelines.set(build.id, { records, final: build.status === 'completed' });
    return records;
  }

  /** Forgets a run's cached timeline (after a retry, for example). */
  invalidate(buildId: number): void {
    this.timelines.delete(buildId);
  }

  webUrl(build: Build, record?: TimelineRecord): string | undefined {
    const conn = this.connections.connection;
    const base =
      build._links?.web?.href ??
      (conn ? `${conn.remote.orgUrl}/${encodeURIComponent(conn.repo.project.name)}/_build/results?buildId=${build.id}` : undefined);
    if (!base || !record) {
      return base;
    }
    if (record.type === 'Task' && record.parentId) {
      return `${base}&view=logs&j=${record.parentId}&t=${record.id}`;
    }
    if (record.type === 'Job') {
      return `${base}&view=logs&j=${record.id}`;
    }
    return base;
  }
}
