/**
 * Pure change detection for notifications: compares the previous poll with
 * the current one. The first poll (previous undefined) is a baseline and
 * never produces events, so opening VS Code does not replay old news.
 */
import { Build, GitPullRequest, IdentityRefWithVote, ReleaseApproval } from '../api/types';
import { buildStatusKind, STATUS_ICON } from '../pipelines/pipelineModel';
import { shortRef, voteLabel } from '../pr/prModel';

export type Severity = 'info' | 'warning' | 'error';

/** Runs that were queued or running last time and have finished now. */
export function finishedRuns(prev: readonly Build[] | undefined, next: readonly Build[]): Build[] {
  if (!prev) {
    return [];
  }
  const before = new Map(prev.map((b) => [b.id, b]));
  return next.filter((b) => {
    const old = before.get(b.id);
    return b.status === 'completed' && !!old && old.status !== 'completed';
  });
}

export function activeRuns(builds: readonly Build[]): Build[] {
  return builds.filter((b) => {
    const k = buildStatusKind(b);
    return k === 'running' || k === 'queued';
  });
}

export function runSeverity(b: Build): Severity {
  const k = buildStatusKind(b);
  return k === 'failed' ? 'error' : k === 'partial' ? 'warning' : 'info';
}

export function runMessage(b: Build): string {
  const label = STATUS_ICON[buildStatusKind(b)].label.toLowerCase();
  return `${b.definition.name} ${b.buildNumber} ${label} on ${shortRef(b.sourceBranch)}.`;
}

function myReviewer(pr: GitPullRequest, me: string): IdentityRefWithVote | undefined {
  return pr.reviewers?.find((r) => r.id === me);
}

/** Active, published pull requests by someone else where I have not voted (or declined). */
export function waitingForMyReview(prs: readonly GitPullRequest[], me: string): GitPullRequest[] {
  return prs.filter((pr) => {
    const r = myReviewer(pr, me);
    return pr.status === 'active' && !pr.isDraft && pr.createdBy?.id !== me && (!r || (r.vote === 0 && !r.hasDeclined));
  });
}

/** Pull requests that newly wait for my review: added since the last poll, or published from draft. */
export function newReviewRequests(prev: readonly GitPullRequest[] | undefined, next: readonly GitPullRequest[], me: string): GitPullRequest[] {
  if (!prev) {
    return [];
  }
  const before = new Map(prev.map((pr) => [pr.pullRequestId, pr]));
  return waitingForMyReview(next, me).filter((pr) => {
    const old = before.get(pr.pullRequestId);
    return !old || (old.isDraft && !pr.isDraft);
  });
}

export interface VoteEvent {
  pr: GitPullRequest;
  reviewer: IdentityRefWithVote;
}

/** Votes cast or changed by others on my pull requests since the last poll (resets are ignored). */
export function newVotes(prev: readonly GitPullRequest[] | undefined, next: readonly GitPullRequest[], me: string): VoteEvent[] {
  if (!prev) {
    return [];
  }
  const before = new Map(prev.map((pr) => [pr.pullRequestId, pr]));
  const events: VoteEvent[] = [];
  for (const pr of next) {
    const old = before.get(pr.pullRequestId);
    if (!old) {
      continue; // a new pull request: its votes are not news yet
    }
    const oldVotes = new Map((old.reviewers ?? []).map((r) => [r.id, r.vote]));
    for (const r of pr.reviewers ?? []) {
      if (r.id !== me && r.vote !== 0 && oldVotes.get(r.id) !== r.vote) {
        events.push({ pr, reviewer: r });
      }
    }
  }
  return events;
}

export function voteSeverity(vote: number): Severity {
  return vote === -10 ? 'error' : vote === -5 ? 'warning' : 'info';
}

export function voteMessage(e: VoteEvent): string {
  return `${e.reviewer.displayName}: ${voteLabel(e.reviewer.vote)} on your pull request #${e.pr.pullRequestId} "${e.pr.title}".`;
}

export function reviewMessage(pr: GitPullRequest): string {
  return `${pr.createdBy.displayName} asks you to review #${pr.pullRequestId} "${pr.title}".`;
}

/** Approvals waiting for me that were not waiting last time. */
export function newApprovals(prev: readonly ReleaseApproval[] | undefined, next: readonly ReleaseApproval[]): ReleaseApproval[] {
  if (!prev) {
    return [];
  }
  const before = new Set(prev.map((a) => a.id));
  return next.filter((a) => !before.has(a.id));
}

export function approvalMessage(a: ReleaseApproval): string {
  const phase = a.approvalType === 'postDeploy' ? 'Post-deployment' : 'Pre-deployment';
  return `${phase} approval waiting for you: ${a.releaseEnvironment?.name ?? 'a stage'} of ${a.release?.name ?? 'a release'}${
    a.releaseDefinition?.name ? ` (${a.releaseDefinition.name})` : ''
  }.`;
}

/** Badge for a view: undefined hides it. */
export function badge(count: number, one: string, many: string): { value: number; tooltip: string } | undefined {
  return count > 0 ? { value: count, tooltip: count === 1 ? one : many.replace('{n}', String(count)) } : undefined;
}
