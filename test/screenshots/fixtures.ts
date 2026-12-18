/**
 * Sample data for the Marketplace screenshots. Everything here is made up:
 * the organization is "contoso", the project "Fabrikam", and the people are
 * fictional. Never put real organization, project or people names here.
 */
import type {
  Build,
  BuildArtifact,
  BuildDefinitionReference,
  CurrentUser,
  GitCommit,
  GitPullRequest,
  GitPullRequestChange,
  GitPullRequestIteration,
  GitRepository,
  IdentityRef,
  PipelineApproval,
  PolicyEvaluationRecord,
  PullRequestThread,
  QueryHierarchyItem,
  Release,
  ReleaseApproval,
  ReleaseCondition,
  ReleaseDefinition,
  ReleaseEnvironment,
  TeamMember,
  TeamSettingsIteration,
  TimelineRecord,
  WebApiTeam,
  WikiPage,
  WikiV2,
  WorkItem,
  WorkItemComment,
} from '../../src/api/types';

const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60e3).toISOString();
const ORG = 'https://dev.azure.com/contoso';

export const ME: CurrentUser = { id: 'u-avery', displayName: 'Avery Chen', uniqueName: 'avery@fabrikam.example' };
const avery: IdentityRef = { id: ME.id, displayName: ME.displayName };
const jordan: IdentityRef = { id: 'u-jordan', displayName: 'Jordan Patel' };
const sam: IdentityRef = { id: 'u-sam', displayName: 'Sam Rivera' };
const riley: IdentityRef = { id: 'u-riley', displayName: 'Riley Kim' };
const team: IdentityRef = { id: 'g-team', displayName: '[Fabrikam]\\Fabrikam Web Team', isContainer: true };
const approvers: IdentityRef = { id: 'g-approvers', displayName: '[Fabrikam]\\Release Approvers', isContainer: true };

export const REPO: GitRepository = {
  id: 'repo-web',
  name: 'fabrikam-web',
  defaultBranch: 'refs/heads/main',
  webUrl: `${ORG}/Fabrikam/_git/fabrikam-web`,
  project: { id: 'proj-fabrikam', name: 'Fabrikam' },
};
const repoRef = { id: REPO.id, name: REPO.name, project: REPO.project };

// ------------------------------------------------------------ pull requests

function pr(p: Partial<GitPullRequest> & Pick<GitPullRequest, 'pullRequestId' | 'title' | 'createdBy' | 'sourceRefName'>): GitPullRequest {
  return {
    status: 'active',
    creationDate: ago(60 * 24),
    targetRefName: 'refs/heads/main',
    mergeStatus: 'succeeded',
    reviewers: [],
    repository: repoRef,
    lastMergeSourceCommit: { commitId: 'b1'.padEnd(40, '0') },
    lastMergeTargetCommit: { commitId: 'a1'.padEnd(40, '0') },
    ...p,
  };
}

export const PULL_REQUESTS: GitPullRequest[] = [
  pr({
    pullRequestId: 216,
    title: 'Show the payment status on the order page',
    createdBy: avery,
    sourceRefName: 'refs/heads/feature/order-payment-status',
    creationDate: ago(5 * 60),
    reviewers: [
      { ...jordan, vote: 10 },
      { ...sam, vote: -5 },
      { ...team, vote: 0, isRequired: true },
    ],
  }),
  pr({
    pullRequestId: 214,
    title: 'Add retry with backoff to the payment client',
    description:
      'Calls to the payment service fail now and then with 503 during deployments. This adds a retry with exponential backoff to `PaymentClient`.\n\n' +
      '- Retries GET and idempotent POST requests up to 3 times\n- Honors the `Retry-After` header\n- Logs each retry at debug level\n\nCloses #4512.',
    createdBy: jordan,
    sourceRefName: 'refs/heads/feature/payment-retry',
    creationDate: ago(26 * 60),
    reviewers: [
      { ...avery, vote: 0 },
      { ...sam, vote: 10 },
      { ...team, vote: 0, isRequired: true },
    ],
  }),
  pr({
    pullRequestId: 211,
    title: 'Upgrade the logging library to 5.2',
    createdBy: sam,
    sourceRefName: 'refs/heads/chore/logging-5.2',
    creationDate: ago(2 * 24 * 60),
    reviewers: [
      { ...avery, vote: 10 },
      { ...riley, vote: 10 },
    ],
    autoCompleteSetBy: sam,
  }),
  pr({
    pullRequestId: 207,
    title: 'Cache exchange rates for ten minutes',
    createdBy: riley,
    sourceRefName: 'refs/heads/feature/rate-cache',
    creationDate: ago(4 * 24 * 60),
    mergeStatus: 'conflicts',
    reviewers: [{ ...jordan, vote: -10 }],
  }),
  pr({
    pullRequestId: 205,
    title: 'Dark mode for the checkout',
    createdBy: riley,
    sourceRefName: 'refs/heads/feature/checkout-dark-mode',
    creationDate: ago(6 * 24 * 60),
    isDraft: true,
  }),
];

