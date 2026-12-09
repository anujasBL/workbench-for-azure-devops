import * as assert from 'assert';
import { Build, GitPullRequest, IdentityRefWithVote } from '../../src/api/types';
import {
  activeRuns,
  approvalMessage,
  badge,
  finishedRuns,
  newApprovals,
  newReviewRequests,
  newVotes,
  runMessage,
  runSeverity,
  voteMessage,
  waitingForMyReview,
} from '../../src/notifications/notifyModel';

function build(id: number, status: Build['status'], result?: Build['result']): Build {
  return { id, buildNumber: `20261209.${id}`, status, result, sourceBranch: 'refs/heads/feature/x', definition: { id: 1, name: 'CI' } };
}

function pr(id: number, reviewers: IdentityRefWithVote[], over: Partial<GitPullRequest> = {}): GitPullRequest {
  return {
    pullRequestId: id,
    title: `PR ${id}`,
    status: 'active',
    createdBy: { id: 'author', displayName: 'Author' },
    creationDate: '2026-12-01',
    sourceRefName: 'refs/heads/x',
    targetRefName: 'refs/heads/main',
    reviewers,
    repository: { id: 'r', name: 'r', project: { id: 'p', name: 'p' } },
    ...over,
  };
}

const ME = 'me';
const meNoVote = { id: ME, displayName: 'Me', vote: 0 as const };

describe('notifyModel', () => {
  it('reports runs that finished since the last poll, never on the first poll', () => {
    const before = [build(1, 'inProgress'), build(2, 'completed', 'succeeded'), build(3, 'notStarted')];
    const after = [build(1, 'completed', 'failed'), build(2, 'completed', 'succeeded'), build(3, 'inProgress'), build(4, 'completed', 'succeeded')];
    assert.deepStrictEqual(finishedRuns(undefined, after), []);
    assert.deepStrictEqual(finishedRuns(before, after).map((b) => b.id), [1]);
    assert.deepStrictEqual(activeRuns(after).map((b) => b.id), [3]);
  });

  it('describes runs and their severity', () => {
    const failed = build(1, 'completed', 'failed');
    assert.strictEqual(runMessage(failed), 'CI 20261209.1 failed on feature/x.');
    assert.strictEqual(runSeverity(failed), 'error');
    assert.strictEqual(runSeverity(build(2, 'completed', 'partiallySucceeded')), 'warning');
    assert.strictEqual(runSeverity(build(3, 'completed', 'succeeded')), 'info');
  });

  it('lists pull requests waiting for my review', () => {
    const prs = [
      pr(1, [meNoVote]),
      pr(2, [{ ...meNoVote, vote: 10 }]),
      pr(3, [meNoVote], { isDraft: true }),
      pr(4, [meNoVote], { createdBy: { id: ME, displayName: 'Me' } }),
      pr(5, [{ ...meNoVote, hasDeclined: true }]),
      pr(6, []), // reviewer through a group
    ];
    assert.deepStrictEqual(waitingForMyReview(prs, ME).map((p) => p.pullRequestId), [1, 6]);
  });

  it('reports new review requests and drafts that were published', () => {
    const before = [pr(1, [meNoVote]), pr(2, [meNoVote], { isDraft: true })];
    const after = [pr(1, [meNoVote]), pr(2, [meNoVote]), pr(3, [meNoVote])];
    assert.deepStrictEqual(newReviewRequests(undefined, after, ME), []);
    assert.deepStrictEqual(newReviewRequests(before, after, ME).map((p) => p.pullRequestId), [2, 3]);
  });

  it('reports votes by others on my pull requests, not resets or new PRs', () => {
    const before = [pr(1, [{ id: 'a', displayName: 'Ana', vote: 0 }, { id: 'b', displayName: 'Ben', vote: 10 }, { id: ME, displayName: 'Me', vote: 0 }])];
    const after = [
      pr(1, [{ id: 'a', displayName: 'Ana', vote: -5 }, { id: 'b', displayName: 'Ben', vote: 0 }, { id: ME, displayName: 'Me', vote: 10 }]),
      pr(2, [{ id: 'a', displayName: 'Ana', vote: 10 }]),
    ];
    const events = newVotes(before, after, ME);
    assert.deepStrictEqual(events.map((e) => [e.pr.pullRequestId, e.reviewer.id, e.reviewer.vote]), [[1, 'a', -5]]);
    assert.strictEqual(voteMessage(events[0]), 'Ana: Waiting for author on your pull request #1 "PR 1".');
    assert.deepStrictEqual(newVotes(undefined, after, ME), []);
  });

  it('reports approvals that are newly waiting', () => {
    const a = { id: 1, status: 'pending' as const };
    const b = {
      id: 2,
      status: 'pending' as const,
      approvalType: 'postDeploy' as const,
      release: { id: 9, name: 'Release-9' },
      releaseDefinition: { id: 1, name: 'Web' },
      releaseEnvironment: { id: 3, name: 'Prod' },
    };
    assert.deepStrictEqual(newApprovals(undefined, [a, b]), []);
    assert.deepStrictEqual(newApprovals([a], [a, b]).map((x) => x.id), [2]);
    assert.strictEqual(approvalMessage(b), 'Post-deployment approval waiting for you: Prod of Release-9 (Web).');
  });

  it('builds badges', () => {
    assert.strictEqual(badge(0, 'one', '{n} many'), undefined);
    assert.deepStrictEqual(badge(1, 'one', '{n} many'), { value: 1, tooltip: 'one' });
    assert.deepStrictEqual(badge(3, 'one', '{n} many'), { value: 3, tooltip: '3 many' });
  });
});
