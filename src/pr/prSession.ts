import * as vscode from 'vscode';
import {
  GitCommit,
  GitPullRequest,
  GitPullRequestChange,
  GitPullRequestIteration,
  PullRequestThread,
  WorkItem,
} from '../api/types';
import { ConnectionManager } from '../connection';
import { AdoClient } from '../api/client';
import { isAdoError } from '../api/errors';
import { log } from '../util/log';
import { PolicyCheck, policyChecks } from './policyModel';
import { changeKind, commitFileChanges, fileChanges } from './prModel';
import { prUri } from './prUri';

/** Everything loaded for one open pull request. */
export interface PrSession {
  pr: GitPullRequest;
  repoId: string;
  latestIteration: GitPullRequestIteration;
  /** Merge base: left side of every diff. */
  baseCommit: string;
  /** Latest source commit: right side of every diff. */
  headCommit: string;
  changes: GitPullRequestChange[];
  threads: PullRequestThread[];
  workItems: WorkItem[];
  /** Branch policy checks; undefined when they could not be read (see checksError). */
  checks?: PolicyCheck[];
  checksError?: string;
  loadedAt: number;
}

/** What a diff compares: the whole pull request, or one of its commits with its parent. */
export interface DiffScope {
  /** Set for a single commit. */
  commit?: GitCommit;
  baseCommit: string;
  headCommit: string;
  changes: GitPullRequestChange[];
}

/** Policy checks for a PR. Never throws: policies are extra information, not a reason to fail loading. */
export async function loadChecks(client: AdoClient, projectId: string, prId: number): Promise<{ checks?: PolicyCheck[]; checksError?: string }> {
  try {
    return { checks: policyChecks(await client.listPolicyEvaluations(projectId, prId)) };
  } catch (e) {
    log.warn(`Could not read branch policies of PR ${prId}: ${e instanceof Error ? e.message : String(e)}`);
    const checksError =
      isAdoError(e) && (e.kind === 'forbidden' || e.kind === 'auth')
        ? 'You do not have permission to read branch policies, or the token is missing the Code (read) scope.'
        : 'Branch policies could not be loaded.';
    return { checksError };
  }
}

/**
 * Loads and caches pull request details. The tree, overview, diffs and
 * comment threads all read from here, so a PR is fetched once and refreshed
 * in one place.
 */
export class PrService implements vscode.Disposable {
  private readonly sessions = new Map<number, PrSession>();
  private readonly loading = new Map<number, Promise<PrSession>>();
  private readonly emitter = new vscode.EventEmitter<PrSession>();
  readonly onDidUpdate = this.emitter.event;
  private readonly removedEmitter = new vscode.EventEmitter<number | undefined>();
  /** Fires with a PR id when its session is dropped, or undefined when all are. */
  readonly onDidRemove = this.removedEmitter.event;
  /** Changes per commit. They never change, so they are kept until the connection does. */
  private readonly commitScopes = new Map<string, Promise<DiffScope>>();
  private readonly subscription: vscode.Disposable;
  /** Bumped when the connection changes; results from older generations are dropped. */
  private generation = 0;
  /** Latest thread-refresh request per PR, so an older response cannot overwrite a newer one. */
  private readonly threadSeq = new Map<number, number>();

  constructor(private readonly connections: ConnectionManager) {
    this.subscription = connections.onDidChange(() => {
      this.generation++;
      this.sessions.clear();
      this.loading.clear();
      this.threadSeq.clear();
      this.commitScopes.clear();
      this.removedEmitter.fire(undefined);
    });
  }

  dispose(): void {
    this.subscription.dispose();
    this.emitter.dispose();
    this.removedEmitter.dispose();
  }

  get(prId: number): PrSession | undefined {
    return this.sessions.get(prId);
  }

  all(): PrSession[] {
    return [...this.sessions.values()];
  }

  /** Returns the cached session, or loads it. `force` reloads everything. */
  async load(prId: number, force = false): Promise<PrSession> {
    if (!force) {
      const cached = this.sessions.get(prId);
      if (cached) {
        return cached;
      }
    }
    const inFlight = this.loading.get(prId);
    if (inFlight) {
      return inFlight;
    }
    const promise = this.fetch(prId).finally(() => {
      if (this.loading.get(prId) === promise) {
        this.loading.delete(prId);
      }
    });
    this.loading.set(prId, promise);
    return promise;
  }

  private async fetch(prId: number): Promise<PrSession> {
    const generation = this.generation;
    const conn = this.connections.connection;
    if (!conn) {
      throw new Error('Not connected to Azure DevOps.');
    }
    const { client } = conn;
    const repoId = conn.repo.id;
    const [pr, iterations, workItemRefs, policy] = await Promise.all([
      client.getPullRequest(repoId, prId),
      client.getIterations(repoId, prId),
      client.getPullRequestWorkItemRefs(repoId, prId),
      loadChecks(client, conn.repo.project.id, prId),
    ]);
    const latestIteration = iterations.reduce<GitPullRequestIteration | undefined>(
      (a, b) => (!a || b.id > a.id ? b : a),
      undefined,
    );
    if (!latestIteration) {
      throw new Error(`Pull request ${prId} has no iterations yet.`);
    }
    const [changes, threads, workItems] = await Promise.all([
      client.getIterationChanges(repoId, prId, latestIteration.id),
      client.getThreads(repoId, prId, latestIteration.id, 0),
      workItemRefs.length
        ? client.getWorkItems(workItemRefs.map((r) => Number(r.id)).filter((n) => Number.isFinite(n)))
        : Promise.resolve([]),
    ]);
    const session: PrSession = {
      pr,
      repoId,
      latestIteration,
      baseCommit: latestIteration.commonRefCommit?.commitId ?? latestIteration.targetRefCommit.commitId,
      headCommit: latestIteration.sourceRefCommit.commitId,
      changes: fileChanges(changes),
      threads,
      workItems,
      ...policy,
      loadedAt: Date.now(),
    };
    log.debug(`Loaded PR ${prId}: iteration ${latestIteration.id}, ${session.changes.length} files, ${threads.length} threads`);
    if (generation !== this.generation) {
      return session; // the connection changed while loading: don't cache data from the old one
    }
    this.sessions.set(prId, session);
    this.emitter.fire(session);
    return session;
  }