export const PR_ITERATIONS: GitPullRequestIteration[] = [1, 2, 3].map((id) => ({
  id,
  sourceRefCommit: { commitId: `${id}c`.padEnd(40, '0') },
  targetRefCommit: { commitId: 'a1'.padEnd(40, '0') },
  commonRefCommit: { commitId: 'a1'.padEnd(40, '0') },
}));

export const PR_CHANGES: GitPullRequestChange[] = [
  ['/src/payments/PaymentClient.ts', 'edit'],
  ['/src/payments/retry.ts', 'add'],
  ['/src/payments/retry.test.ts', 'add'],
  ['/src/config/defaults.json', 'edit'],
  ['/docs/payments.md', 'edit'],
].map(([path, changeType], i) => ({ changeTrackingId: i + 1, changeType, item: { path } }));

const prCommit = (id: string, author: string, comment: string, minutes: number, parent: string): GitCommit => ({
  commitId: id.padEnd(40, '0'),
  author: { name: author, date: ago(minutes) },
  comment,
  parents: [parent.padEnd(40, '0')],
});

export const PR_COMMITS: GitCommit[] = [
  prCommit('3c', 'Jordan Patel', 'Read the retry count from config', 240, '2c'),
  prCommit('2c', 'Jordan Patel', 'Honor the Retry-After header\n\nThe payment service sends it with every 503.', 310, '1c'),
  prCommit('1c', 'Jordan Patel', 'Retry failed payment calls with backoff', 26 * 60, 'a1'),
];

const RETRY = `import { config } from '../config';

const IDEMPOTENT = new Set(['GET', 'HEAD', 'PUT', 'DELETE']);

/** Calls \`send\` again after a 503, waiting longer each time. */
export async function withRetry(method: string, send: () => Promise<Response>): Promise<Response> {
  const attempts = IDEMPOTENT.has(method) ? config.payments.maxRetries : 0;
  for (let attempt = 0; ; attempt++) {
    const response = await send();
    if (response.status !== 503 || attempt >= attempts) {
      return response;
    }
    await delay(retryAfter(response) ?? 250 * 2 ** attempt);
  }
}
`;

const CLIENT = (body: string) => `import { Payment } from './types';

export class PaymentClient {
  constructor(private readonly baseUrl: string) {}

  async get(id: string): Promise<Payment> {
${body}
    if (!response.ok) {
      throw new PaymentError(response.status);
    }
    return response.json();
  }
}
`;

/** [before, after] of each file in the pull request. */
const FILES: Record<string, [string, string]> = {
  '/src/payments/PaymentClient.ts': [
    CLIENT('    const response = await fetch(`${this.baseUrl}/payments/${id}`);'),
    CLIENT('    const url = `${this.baseUrl}/payments/${id}`;\n    const response = await withRetry(\'GET\', () => fetch(url));').replace("types';\n", "types';\nimport { withRetry } from './retry';\n"),
  ],
  '/src/payments/retry.ts': ['', RETRY],
  '/src/payments/retry.test.ts': ['', "import { withRetry } from './retry';\n\ntest('retries a 503', async () => {\n  const send = responses(503, 200);\n  expect((await withRetry('GET', send)).status).toBe(200);\n});\n"],
  '/src/config/defaults.json': ['{\n  "payments": {\n    "timeoutSeconds": 30\n  }\n}\n', '{\n  "payments": {\n    "timeoutSeconds": 30,\n    "maxRetries": 3\n  }\n}\n'],
  '/docs/payments.md': ['# Payments\n\nCalls time out after 30 seconds.\n', '# Payments\n\nCalls time out after 30 seconds. Calls that are safe to repeat are retried up to three times.\n'],
};

export const fileAt = (path: string, commit: string): string => FILES[path]?.[commit.startsWith('a1') ? 0 : 1] ?? '';

const comment = (id: number, author: IdentityRef, content: string, minutes: number) => ({
  id,
  parentCommentId: id === 1 ? 0 : 1,
  author,
  content,
  publishedDate: ago(minutes),
  commentType: 'text' as const,
});

