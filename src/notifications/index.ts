import * as vscode from 'vscode';
import { isAdoError } from '../api/errors';
import { Build, GitPullRequest, ReleaseApproval } from '../api/types';
import { AdoConnection, ConnectionManager } from '../connection';
import { releaseWebUrl } from '../releases/releaseModel';
import { log } from '../util/log';
import {
  activeRuns,
  approvalMessage,
  badge,
  finishedRuns,
  newApprovals,
  newReviewRequests,
  newVotes,
  reviewMessage,
  runMessage,
  runSeverity,
  Severity,
  voteMessage,
  voteSeverity,
  waitingForMyReview,
} from './notifyModel';

export interface BadgeViews {
  pullRequests: vscode.TreeView<unknown>;
  pipelines: vscode.TreeView<unknown>;
  releases: vscode.TreeView<unknown>;
}

interface Snapshot {
  runs?: Build[];
  reviews?: GitPullRequest[];
  mine?: GitPullRequest[];
  approvals?: ReleaseApproval[];
}

/** More events of one kind than this in a single poll are summarized in one message. */
const MAX_SEPARATE = 3;

function config() {
  return vscode.workspace.getConfiguration('adoWorkbench.notifications');
}

/**
 * Polls what concerns the signed-in user (their runs, review requests, votes
 * on their pull requests, release approvals), shows a notification for what
 * changed and keeps badge counts on the views. Polls only while the window is
 * focused, and once right away when it regains focus.
 */