  /** Reloads only the threads of a loaded PR (after a comment is posted). */
  async refreshThreads(prId: number): Promise<PrSession> {
    const session = this.sessions.get(prId);
    const conn = this.connections.connection;
    if (!session || !conn) {
      return this.load(prId, true);
    }
    const seq = (this.threadSeq.get(prId) ?? 0) + 1;
    this.threadSeq.set(prId, seq);
    const generation = this.generation;
    const threads = await conn.client.getThreads(session.repoId, prId, session.latestIteration.id, 0);
    if (generation !== this.generation || this.threadSeq.get(prId) !== seq || this.sessions.get(prId) !== session) {
      return this.sessions.get(prId) ?? session; // a newer refresh or reload superseded this one
    }
    session.threads = threads;
    this.emitter.fire(session);
    return session;
  }

  /** Reloads the PR itself (status, votes) and fires an update; reloads everything if the iteration moved. */
  async refreshPullRequest(prId: number): Promise<PrSession> {
    const session = this.sessions.get(prId);
    const conn = this.connections.connection;
    if (!session || !conn) {
      return this.load(prId, true);
    }
    const generation = this.generation;
    // Votes and pushes change policy results, so read them again too.
    const [pr, policy] = await Promise.all([
      conn.client.getPullRequest(session.repoId, prId),
      loadChecks(conn.client, conn.repo.project.id, prId),
    ]);
    if (generation !== this.generation || this.sessions.get(prId) !== session) {
      return this.sessions.get(prId) ?? session;
    }
    if (pr.lastMergeSourceCommit?.commitId !== session.pr.lastMergeSourceCommit?.commitId) {
      return this.load(prId, true);
    }
    session.pr = pr;
    session.checks = policy.checks;
    session.checksError = policy.checksError;
    this.emitter.fire(session);
    return session;
  }

  /** The changes of one commit, compared with its first parent. */
  commitScope(repoId: string, commitId: string): Promise<DiffScope> {
    const cached = this.commitScopes.get(commitId);
    if (cached) {
      return cached;
    }
    const conn = this.connections.connection;
    if (!conn) {
      return Promise.reject(new Error('Not connected to Azure DevOps.'));
    }
    const scope = Promise.all([conn.client.getCommit(repoId, commitId), conn.client.getCommitChanges(repoId, commitId)]).then(
      ([commit, changes]) => ({
        commit,
        baseCommit: commit.parents?.[0] ?? '',
        headCommit: commitId,
        changes: commitFileChanges(changes),
      }),
    );
    this.commitScopes.set(commitId, scope);
    scope.catch(() => {
      if (this.commitScopes.get(commitId) === scope) {
        this.commitScopes.delete(commitId);
      }
    });
    return scope;
  }

  /** The commit and path to read each side of a change from; no commit where the file does not exist. */
  diffSides(scope: Pick<DiffScope, 'baseCommit' | 'headCommit'>, change: GitPullRequestChange) {
    const kind = changeKind(change);
    const path = change.item.path;
    return {
      left: { commit: kind === 'add' ? '' : scope.baseCommit, path: change.originalPath ?? path },
      right: { commit: kind === 'delete' ? '' : scope.headCommit, path },
    };
  }

  /** URIs for both sides of a changed file's diff. */
  diffUris(
    session: PrSession,
    change: GitPullRequestChange,
    scope: Pick<DiffScope, 'baseCommit' | 'headCommit'> = session,
  ): { left: vscode.Uri; right: vscode.Uri } {
    const path = change.item.path;
    const sides = this.diffSides(scope, change);
    const left = prUri({
      repoId: session.repoId,
      prId: session.pr.pullRequestId,
      commit: sides.left.commit,
      side: 'left',
      filePath: path,
      contentPath: sides.left.path,
    });
    const right = prUri({
      repoId: session.repoId,
      prId: session.pr.pullRequestId,
      commit: sides.right.commit,
      side: 'right',
      filePath: path,
      contentPath: path,
    });
    return { left, right };
  }

  async openDiff(prId: number, path: string, scope?: DiffScope): Promise<void> {
    const session = await this.load(prId);
    const change = (scope ?? session).changes.find((c) => c.item.path === path);
    if (!change) {
      void vscode.window.showWarningMessage(`${path} is not changed in pull request ${prId}.`);
      return;
    }
    const { left, right } = this.diffUris(session, change, scope);
    const where = scope?.commit ? `commit ${scope.commit.commitId.slice(0, 8)}` : `PR #${prId}`;
    const name = path.split('/').pop() ?? path;
    await vscode.commands.executeCommand('vscode.diff', left, right, `${name} (${where})`, { preview: true });
  }
}