export const PR_THREADS: PullRequestThread[] = [
  {
    id: 1,
    status: 'active',
    comments: [
      comment(1, sam, 'Looks good. Should the retry count come from config, so we can turn it down in tests?', 300),
      comment(2, jordan, 'Good idea, it now reads `payments.maxRetries` with a default of 3.', 240),
    ],
  },
  {
    id: 2,
    status: 'active',
    threadContext: { filePath: '/src/payments/retry.ts', rightFileStart: { line: 12, offset: 1 }, rightFileEnd: { line: 12, offset: 40 } },
    comments: [comment(3, sam, 'Nit: cap the delay at 10 seconds.', 200)],
  },
];

const policy = (id: string, typeId: string, status: PolicyEvaluationRecord['status'], settings: Record<string, unknown>, context?: Record<string, unknown>, isBlocking = true): PolicyEvaluationRecord => ({
  evaluationId: id,
  status,
  configuration: { id: Number(id.slice(1)), isBlocking, isEnabled: true, settings, type: { id: typeId } },
  context: context ?? null,
});

export const PR_POLICIES: PolicyEvaluationRecord[] = [
  policy('e1', '0609b952-1397-4640-95ec-e00a01b2c241', 'rejected', { displayName: 'Fabrikam Web CI' }, { buildId: 878 }),
  policy('e2', 'fa4e907d-c16b-4a4c-9dfa-4906e5d171dd', 'queued', { minimumApproverCount: 2 }),
  policy('e3', 'c6a1889d-b943-4856-b76f-9e46bb6b0df2', 'rejected', {}),
  policy('e4', '40e92b44-2fe1-4dd6-b3d8-74a9c21d0c6e', 'approved', {}),
];

export const PR_WORK_ITEM_REFS = [{ id: '4512' }, { id: '4498' }];

// --------------------------------------------------------------- pipelines

const DEFINITION = { id: 7, name: 'Fabrikam Web CI' };

export const DEFINITIONS: BuildDefinitionReference[] = [{ ...DEFINITION, queueStatus: 'enabled', repository: { id: REPO.id, type: 'TfsGit' } }];

function build(id: number, buildNumber: string, minutes: number, b: Partial<Build>): Build {
  return {
    id,
    buildNumber,
    status: 'completed',
    queueTime: ago(minutes + 1),
    startTime: ago(minutes),
    finishTime: ago(minutes - 6),
    sourceBranch: 'refs/heads/feature/payment-retry',
    sourceVersion: '4f2c9a1e8b7d6c5a4f3e2d1c0b9a8f7e6d5c4b3a',
    reason: 'individualCI',
    definition: DEFINITION,
    requestedFor: jordan,
    repository: { id: REPO.id, type: 'TfsGit' },
    ...b,
  };
}

export const BUILDS: Build[] = [
  build(881, '20261215.3', 30, { status: 'inProgress', result: undefined, finishTime: undefined, reason: 'manual' }),
  build(878, '20261215.2', 95, { result: 'failed' }),
  build(874, '20261215.1', 180, { result: 'succeeded' }),
  build(869, '20261214.4', 22 * 60, { result: 'partiallySucceeded' }),
  build(866, '20261214.3', 25 * 60, { result: 'succeeded' }),
];

const rec = (id: string, type: string, extra: Partial<TimelineRecord> = {}): TimelineRecord => ({ id, type, name: id, ...extra });