export class NotificationService implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private timer: NodeJS.Timeout | undefined;
  private snapshot: Snapshot = {};
  private inFlight: Promise<void> | undefined;
  /** Release approvals are skipped after a permission error, until the connection changes. */
  private approvalsDenied = false;
  private disposed = false;

  constructor(
    private readonly connections: ConnectionManager,
    private readonly views: BadgeViews,
  ) {
    this.disposables.push(
      connections.onDidChange(() => {
        this.snapshot = {};
        this.approvalsDenied = false;
        this.clearBadges();
        void this.poll();
      }),
      vscode.window.onDidChangeWindowState((s) => {
        if (s.focused) {
          void this.poll();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('adoWorkbench.notifications')) {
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

  poll(): Promise<void> {
    if (this.disposed) {
      return Promise.resolve();
    }
    this.inFlight ??= this.doPoll().finally(() => {
      this.inFlight = undefined;
      this.schedule();
    });
    return this.inFlight;
  }

  private schedule(): void {
    clearTimeout(this.timer);
    if (this.disposed || !this.connections.connection) {
      return;
    }
    const fast = activeRuns(this.snapshot.runs ?? []).length > 0;
    const seconds = fast
      ? Math.max(5, vscode.workspace.getConfiguration('adoWorkbench.pipelines').get<number>('pollIntervalSeconds') ?? 15)
      : Math.max(30, config().get<number>('pollIntervalSeconds') ?? 60);
    this.timer = setTimeout(() => {
      if (vscode.window.state.focused) {
        void this.poll();
      } else {
        this.schedule(); // no requests while VS Code is in the background
      }
    }, seconds * 1000);
  }

  private async doPoll(): Promise<void> {
    const conn = this.connections.connection;
    if (!conn) {
      return;
    }
    const me = conn.user.id;
    const prev = this.snapshot;
    const next: Snapshot = {};
    const runsSetting = config().get<string>('pipelineRuns') ?? 'all';
    const approvalsWanted = !this.approvalsDenied;

    const [runs, reviews, mine, approvals] = await Promise.allSettled([
      conn.client
        .listBuilds({ repositoryId: conn.repo.id, top: 30 })
        .then((builds) => builds.filter((b) => b.requestedFor?.id === me)),
      conn.client.listPullRequests(conn.repo.id, { reviewerId: me }, 100),
      conn.client.listPullRequests(conn.repo.id, { creatorId: me }, 100),
      approvalsWanted ? conn.client.listPendingApprovals(me) : Promise.resolve(undefined),
    ]);
    if (this.disposed || conn !== this.connections.connection) {
      return; // signed out or switched repository while polling
    }

    if (runs.status === 'fulfilled') {
      next.runs = runs.value;
      const finished = finishedRuns(prev.runs, runs.value);
      const announced = finished.filter((b) => runsSetting === 'all' || (runsSetting === 'failedOnly' && runSeverity(b) !== 'info'));
      this.announce(announced, runSeverity, runMessage, (n) => `${n} of your pipeline runs finished.`, (b) => this.runActions(conn, b));
      if (finished.length) {
        void vscode.commands.executeCommand('adoWorkbench.pipelines.refresh');
      }
    } else {
      this.warn('pipeline runs', runs.reason);
    }

    if (reviews.status === 'fulfilled') {
      next.reviews = reviews.value;
      const requests = newReviewRequests(prev.reviews, reviews.value, me);
      if (config().get<boolean>('reviewRequests') ?? true) {
        this.announce(
          requests,
          () => 'info',
          reviewMessage,
          (n) => `${n} pull requests are waiting for your review.`,
          (pr) => this.prActions(pr.pullRequestId),
        );
      }
    } else {
      this.warn('pull requests to review', reviews.reason);
    }

    if (mine.status === 'fulfilled') {
      next.mine = mine.value;
      const votes = newVotes(prev.mine, mine.value, me);
      if (config().get<boolean>('votes') ?? true) {
        this.announce(
          votes,
          (e) => voteSeverity(e.reviewer.vote),
          voteMessage,
          (n) => `${n} new votes on your pull requests.`,
          (e) => this.prActions(e.pr.pullRequestId),
        );
      }
    } else {
      this.warn('your pull requests', mine.reason);
    }

    if (approvals.status === 'fulfilled') {
      if (approvals.value) {
        next.approvals = approvals.value;
        const waiting = newApprovals(prev.approvals, approvals.value);
        if (config().get<boolean>('releaseApprovals') ?? true) {
          this.announce(
            waiting,
            () => 'warning',
            approvalMessage,
            (n) => `${n} release approvals are waiting for you.`,
            (a) => this.approvalActions(conn, a),
          );
        }
        if (waiting.length) {
          void vscode.commands.executeCommand('adoWorkbench.releases.refresh');
        }
      }
    } else if (isAdoError(approvals.reason) && (approvals.reason.kind === 'forbidden' || approvals.reason.kind === 'auth' || approvals.reason.kind === 'notFound')) {
      // No access to Release Management (or none in this organization): stop asking.
      this.approvalsDenied = true;
      log.info('Release approvals are not available with these credentials; not checking them for notifications.');
    } else {
      this.warn('release approvals', approvals.reason);
    }

    // Keep the old baseline for any source that failed this time.
    this.snapshot = {
      runs: next.runs ?? prev.runs,
      reviews: next.reviews ?? prev.reviews,
      mine: next.mine ?? prev.mine,
      approvals: next.approvals ?? prev.approvals,
    };
    if (next.reviews && newReviewRequests(prev.reviews, next.reviews, me).length) {
      void vscode.commands.executeCommand('adoWorkbench.pr.refresh');
    }
    this.updateBadges(me);
  }

  private warn(what: string, e: unknown): void {
    log.warn(`Could not check ${what} for notifications: ${e instanceof Error ? e.message : String(e)}`);
  }

  private updateBadges(me: string): void {
    const s = this.snapshot;
    this.views.pullRequests.badge = badge(
      s.reviews ? waitingForMyReview(s.reviews, me).length : 0,
      '1 pull request is waiting for your review',
      '{n} pull requests are waiting for your review',
    );
    this.views.pipelines.badge = badge(
      activeRuns(s.runs ?? []).length,
      '1 of your pipeline runs is in progress',
      '{n} of your pipeline runs are in progress',
    );
    this.views.releases.badge = badge(
      s.approvals?.length ?? 0,
      '1 release approval is waiting for you',
      '{n} release approvals are waiting for you',
    );
  }

  private clearBadges(): void {
    this.views.pullRequests.badge = undefined;
    this.views.pipelines.badge = undefined;
    this.views.releases.badge = undefined;
  }

  /** One message per event, or a single summary when there are many. */
  private announce<T>(
    events: readonly T[],
    severity: (e: T) => Severity,
    message: (e: T) => string,
    summary: (n: number) => string,
    actions: (e: T) => Array<{ title: string; run: () => unknown }>,
  ): void {
    if (events.length === 0) {
      return;
    }
    if (events.length > MAX_SEPARATE) {
      const worst = events.map(severity).includes('error') ? 'error' : events.map(severity).includes('warning') ? 'warning' : 'info';
      void show(worst, summary(events.length), [
        { title: 'Show', run: () => vscode.commands.executeCommand('workbench.view.extension.adoWorkbench') },
      ]);
      return;
    }
    for (const e of events) {
      void show(severity(e), message(e), actions(e));
    }
  }

  private runActions(conn: AdoConnection, b: Build) {
    const url = b._links?.web?.href ?? `${conn.remote.orgUrl}/${encodeURIComponent(conn.repo.project.name)}/_build/results?buildId=${b.id}`;
    return [
      { title: 'Open in Browser', run: () => vscode.env.openExternal(vscode.Uri.parse(url)) },
      { title: 'Show Pipelines', run: () => vscode.commands.executeCommand('adoWorkbench.pipelines.focus') },
    ];
  }

  private prActions(prId: number) {
    return [{ title: 'Open Pull Request', run: () => vscode.commands.executeCommand('adoWorkbench.pr.open', prId) }];
  }

  private approvalActions(conn: AdoConnection, a: ReleaseApproval) {
    const actions: Array<{ title: string; run: () => unknown }> = [
      { title: 'Approve…', run: () => vscode.commands.executeCommand('adoWorkbench.releases.approve', { kind: 'approval', approval: a }) },
    ];
    if (a.release) {
      const url = releaseWebUrl(conn.remote.orgUrl, conn.repo.project.name, a.release);
      actions.push({ title: 'Open in Browser', run: () => vscode.env.openExternal(vscode.Uri.parse(url)) });
    }
    return actions;
  }
}

async function show(severity: Severity, text: string, actions: Array<{ title: string; run: () => unknown }>): Promise<void> {
  const titles = actions.map((a) => a.title);
  const choice =
    severity === 'error'
      ? await vscode.window.showErrorMessage(text, ...titles)
      : severity === 'warning'
        ? await vscode.window.showWarningMessage(text, ...titles)
        : await vscode.window.showInformationMessage(text, ...titles);
  const action = actions.find((a) => a.title === choice);
  if (action) {
    await action.run();
  }
}

export function registerNotifications(context: vscode.ExtensionContext, connections: ConnectionManager, views: BadgeViews): void {
  const service = new NotificationService(connections, views);
  context.subscriptions.push(service);
}
