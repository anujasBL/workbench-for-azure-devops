/**
 * Replaces src/api/client in the screenshot build. Answers the calls the views
 * make with the sample data in fixtures.ts. It never sends a request.
 */
import type { PullRequestSearch } from '../../src/api/client';
import type { WorkItem } from '../../src/api/types';
import * as data from './fixtures';

const delay = <T>(value: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), 30));
const byIds = (ids: number[]): WorkItem[] => ids.map((id) => data.WORK_ITEMS.find((w) => w.id === id)).filter((w): w is WorkItem => !!w);

const answers: Record<string, (...args: never[]) => unknown> = {
  getCurrentUser: () => data.ME,
  getRepository: () => data.REPO,
  listPullRequests: (_repo: string, search: PullRequestSearch) => {
    const s = search as { creatorId?: string; reviewerId?: string };
    return data.PULL_REQUESTS.filter(
      (p) => (!s.creatorId || p.createdBy.id === s.creatorId) && (!s.reviewerId || p.reviewers.some((r) => r.id === s.reviewerId)),
    );
  },
  getPullRequest: (_repo: string, id: number) => data.PULL_REQUESTS.find((p) => p.pullRequestId === id),
  getIterations: () => data.PR_ITERATIONS,
  getIterationChanges: () => data.PR_CHANGES,
  getThreads: () => data.PR_THREADS,
  listPolicyEvaluations: () => data.PR_POLICIES,
  getPullRequestWorkItemRefs: () => data.PR_WORK_ITEM_REFS,
  getPullRequestCommits: () => data.PR_COMMITS,
  getCommit: (_repo: string, id: string) => data.PR_COMMITS.find((c) => c.commitId === id),
  getCommitChanges: () => data.PR_CHANGES.slice(1, 3),
  getFileContent: (_repo: string, path: string, commit: string) => ({ content: data.fileAt(path, commit), isBinary: false }),

  listDefinitions: () => data.DEFINITIONS,
  listBuilds: () => data.BUILDS,
  getBuild: (id: number) => data.BUILDS.find((b) => b.id === id),
  getTimeline: (id: number) => data.timeline(id),
  listArtifacts: () => data.ARTIFACTS,
  listMyPipelineApprovals: () => data.PIPELINE_APPROVALS,
  getPipelineApprovals: () => data.PIPELINE_APPROVALS,

  listReleaseDefinitions: () => data.RELEASE_DEFINITIONS,
  getReleaseDefinition: (id: number) => data.RELEASE_DEFINITIONS.find((d) => d.id === id),
  listReleases: (definitionId: number) => data.RELEASES.filter((r) => r.releaseDefinition.id === definitionId),
  getRelease: (id: number) => data.RELEASES.find((r) => r.id === id),
  listPendingApprovals: () => [data.RELEASE_APPROVAL],

  queryByWiql: () => ({ queryType: 'flat', workItems: data.ASSIGNED_TO_ME.map((id) => ({ id })) }),
  runSavedQuery: (id: string) => ({ queryType: 'flat', workItems: (data.SAVED_QUERY_RESULTS[id] ?? []).map((i) => ({ id: i })) }),
  listQueryRoots: () => data.QUERY_ROOTS,
  getWorkItems: (ids: number[]) => byIds(ids),
  getWorkItem: (id: number) => byIds([id])[0],
  getWorkItemComments: () => data.WORK_ITEM_COMMENTS,

  listTeams: () => data.TEAMS,
  getTeamMembers: () => data.TEAM_MEMBERS,
  getCurrentIteration: () => data.ITERATION,
  getIterationWorkItems: () => data.ITERATION_RELATIONS,

  listWikis: () => data.WIKIS,
  getWikiPageTree: (wiki: { id: string }) => data.WIKI_TREES[wiki.id],
};

/** Unknown calls fail loudly: the capture script shows them, so the sample data can be extended. */
export class AdoClient {
  constructor() {
    return new Proxy(this, {
      get: (_target, name) => {
        if (typeof name !== 'string' || name === 'then') {
          return undefined;
        }
        if (name === 'clearCurrentUser') {
          return () => undefined;
        }
        const answer = answers[name];
        return (...args: never[]) =>
          answer ? delay(answer(...args)) : Promise.reject(new Error(`The screenshot client has no sample data for ${name}().`));
      },
    });
  }
}