export function timeline(buildId: number): TimelineRecord[] {
  if (buildId !== 881) {
    const result = BUILDS.find((b) => b.id === buildId)?.result === 'failed' ? 'failed' : 'succeeded';
    return [
      rec('s1', 'Stage', { name: 'Build', identifier: 'Build', order: 1, state: 'completed', result: 'succeeded' }),
      rec('p1', 'Phase', { parentId: 's1' }),
      rec('j1', 'Job', { parentId: 'p1', name: 'Compile', order: 1, state: 'completed', result: 'succeeded', log: { id: 3 } }),
      rec('s2', 'Stage', { name: 'Test', identifier: 'Test', order: 2, state: 'completed', result }),
      rec('p2', 'Phase', { parentId: 's2' }),
      rec('j2', 'Job', { parentId: 'p2', name: 'Integration tests', order: 1, state: 'completed', result, log: { id: 9 } }),
    ];
  }
  return [
    rec('s1', 'Stage', { name: 'Build', identifier: 'Build', order: 1, state: 'completed', result: 'succeeded', startTime: ago(30), finishTime: ago(24) }),
    rec('p1', 'Phase', { parentId: 's1' }),
    rec('j1', 'Job', { parentId: 'p1', name: 'Compile', order: 1, state: 'completed', result: 'succeeded', startTime: ago(30), finishTime: ago(26), log: { id: 3 } }),
    rec('j2', 'Job', { parentId: 'p1', name: 'Unit tests', order: 2, state: 'completed', result: 'succeededWithIssues', startTime: ago(26), finishTime: ago(24), log: { id: 5 }, warningCount: 1 }),
    rec('t2', 'Task', { parentId: 'j2', name: 'dotnet build', log: { id: 6 }, issues: [{ type: 'warning', message: "CS0618: 'WebClient' is obsolete" }] }),
    rec('s2', 'Stage', { name: 'Test', identifier: 'Test', order: 2, state: 'completed', result: 'succeeded', startTime: ago(24), finishTime: ago(20) }),
    rec('p2', 'Phase', { parentId: 's2' }),
    rec('j3', 'Job', { parentId: 'p2', name: 'Integration tests', order: 1, state: 'completed', result: 'succeeded', startTime: ago(24), finishTime: ago(20), log: { id: 9 } }),
    rec('s3', 'Stage', { name: 'Deploy to Production', identifier: 'Deploy', order: 3, state: 'pending' }),
    rec('cp', 'Checkpoint', { parentId: 's3', state: 'inProgress' }),
    rec('ap-1', 'Checkpoint.Approval', { parentId: 'cp', name: 'Approval', state: 'inProgress' }),
    rec('p3', 'Phase', { parentId: 's3' }),
    rec('j4', 'Job', { parentId: 'p3', name: 'Deploy web app', state: 'pending' }),
  ];
}

export const PIPELINE_APPROVALS: PipelineApproval[] = [
  {
    id: 'ap-1',
    status: 'pending',
    createdOn: ago(19),
    instructions: 'Check the release notes before approving.',
    minRequiredApprovers: 1,
    steps: [
      { assignedApprover: avery, status: 'pending' },
      { assignedApprover: approvers, status: 'pending' },
    ],
    pipeline: { id: DEFINITION.id, name: DEFINITION.name, owner: { id: 881, name: '20261215.3' } },
  },
];

export const ARTIFACTS: BuildArtifact[] = [
  { id: 1, name: 'drop', resource: { type: 'PipelineArtifact', downloadUrl: `${ORG}/_apis/drop`, properties: { artifactsize: '18874368' } } },
  { id: 2, name: 'test-results', resource: { type: 'Container', downloadUrl: `${ORG}/_apis/test-results` } },
];

// ---------------------------------------------------------------- releases

const afterRelease: ReleaseCondition = { conditionType: 'event', name: 'ReleaseStarted' };
const after = (name: string): ReleaseCondition[] => [{ conditionType: 'environmentState', name, value: '4' }];
const fabrikamTeam: IdentityRef = { id: 'g-fteam', displayName: '[Fabrikam]\\Fabrikam Team', isContainer: true };

function stages(releaseId: number, statuses: ReleaseEnvironment['status'][]): ReleaseEnvironment[] {
  const names = ['Web Dev', 'Web QA', 'Web Production', 'Api Dev', 'Api QA', 'Api Production'];
  return names.map((name, i) => {
    const status = statuses[i];
    const id = releaseId * 10 + i;
    const deployed = status === 'succeeded' || status === 'inProgress' || status === 'rejected';
    return {
      id,
      name,
      status,
      rank: i + 1,
      conditions: i % 3 === 0 ? [afterRelease] : after(names[i - 1]),
      preDeployApprovals: [{ id: 900 + id, status: 'approved', isAutomated: true, approvalType: 'preDeploy' }],
      deploySteps: deployed
        ? [{ attempt: 1, status: status === 'inProgress' ? 'inProgress' : status === 'rejected' ? 'failed' : 'succeeded', queuedOn: ago(4), lastModifiedOn: ago(60 * (6 - i)), requestedFor: jordan }]
        : [],
    };
  });
}

function release(id: number, minutes: number, statuses: ReleaseEnvironment['status'][], r: Partial<Release> = {}): Release {
  return {
    id,
    name: `Release-${id}`,
    status: 'active',
    reason: 'manual',
    createdOn: ago(minutes),
    createdBy: jordan,
    releaseDefinition: { id: 4, name: 'Fabrikam Web' },
    environments: stages(id, statuses),
    artifacts: [
      {
        alias: '_fabrikam-web',
        type: 'Build',
        isPrimary: true,
        definitionReference: {
          version: { id: '874', name: '20261215.1' },
          branch: { id: 'refs/heads/main', name: 'refs/heads/main' },
          artifactSourceVersionUrl: { id: `${ORG}/Fabrikam/_build/results?buildId=874` },
        },
      },
    ],
    variables: { appName: { value: 'fabrikam-web' }, apiKey: { value: '', isSecret: true } },
    ...r,
  };
}

const r12 = release(12, 6 * 60, ['succeeded', 'succeeded', 'queued', 'succeeded', 'inProgress', 'notStarted']);
const webProduction = r12.environments![2];
export const RELEASE_APPROVAL: ReleaseApproval = {
  id: 7001,
  status: 'pending',
  approvalType: 'preDeploy',
  attempt: 1,
  approver: fabrikamTeam,
  createdOn: ago(50),
  release: { id: 12, name: 'Release-12' },
  releaseDefinition: { id: 4, name: 'Fabrikam Web' },
  releaseEnvironment: { id: webProduction.id, name: webProduction.name },
};
webProduction.preDeployApprovals = [RELEASE_APPROVAL];

export const RELEASES: Release[] = [
  r12,
  release(11, 2 * 24 * 60, ['succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded']),
  release(10, 4 * 24 * 60, ['succeeded', 'rejected', 'notStarted', 'succeeded', 'succeeded', 'notStarted'], { status: 'abandoned' }),
];

export const RELEASE_DEFINITIONS: ReleaseDefinition[] = [
  { id: 4, name: 'Fabrikam Web', environments: r12.environments!.map((e) => ({ id: e.id, name: e.name, rank: e.rank, conditions: e.conditions })) },
  { id: 5, name: 'Fabrikam Mobile Api' },
];

// -------------------------------------------------------------- work items

function wi(id: number, type: string, title: string, state: string, assigned: IdentityRef | undefined, extra: Record<string, unknown> = {}, relations: WorkItem['relations'] = []): WorkItem {
  return {
    id,
    rev: 3,
    fields: {
      'System.Id': id,
      'System.WorkItemType': type,
      'System.Title': title,
      'System.State': state,
      'System.TeamProject': 'Fabrikam',
      'System.AreaPath': 'Fabrikam',
      'System.IterationPath': 'Fabrikam\\Sprint 12',
      'System.ChangedDate': ago(id % 97),
      'Microsoft.VSTS.Common.Priority': 2,
      ...(assigned ? { 'System.AssignedTo': { id: assigned.id, displayName: assigned.displayName } } : {}),
      ...extra,
    },
    relations,
    _links: { html: { href: `${ORG}/Fabrikam/_workitems/edit/${id}` } },
  };
}

const link = (rel: string, id: number) => ({ rel, url: `${ORG}/_apis/wit/workItems/${id}` });
const remaining = (hours: number) => ({ 'Microsoft.VSTS.Scheduling.RemainingWork': hours });

export const WORK_ITEMS: WorkItem[] = [
  wi(4400, 'Feature', 'Checkout reliability', 'Active', sam, {}, []),
  wi(
    4498,
    'User Story',
    'Resilient calls to the payment service',
    'Active',
    avery,
    {
      'System.Description': '<div>As a customer, I want my payment to go through even when the payment service restarts, without having to try again.</div>',
      'System.Reason': 'Implementation started',
    },
    [
      link('System.LinkTypes.Hierarchy-Reverse', 4400),
      link('System.LinkTypes.Hierarchy-Forward', 4501),
      link('System.LinkTypes.Hierarchy-Forward', 4502),
      link('System.LinkTypes.Related', 4512),
      { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/proj-fabrikam%2Frepo-web%2F214', attributes: { name: 'Pull Request' } },
    ],
  ),
  wi(4501, 'Task', 'Add retry with backoff to PaymentClient', 'Done', jordan, remaining(0), [link('System.LinkTypes.Hierarchy-Reverse', 4498)]),
  wi(4502, 'Task', 'Read the retry count from configuration', 'In Progress', avery, remaining(3), [link('System.LinkTypes.Hierarchy-Reverse', 4498)]),
  wi(4503, 'Task', 'Document the retry settings', 'To Do', avery, remaining(2), [link('System.LinkTypes.Hierarchy-Reverse', 4498)]),
  wi(4512, 'Bug', 'Payments fail with 503 during deployments', 'Active', avery, { 'Microsoft.VSTS.Common.Priority': 1 }),
  wi(4520, 'User Story', 'Show the payment status on the order page', 'Active', jordan, {}, [link('System.LinkTypes.Hierarchy-Forward', 4521), link('System.LinkTypes.Hierarchy-Forward', 4522)]),
  wi(4521, 'Task', 'Add the status badge to the order page', 'In Progress', jordan, remaining(4), [link('System.LinkTypes.Hierarchy-Reverse', 4520)]),
  wi(4522, 'Task', 'Poll the payment status while it is pending', 'To Do', riley, remaining(6), [link('System.LinkTypes.Hierarchy-Reverse', 4520)]),
  wi(4530, 'Bug', 'Order total rounds the tax the wrong way', 'Resolved', riley, {}),
  wi(4541, 'Bug', 'Exchange rate is stale after midnight', 'New', avery, { 'System.IterationPath': 'Fabrikam\\Sprint 13' }),
];

export const ASSIGNED_TO_ME = [4512, 4502, 4503, 4498, 4541];

export const QUERY_ROOTS: QueryHierarchyItem[] = [
  {
    id: 'q-my',
    name: 'My Queries',
    isFolder: true,
    hasChildren: true,
    children: [
      { id: 'q-bugs', name: 'Active bugs', queryType: 'flat' },
      { id: 'q-review', name: 'Ready for review', queryType: 'flat' },
    ],
  },
  {
    id: 'q-shared',
    name: 'Shared Queries',
    isFolder: true,
    isPublic: true,
    hasChildren: true,
    children: [
      { id: 'q-sprint', name: 'Current sprint', queryType: 'tree' },
      { id: 'q-unassigned', name: 'Unassigned work', queryType: 'flat' },
    ],
  },
];

export const SAVED_QUERY_RESULTS: Record<string, number[]> = {
  'q-bugs': [4512, 4530, 4541],
  'q-review': [4530],
  'q-sprint': [4498, 4520],
  'q-unassigned': [],
};

export const WORK_ITEM_COMMENTS: WorkItemComment[] = [
  { id: 1, text: '<div>The retry is in PR 214. Waiting for one more review.</div>', createdBy: jordan, createdDate: ago(180) },
];

// ------------------------------------------------------------------ sprint

export const TEAMS: WebApiTeam[] = [{ id: 'team-web', name: 'Fabrikam Web Team', projectId: REPO.project.id, projectName: 'Fabrikam' }];

export const TEAM_MEMBERS: TeamMember[] = [avery, jordan, sam, riley].map((identity) => ({ identity }));

export const ITERATION: TeamSettingsIteration = {
  id: 'it-12',
  name: 'Sprint 12',
  path: 'Fabrikam\\Sprint 12',
  attributes: { startDate: ago(6 * 24 * 60), finishDate: new Date(NOW + 8 * 24 * 3600e3).toISOString(), timeFrame: 'current' },
};

const child = (source: number, target: number) => ({ rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: source }, target: { id: target } });
const top = (target: number) => ({ rel: null, source: null, target: { id: target } });

export const ITERATION_RELATIONS = [
  top(4498),
  child(4498, 4501),
  child(4498, 4502),
  child(4498, 4503),
  top(4520),
  child(4520, 4521),
  child(4520, 4522),
  top(4512),
  top(4530),
];

// -------------------------------------------------------------------- wiki

export const WIKIS: WikiV2[] = [
  { id: 'wiki-project', name: 'Fabrikam.wiki', type: 'projectWiki', versions: [{ version: 'wikiMaster' }] },
  { id: 'wiki-docs', name: 'Fabrikam Web docs', type: 'codeWiki', mappedPath: '/docs', versions: [{ version: 'main' }] },
];

const page = (path: string, order: number, subPages: WikiPage[] = []): WikiPage => ({ path, order, subPages, isParentPage: subPages.length > 0 });

export const WIKI_TREES: Record<string, WikiPage> = {
  'wiki-project': page('/', 0, [
    page('/Home', 0),
    page('/Onboarding', 1, [page('/Onboarding/Getting Started', 0), page('/Onboarding/Dev Environment', 1)]),
    page('/Architecture', 2),
    page('/Release Process', 3),
    page('/Runbooks', 4, [page('/Runbooks/Rollback', 0)]),
  ]),
  'wiki-docs': page('/', 0, [page('/API', 0), page('/Contributing', 1)]),
};
