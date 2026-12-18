import { isAdoError } from './errors';
import { CredentialProvider, HttpClient, HttpOptions } from './http';
import {
  Build,
  BuildArtifact,
  BuildDefinition,
  PipelineApproval,
  PipelineApprovalUpdate,
  PipelineRun,
  RunPipelineParameters,
  BuildDefinitionReference,
  CommentThreadContext,
  CompletionOptions,
  ConnectionData,
  CurrentUser,
  GitCommit,
  GitCommitChange,
  GitItem,
  GitPullRequest,
  GitPullRequestChange,
  GitPullRequestIteration,
  GitPullRequestIterationChanges,
  GitRepository,
  IdentityRefWithVote,
  JsonPatchOperation,
  ClassificationNode,
  WorkItemTagDefinition,
  WorkItemType,
  WorkItemTypeCategory,
  PullRequestComment,
  QueryHierarchyItem,
  PullRequestStatus,
  PullRequestThread,
  PullRequestUpdate,
  ResourceRef,
  ThreadStatus,
  Timeline,
  TimelineRecord,
  Vote,
  WiqlResult,
  WorkItem,
  WorkItemComment,
  WorkItemStateColor,
  ApprovalStatus,
  Release,
  ReleaseApproval,
  ReleaseDefinition,
  ReleaseEnvironment,
  ReleaseStartMetadata,
  IterationWorkItems,
  NewPullRequest,
  PolicyEvaluationRecord,
  TeamMember,
  TeamSettingsIteration,
  WebApiTeam,
  WikiPage,
  WikiV2,
} from './types';

export interface PullRequestSearch {
  creatorId?: string;
  reviewerId?: string;
  status?: PullRequestStatus;
  sourceRefName?: string;
  targetRefName?: string;
}

export interface NewThread {
  content: string;
  threadContext?: CommentThreadContext;
  changeTrackingId?: number;
  iterationContext?: { firstComparingIteration: number; secondComparingIteration: number };
}

/** Fields fetched for work item lists unless a caller asks for others. */
export const DEFAULT_WORK_ITEM_FIELDS = [
  'System.Id',
  'System.Title',
  'System.State',
  'System.WorkItemType',
  'System.AssignedTo',
  'System.TeamProject',
  'System.ChangedDate',
];

/**
 * The only way the rest of the extension talks to Azure DevOps.
 * Views and commands call these typed methods; paging, retries, rate limits
 * and error mapping live in HttpClient underneath.
 */
export class AdoClient {
  readonly http: HttpClient;
  /** Release Management lives on its own host (vsrm.dev.azure.com). */
  readonly release: HttpClient;
  private currentUser: Promise<CurrentUser> | undefined;

  constructor(
    readonly orgUrl: string,
    readonly project: string,
    credentials: CredentialProvider,
    options: HttpOptions = {},
  ) {
    this.http = new HttpClient(orgUrl, credentials, options);
    this.release = new HttpClient(releaseManagementUrl(orgUrl), credentials, options);
  }

  /** `{project}/_apis/...` path helper; encodes the project name. */
  protected p(path: string): string {
    return `${encodeURIComponent(this.project)}/_apis/${path}`;
  }

  // ---------------------------------------------------------------- identity

  /** The signed-in user, from connectionData (works with Entra tokens and PATs). Cached. */
  getCurrentUser(): Promise<CurrentUser> {
    if (!this.currentUser) {
      this.currentUser = this.http
        .request<ConnectionData>('_apis/connectionData', { apiVersion: null })
        .then((data) => {
          const u = data.authenticatedUser;
          return {
            id: u.id,
            displayName: u.providerDisplayName,
            uniqueName: u.properties?.Account?.$value,
          };
        });
      this.currentUser.catch(() => {
        this.currentUser = undefined;
      });
    }
    return this.currentUser;
  }

  /** Forgets the cached current user, e.g. after the credentials changed. */
  clearCurrentUser(): void {
    this.currentUser = undefined;
  }

  // -------------------------------------------------------------------- git

  getRepository(nameOrId: string): Promise<GitRepository> {
    return this.http.request<GitRepository>(this.p(`git/repositories/${encodeURIComponent(nameOrId)}`));
  }

  /**
   * File content at a commit. Returns undefined content for binary files.
   * https://learn.microsoft.com/rest/api/azure/devops/git/items/get
   */
  async getFileContent(repoId: string, path: string, commitId: string): Promise<{ content: string; isBinary: boolean }> {
    const item = await this.http.request<GitItem>(this.p(`git/repositories/${repoId}/items`), {
      query: {
        path,
        'versionDescriptor.version': commitId,
        'versionDescriptor.versionType': 'commit',
        includeContent: true,
        includeContentMetadata: true,
        $format: 'json',
      },
    });
    if (item.contentMetadata?.isBinary) {
      return { content: '', isBinary: true };
    }
    return { content: item.content ?? '', isBinary: false };
  }

  // ----------------------------------------------------------- pull requests

  private pr(repoId: string, prId?: number, suffix = ''): string {
    const base = `git/repositories/${repoId}/pullrequests`;
    return this.p(prId === undefined ? base : `${base}/${prId}${suffix}`);
  }

  listPullRequests(repoId: string, search: PullRequestSearch, maxItems = 200): Promise<GitPullRequest[]> {
    return this.http.getAllBySkip<GitPullRequest>(this.pr(repoId), {
      query: {
        'searchCriteria.status': search.status ?? 'active',
        'searchCriteria.creatorId': search.creatorId,
        'searchCriteria.reviewerId': search.reviewerId,
        'searchCriteria.sourceRefName': search.sourceRefName,
        'searchCriteria.targetRefName': search.targetRefName,
      },
      pageSize: 100,
      maxItems,
    });
  }

  /**
   * Creates a pull request. Not idempotent: a lost response is not retried,
   * so a network blip cannot open the same pull request twice.
   */
  createPullRequest(repoId: string, pr: NewPullRequest): Promise<GitPullRequest> {
    return this.http.request<GitPullRequest>(this.pr(repoId), {
      method: 'POST',
      query: { supportsIterations: true },
      body: pr,
    });
  }

  getPullRequest(repoId: string, prId: number): Promise<GitPullRequest> {
    return this.http.request<GitPullRequest>(this.pr(repoId, prId));
  }

  async getIterations(repoId: string, prId: number): Promise<GitPullRequestIteration[]> {
    const res = await this.http.request<{ value: GitPullRequestIteration[] }>(this.pr(repoId, prId, '/iterations'));
    return res.value ?? [];
  }

  /**
   * Every change in an iteration compared with the merge base (compareTo 0).
   * The API pages with $top/$skip and reports nextSkip when more remain.
   */
  async getIterationChanges(repoId: string, prId: number, iterationId: number): Promise<GitPullRequestChange[]> {
    const changes: GitPullRequestChange[] = [];
    let skip = 0;
    for (let page = 0; page < 50; page++) {
      const res = await this.http.request<GitPullRequestIterationChanges>(
        this.pr(repoId, prId, `/iterations/${iterationId}/changes`),
        { query: { $top: 2000, $skip: skip, $compareTo: 0 } },
      );
      changes.push(...(res.changeEntries ?? []));
      if (!res.nextSkip || res.nextSkip <= skip) {
        break;
      }
      skip = res.nextSkip;
    }
    return changes;
  }

  /**
   * Comment threads. With iteration ids, Azure DevOps tracks each thread's
   * position onto that diff (base iteration 0 = merge base).
   */
  async getThreads(repoId: string, prId: number, iteration?: number, baseIteration?: number): Promise<PullRequestThread[]> {
    const res = await this.http.request<{ value: PullRequestThread[] }>(this.pr(repoId, prId, '/threads'), {
      query: { $iteration: iteration, $baseIteration: iteration !== undefined ? baseIteration ?? 0 : undefined },
    });
    return res.value ?? [];
  }

  createThread(repoId: string, prId: number, thread: NewThread): Promise<PullRequestThread> {
    const body: Record<string, unknown> = {
      comments: [{ parentCommentId: 0, content: thread.content, commentType: 'text' }],
      status: 'active',
    };
    if (thread.threadContext) {
      body.threadContext = thread.threadContext;
    }
    if (thread.changeTrackingId !== undefined || thread.iterationContext) {
      body.pullRequestThreadContext = {
        changeTrackingId: thread.changeTrackingId,
        iterationContext: thread.iterationContext,
      };
    }
    return this.http.request<PullRequestThread>(this.pr(repoId, prId, '/threads'), { method: 'POST', body });
  }

  replyToThread(repoId: string, prId: number, threadId: number, content: string, parentCommentId: number): Promise<PullRequestComment> {
    return this.http.request<PullRequestComment>(this.pr(repoId, prId, `/threads/${threadId}/comments`), {
      method: 'POST',
      body: { content, parentCommentId, commentType: 'text' },
    });
  }

  setThreadStatus(repoId: string, prId: number, threadId: number, status: ThreadStatus): Promise<PullRequestThread> {
    return this.http.request<PullRequestThread>(this.pr(repoId, prId, `/threads/${threadId}`), {
      method: 'PATCH',
      body: { status },
    });
  }

  /** Casts the signed-in user's vote (adds them as a reviewer if needed). */
  async vote(repoId: string, prId: number, vote: Vote): Promise<IdentityRefWithVote> {
    const me = await this.getCurrentUser();
    return this.http.request<IdentityRefWithVote>(this.pr(repoId, prId, `/reviewers/${me.id}`), {
      method: 'PUT',
      body: { vote },
    });
  }

  /** Completes the PR now. lastMergeSourceCommit guards against completing commits you have not seen. */
  completePullRequest(
    repoId: string,
    prId: number,
    lastMergeSourceCommit: string,
    completionOptions: CompletionOptions,
  ): Promise<GitPullRequest> {
    return this.http.request<GitPullRequest>(this.pr(repoId, prId), {
      method: 'PATCH',
      body: { status: 'completed', lastMergeSourceCommit: { commitId: lastMergeSourceCommit }, completionOptions },
    });
  }

  /** Sets auto-complete: the PR completes once all required policies pass. */
  async setAutoComplete(repoId: string, prId: number, completionOptions: CompletionOptions): Promise<GitPullRequest> {
    const me = await this.getCurrentUser();
    return this.http.request<GitPullRequest>(this.pr(repoId, prId), {
      method: 'PATCH',
      body: { autoCompleteSetBy: { id: me.id }, completionOptions },
    });
  }

  /**
   * Branch policy evaluations for a pull request (build validation, reviewers,
   * comments, work item linking, status checks). Preview API version.
   */
  async listPolicyEvaluations(projectId: string, prId: number): Promise<PolicyEvaluationRecord[]> {
    const res = await this.http.request<PolicyEvaluationRecord[] | { value?: PolicyEvaluationRecord[] }>(this.p('policy/evaluations'), {
      apiVersion: POLICY_EVALUATIONS_API_VERSION,
      query: { artifactId: pullRequestPolicyArtifactId(projectId, prId) },
    });
    // Documented as a bare array; list APIs usually wrap in { value }. Accept both.
    return Array.isArray(res) ? res : res?.value ?? [];
  }

  /** Marks as draft or publishes, abandons or reactivates. */
  updatePullRequest(repoId: string, prId: number, update: PullRequestUpdate): Promise<GitPullRequest> {
    return this.http.request<GitPullRequest>(this.pr(repoId, prId), { method: 'PATCH', body: update });
  }

  /** Commits of a pull request, newest first. */
  getPullRequestCommits(repoId: string, prId: number, maxItems = 500): Promise<GitCommit[]> {
    return this.http.getAllByContinuationToken<GitCommit>(this.pr(repoId, prId, '/commits'), { query: { $top: 100 }, maxItems });
  }

  getCommit(repoId: string, commitId: string): Promise<GitCommit> {
    return this.http.request<GitCommit>(this.p(`git/repositories/${repoId}/commits/${encodeURIComponent(commitId)}`));
  }

  /** Every change in a commit. This API pages with top/skip, without the usual $. */
  async getCommitChanges(repoId: string, commitId: string): Promise<GitCommitChange[]> {
    const changes: GitCommitChange[] = [];
    for (let page = 0; page < 50; page++) {
      const res = await this.http.request<{ changes?: GitCommitChange[] }>(
        this.p(`git/repositories/${repoId}/commits/${encodeURIComponent(commitId)}/changes`),
        { query: { top: 1000, skip: changes.length } },
      );
      const items = res.changes ?? [];
      changes.push(...items);
      // The server may cap `top`; 100 is its default, so a shorter page is the last one.
      if (items.length < 100) {
        break;
      }
    }
    return changes;
  }

  async getPullRequestWorkItemRefs(repoId: string, prId: number): Promise<ResourceRef[]> {
    const res = await this.http.request<{ value: ResourceRef[] }>(this.pr(repoId, prId, '/workitems'));
    return res.value ?? [];
  }

  // ------------------------------------------------------------ teams/sprints

  /** Teams of this project; with mine, only teams the signed-in user belongs to. */
  async listTeams(mine: boolean): Promise<WebApiTeam[]> {
    const res = await this.http.request<{ value: WebApiTeam[] }>(`_apis/projects/${encodeURIComponent(this.project)}/teams`, {
      query: { $mine: mine, $top: 500 },
    });
    return res.value ?? [];
  }

  async getTeamMembers(teamId: string): Promise<TeamMember[]> {
    const res = await this.http.request<{ value: TeamMember[] }>(
      `_apis/projects/${encodeURIComponent(this.project)}/teams/${encodeURIComponent(teamId)}/members`,
      { query: { $top: 500 } },
    );
    return res.value ?? [];
  }

  /** The team's current sprint, if the team has one covering today. */
  async getCurrentIteration(team: string): Promise<TeamSettingsIteration | undefined> {
    const res = await this.http.request<{ value?: TeamSettingsIteration[]; values?: TeamSettingsIteration[] }>(
      this.teamPath(team, 'work/teamsettings/iterations'),
      { query: { $timeframe: 'current' } },
    );
    // The docs' sample names the array "values"; other list APIs use "value".
    return (res.value ?? res.values ?? [])[0];
  }

  /** Work items in a sprint, with parent/child links between them. */
  async getIterationWorkItems(team: string, iterationId: string): Promise<NonNullable<IterationWorkItems['workItemRelations']>> {
    const res = await this.http.request<IterationWorkItems>(
      this.teamPath(team, `work/teamsettings/iterations/${encodeURIComponent(iterationId)}/workitems`),
    );
    return res.workItemRelations ?? [];
  }

  private teamPath(team: string, path: string): string {
    return `${encodeURIComponent(this.project)}/${encodeURIComponent(team)}/_apis/${path}`;
  }

  // --------------------------------------------------------------- pipelines

  /** Most recent runs (newest first) of pipelines building this repository, optionally for one branch. */
  async listBuilds(options: { repositoryId: string; branchName?: string; top?: number; definitionId?: number }): Promise<Build[]> {
    const res = await this.http.request<{ value: Build[] }>(this.p('build/builds'), {
      query: {
        repositoryId: options.repositoryId,
        repositoryType: 'TfsGit',
        branchName: options.branchName,
        definitions: options.definitionId,
        queryOrder: 'queueTimeDescending',
        $top: options.top ?? 20,
      },
    });
    return res.value ?? [];
  }

  getBuild(buildId: number): Promise<Build> {
    return this.http.request<Build>(this.p(`build/builds/${buildId}`));
  }

  async getTimeline(buildId: number): Promise<TimelineRecord[]> {
    const res = await this.http.request<Timeline | undefined>(this.p(`build/builds/${buildId}/timeline`));
    return res?.records ?? [];
  }

  getBuildLog(buildId: number, logId: number): Promise<string> {
    return this.http.request<string>(this.p(`build/builds/${buildId}/logs/${logId}`), { responseType: 'text' });
  }

  /** Re-runs the failed jobs/stages of a completed run (multi-stage YAML pipelines). */
  retryBuild(buildId: number): Promise<Build> {
    return this.http.request<Build>(this.p(`build/builds/${buildId}`), {
      method: 'PATCH',
      query: { retry: true },
      body: {},
    });
  }

  cancelBuild(buildId: number): Promise<Build> {
    return this.http.request<Build>(this.p(`build/builds/${buildId}`), {
      method: 'PATCH',
      body: { status: 'cancelling' },
    });
  }

  queueBuild(definitionId: number, sourceBranch: string): Promise<Build> {
    return this.http.request<Build>(this.p('build/builds'), {
      method: 'POST',
      body: { definition: { id: definitionId }, sourceBranch },
    });
  }

  /** A pipeline definition with its process (YAML file), repository and variables. */
  getBuildDefinition(definitionId: number): Promise<BuildDefinition> {
    return this.http.request<BuildDefinition>(this.p(`build/definitions/${definitionId}`));
  }

  /** A text file at the tip of a branch, or undefined if it does not exist there. */
  async getFileAtBranch(repoId: string, path: string, branch: string): Promise<string | undefined> {
    try {
      const item = await this.http.request<GitItem>(this.p(`git/repositories/${repoId}/items`), {
        query: {
          path,
          'versionDescriptor.version': branch.replace(/^refs\/heads\//, ''),
          'versionDescriptor.versionType': 'branch',
          includeContent: true,
          $format: 'json',
        },
      });
      return item.content ?? '';
    } catch (e) {
      if (isAdoError(e) && e.kind === 'notFound') {
        return undefined;
      }
      throw e;
    }
  }

  /**
   * Starts a run of a YAML pipeline with parameters, stages to skip and variables.
   * https://learn.microsoft.com/rest/api/azure/devops/pipelines/runs/run-pipeline (vso.build_execute)
   */
  runPipeline(pipelineId: number, params: RunPipelineParameters): Promise<PipelineRun> {
    return this.http.request<PipelineRun>(this.p(`pipelines/${pipelineId}/runs`), {
      method: 'POST',
      body: { ...params, previewRun: false },
    });
  }

  /** Expands a YAML pipeline without running it, to list its stages. Creates nothing, so it may be retried. */
  previewPipeline(pipelineId: number, params: RunPipelineParameters): Promise<PipelineRun> {
    return this.http.request<PipelineRun>(this.p(`pipelines/${pipelineId}/runs`), {
      method: 'POST',
      body: { ...params, previewRun: true },
      idempotent: true,
    });
  }

  /**
   * Re-runs one stage of a run: its failed jobs, or all of its jobs.
   * https://learn.microsoft.com/rest/api/azure/devops/build/stages/update (vso.build_execute)
   */
  async retryStage(buildId: number, stageRefName: string, forceRetryAllJobs: boolean): Promise<void> {
    await this.http.request<unknown>(this.p(`build/builds/${buildId}/stages/${encodeURIComponent(stageRefName)}`), {
      method: 'PATCH',
      body: { state: 'retry', forceRetryAllJobs },
    });
  }

  async listArtifacts(buildId: number): Promise<BuildArtifact[]> {
    const res = await this.http.request<{ value: BuildArtifact[] } | undefined>(this.p(`build/builds/${buildId}/artifacts`));
    return res?.value ?? [];
  }

  /** Starts downloading a file from Azure DevOps; the token is sent only to Azure DevOps hosts. */
  downloadFile(url: string, signal?: AbortSignal): Promise<Response> {
    return this.http.fetchFile(url, (u) => isAzureDevOpsHost(u, this.orgUrl), signal);
  }

  /** YAML pipeline approvals by id, with their approvers. */
  async getPipelineApprovals(ids: string[]): Promise<PipelineApproval[]> {
    if (ids.length === 0) {
      return [];
    }
    const res = await this.http.request<{ value: PipelineApproval[] } | PipelineApproval[] | undefined>(this.p('pipelines/approvals'), {
      query: { approvalIds: ids, $expand: 'steps' },
    });
    return listOf(res);
  }

  /** Pending YAML pipeline approvals that a user can act on. */
  async listMyPipelineApprovals(userId: string): Promise<PipelineApproval[]> {
    const res = await this.http.request<{ value: PipelineApproval[] } | PipelineApproval[] | undefined>(this.p('pipelines/approvals'), {
      query: { state: 'pending', userIds: [userId], $expand: 'steps', top: 100 },
    });
    return listOf(res);
  }

  /**
   * Approves, rejects or reassigns YAML pipeline approvals.
   * https://learn.microsoft.com/rest/api/azure/devops/approvalsandchecks/approvals/update (vso.build_execute)
   */
  async updatePipelineApprovals(updates: PipelineApprovalUpdate[]): Promise<PipelineApproval[]> {
    const res = await this.http.request<{ value: PipelineApproval[] } | PipelineApproval[] | undefined>(this.p('pipelines/approvals'), {
      method: 'PATCH',
      body: updates,
    });
    return listOf(res);
  }

  /**
   * Recent successful (or partially successful) runs of a build pipeline, newest first.
   * `project` defaults to this project; release artifacts can come from another one.
   */
  async listSuccessfulBuilds(definitionId: number, top = 20, project?: string): Promise<Build[]> {
    const res = await this.http.request<{ value: Build[] }>(`${encodeURIComponent(project ?? this.project)}/_apis/build/builds`, {
      query: {
        definitions: definitionId,
        statusFilter: 'completed',
        resultFilter: 'succeeded,partiallySucceeded',
        queryOrder: 'finishTimeDescending',
        $top: top,
      },
    });
    return res.value ?? [];
  }

  /** Pipeline definitions whose source is this repository. */
  listDefinitions(repositoryId: string): Promise<BuildDefinitionReference[]> {
    return this.http.getAllByContinuationToken<BuildDefinitionReference>(this.p('build/definitions'), {
      query: { repositoryId, repositoryType: 'TfsGit', queryOrder: 'definitionNameAscending' },
      maxItems: 500,
    });
  }

  // -------------------------------------------------------------- work items

  /** Fetches work items by id in batches of 200 (the API maximum), preserving order. */
  async getWorkItems(ids: number[], fields: string[] = DEFAULT_WORK_ITEM_FIELDS): Promise<WorkItem[]> {
    const unique = [...new Set(ids)];
    const result: WorkItem[] = [];
    for (let i = 0; i < unique.length; i += 200) {
      const batch = unique.slice(i, i + 200);
      const res = await this.http.request<{ value: WorkItem[] }>(this.p('wit/workitemsbatch'), {
        method: 'POST',
        body: { ids: batch, fields, errorPolicy: 'omit' },
        idempotent: true, // a read that uses POST for its body
      });
      result.push(...(res.value ?? []).filter((w) => w));
    }
    const byId = new Map(result.map((w) => [w.id, w]));
    return unique.map((id) => byId.get(id)).filter((w): w is WorkItem => !!w);
  }

  /** A single work item with all fields and its relations (links). */
  getWorkItem(id: number): Promise<WorkItem> {
    return this.http.request<WorkItem>(this.p(`wit/workitems/${id}`), { query: { $expand: 'relations' } });
  }

  /** Runs WIQL in the project context (so @project and @Me resolve). */
  queryByWiql(query: string, top = 200): Promise<WiqlResult> {
    return this.http.request<WiqlResult>(this.p('wit/wiql'), {
      method: 'POST',
      query: { $top: top },
      body: { query },
      idempotent: true, // a read that uses POST for its body
    });
  }

  /** Runs a saved query by id. */
  runSavedQuery(queryId: string, top = 200): Promise<WiqlResult> {
    return this.http.request<WiqlResult>(this.p(`wit/wiql/${encodeURIComponent(queryId)}`), { query: { $top: top } });
  }

  /** Root query folders ("My Queries", "Shared Queries") with their direct children. */
  async listQueryRoots(): Promise<QueryHierarchyItem[]> {
    const res = await this.http.request<{ value: QueryHierarchyItem[] }>(this.p('wit/queries'), {
      query: { $depth: 1, $expand: 'minimal' },
    });
    return res.value ?? [];
  }

  /** A query folder with its direct children. */
  getQueryFolder(id: string): Promise<QueryHierarchyItem> {
    return this.http.request<QueryHierarchyItem>(this.p(`wit/queries/${encodeURIComponent(id)}`), {
      query: { $depth: 1, $expand: 'minimal' },
    });
  }

  async getWorkItemTypeStates(type: string): Promise<WorkItemStateColor[]> {
    const res = await this.http.request<{ value: WorkItemStateColor[] }>(
      this.p(`wit/workitemtypes/${encodeURIComponent(type)}/states`),
    );
    return res.value ?? [];
  }

  /**
   * Creates a work item (Work Items - Create, vso.work_write). Not retried:
   * a retry after a lost response could create the item twice.
   */
  createWorkItem(type: string, operations: JsonPatchOperation[]): Promise<WorkItem> {
    return this.http.request<WorkItem>(this.p(`wit/workitems/${encodeURIComponent(type)}`), {
      method: 'POST',
      body: operations,
      contentType: 'application/json-patch+json',
    });
  }

  /** Work item types of the project's process (vso.work). */
  async listWorkItemTypes(): Promise<WorkItemType[]> {
    const res = await this.http.request<{ value: WorkItemType[] } | WorkItemType[]>(this.p('wit/workitemtypes'));
    return (Array.isArray(res) ? res : res.value) ?? [];
  }

  /** Categories group types into backlog levels (Epic, Feature, Requirement, Task, Bug, Hidden) (vso.work). */
  async listWorkItemTypeCategories(): Promise<WorkItemTypeCategory[]> {
    const res = await this.http.request<{ value: WorkItemTypeCategory[] } | WorkItemTypeCategory[]>(this.p('wit/workitemtypecategories'));
    return (Array.isArray(res) ? res : res.value) ?? [];
  }

  /** The project's area or iteration tree (vso.work). */
  getClassificationTree(group: 'areas' | 'iterations', depth = 10): Promise<ClassificationNode> {
    return this.http.request<ClassificationNode>(this.p(`wit/classificationnodes/${group}`), { query: { $depth: depth } });
  }

  /** Tags used in the project (vso.work). */
  async listTags(): Promise<WorkItemTagDefinition[]> {
    const res = await this.http.request<{ value: WorkItemTagDefinition[] } | WorkItemTagDefinition[]>(this.p('wit/tags'));
    return (Array.isArray(res) ? res : res.value) ?? [];
  }

  updateWorkItem(id: number, operations: JsonPatchOperation[]): Promise<WorkItem> {
    return this.http.request<WorkItem>(this.p(`wit/workitems/${id}`), {
      method: 'PATCH',
      body: operations,
      contentType: 'application/json-patch+json',
    });
  }

  /** Adds an ArtifactLink relation (commit, branch or pull request) to a work item. */
  addArtifactLink(id: number, url: string, name: string): Promise<WorkItem> {
    return this.updateWorkItem(id, [
      { op: 'add', path: '/relations/-', value: { rel: 'ArtifactLink', url, attributes: { name } } },
    ]);
  }

  async getWorkItemComments(id: number, top = 100): Promise<WorkItemComment[]> {
    const res = await this.http.request<{ comments: WorkItemComment[] }>(this.p(`wit/workItems/${id}/comments`), {
      apiVersion: WORK_ITEM_COMMENTS_API_VERSION,
      query: { $top: top, order: 'desc' },
    });
    return (res.comments ?? []).filter((c) => !c.isDeleted);
  }

  /** Adds a comment. `html` is stored as the comment body; callers must escape user text. */
  addWorkItemComment(id: number, html: string): Promise<WorkItemComment> {
    return this.http.request<WorkItemComment>(this.p(`wit/workItems/${id}/comments`), {
      method: 'POST',
      apiVersion: WORK_ITEM_COMMENTS_API_VERSION,
      body: { text: html },
    });
  }

  // ---------------------------------------------------------------- releases
  // Classic release pipelines. https://learn.microsoft.com/rest/api/azure/devops/release

  /** Every release pipeline in the project, by name. */
  listReleaseDefinitions(maxItems = 1000): Promise<ReleaseDefinition[]> {
    return this.release.getAllByContinuationToken<ReleaseDefinition>(this.p('release/definitions'), {
      query: { queryOrder: 'nameAscending' },
      maxItems,
    });
  }

  /** A release pipeline with its stages (and their triggers) and artifacts. */
  getReleaseDefinition(definitionId: number): Promise<ReleaseDefinition> {
    return this.release.request<ReleaseDefinition>(this.p(`release/definitions/${definitionId}`));
  }

  /** The most recent releases of a release pipeline, newest first, with their stages. */
  async listReleases(definitionId: number, top = 10): Promise<Release[]> {
    const res = await this.release.request<{ value: Release[] }>(this.p('release/releases'), {
      query: { definitionId, $top: top, $expand: 'environments', queryOrder: 'descending' },
    });
    return res.value ?? [];
  }

  /** A single release with its stages, approvals and deployment attempts. */
  getRelease(releaseId: number): Promise<Release> {
    return this.release.request<Release>(this.p(`release/releases/${releaseId}`));
  }

  createRelease(metadata: ReleaseStartMetadata): Promise<Release> {
    return this.release.request<Release>(this.p('release/releases'), { method: 'POST', body: metadata });
  }

  /** Starts (or redeploys) a stage of a release. */
  deployReleaseEnvironment(releaseId: number, environmentId: number, comment?: string): Promise<ReleaseEnvironment> {
    return this.updateReleaseEnvironment(releaseId, environmentId, 'inProgress', comment);
  }

  /** Cancels a stage that is deploying or waiting to deploy. */
  cancelReleaseEnvironment(releaseId: number, environmentId: number, comment?: string): Promise<ReleaseEnvironment> {
    return this.updateReleaseEnvironment(releaseId, environmentId, 'canceled', comment);
  }

  private updateReleaseEnvironment(
    releaseId: number,
    environmentId: number,
    status: 'inProgress' | 'canceled',
    comment?: string,
  ): Promise<ReleaseEnvironment> {
    return this.release.request<ReleaseEnvironment>(this.p(`release/releases/${releaseId}/environments/${environmentId}`), {
      method: 'PATCH',
      body: { status, comment: comment ?? null, scheduledDeploymentTime: null, variables: {} },
    });
  }

  /** Pending approvals assigned to a user, including those assigned to groups the user is in. */
  async listPendingApprovals(assignedTo: string, top = 100): Promise<ReleaseApproval[]> {
    const res = await this.release.request<{ value: ReleaseApproval[] }>(this.p('release/approvals'), {
      query: {
        assignedToFilter: assignedTo,
        statusFilter: 'pending',
        includeMyGroupApprovals: true,
        queryOrder: 'descending',
        top, // this API takes `top`, not `$top`
      },
    });
    return res.value ?? [];
  }

  /**
   * Abandons a release: its stages stop and it can no longer be deployed.
   * https://learn.microsoft.com/rest/api/azure/devops/release/releases/update-release-resource (vso.release_execute)
   */
  abandonRelease(releaseId: number, comment?: string): Promise<Release> {
    return this.release.request<Release>(this.p(`release/releases/${releaseId}`), {
      method: 'PATCH',
      body: { status: 'abandoned', manualEnvironments: null, comment: comment ?? '' },
    });
  }

  /**
   * The log of one task of a release deployment, from the task's logUrl when it
   * is on this organization's release host, or else from the Get Task Log URL.
   */
  getReleaseTaskLog(ids: { releaseId: number; environmentId: number; phaseId: number; taskId: number }, logUrl?: string): Promise<string> {
    let url = this.p(
      `release/releases/${ids.releaseId}/environments/${ids.environmentId}/deployPhases/${ids.phaseId}/tasks/${ids.taskId}/logs`,
    );
    if (logUrl) {
      try {
        const given = new URL(logUrl);
        if (given.protocol === 'https:' && given.host === new URL(this.release.baseUrl).host) {
          url = given.toString();
        }
      } catch {
        // not a URL; use the documented path
      }
    }
    return this.release.request<string>(url, { responseType: 'text' });
  }

  /** Approves or rejects a pre- or post-deployment approval. */
  updateApproval(
    approvalId: number,
    status: Extract<ApprovalStatus, 'approved' | 'rejected'>,
    comments?: string,
  ): Promise<ReleaseApproval> {
    return this.release.request<ReleaseApproval>(this.p(`release/approvals/${approvalId}`), {
      method: 'PATCH',
      body: { status, comments: comments ?? '' },
    });
  }

  // -------------------------------------------------------------------- wiki

  /** The project wiki, if the project has one, and the code wikis published from its repositories. */
  async listWikis(): Promise<WikiV2[]> {
    return listOf(await this.http.request<{ value: WikiV2[] } | WikiV2[]>(this.p('wiki/wikis')));
  }

  /** Every page of a wiki, without content, as a tree under the root page. */
  getWikiPageTree(wiki: WikiLocation): Promise<WikiPage> {
    return this.http.request<WikiPage>(this.wikiPages(wiki), {
      query: { path: '/', recursionLevel: 'full', includeContent: false, ...wikiVersionQuery(wiki) },
    });
  }

  /** One page with its markdown, and the ETag that a later update must send. */
  async getWikiPage(wiki: WikiLocation, path: string): Promise<{ page: WikiPage; eTag?: string }> {
    const res = await this.http.requestRaw<WikiPage>(this.wikiPages(wiki), {
      query: { path, includeContent: true, ...wikiVersionQuery(wiki) },
    });
    return { page: res.data, eTag: res.headers.get('etag') ?? undefined };
  }

  /**
   * Creates a page, or updates one when eTag (from when it was read) is given.
   * Fails with a 'conflict' error when the page changed since it was read, or
   * when a page to create already exists, so nothing is overwritten. In a code
   * wiki the change is a commit to the wiki's branch, with comment as its message.
   */
  async putWikiPage(
    wiki: WikiLocation,
    path: string,
    content: string,
    options: { eTag?: string; comment?: string } = {},
  ): Promise<{ page: WikiPage; eTag?: string }> {
    const res = await this.http.requestRaw<WikiPage>(this.wikiPages(wiki), {
      method: 'PUT',
      query: { path, comment: options.comment, ...wikiVersionQuery(wiki) },
      body: { content },
      headers: options.eTag ? { 'If-Match': options.eTag } : undefined,
      // A repeat after a lost response would fail as a conflict or "already exists", not succeed.
      idempotent: false,
    });
    return { page: res.data, eTag: res.headers.get('etag') ?? undefined };
  }

  private wikiPages(wiki: WikiLocation): string {
    return this.p(`wiki/wikis/${encodeURIComponent(wiki.id)}/pages`);
  }
}

/** Where a wiki's pages are: the wiki, and for a code wiki the branch it is published from. */
export interface WikiLocation {
  id: string;
  /** Branch of a code wiki, such as main. Undefined for a project wiki. */
  branch?: string;
}

function wikiVersionQuery(wiki: WikiLocation): Record<string, string> {
  return wiki.branch ? { 'versionDescriptor.version': wiki.branch, 'versionDescriptor.versionType': 'branch' } : {};
}

function listOf<T>(res: { value: T[] } | T[] | undefined): T[] {
  if (!res) {
    return [];
  }
  return Array.isArray(res) ? res : (res.value ?? []);
}

/**
 * Hosts that may receive the Azure DevOps token: the organization's own host,
 * dev.azure.com and its service subdomains, and *.visualstudio.com (where
 * pipeline artifacts are served). Anything else, such as blob storage behind
 * a redirect, is fetched without credentials.
 */
export function isAzureDevOpsHost(url: URL, orgUrl: string): boolean {
  if (url.protocol !== 'https:') {
    return false;
  }
  const host = url.hostname.toLowerCase();
  let orgHost = '';
  try {
    orgHost = new URL(orgUrl).hostname.toLowerCase();
  } catch {
    // ignore
  }
  return host === orgHost || host === 'dev.azure.com' || host.endsWith('.dev.azure.com') || host.endsWith('.visualstudio.com');
}

/** Policy evaluations are only available as a preview version. */
export const POLICY_EVALUATIONS_API_VERSION = '7.1-preview.1';

/** artifactId that Policy Evaluations - List expects for a pull request. */
export function pullRequestPolicyArtifactId(projectId: string, prId: number): string {
  return `vstfs:///CodeReview/CodeReviewId/${projectId}/${prId}`;
}

/** The work item comments API is only available as a preview version. */
export const WORK_ITEM_COMMENTS_API_VERSION = '7.1-preview.4';

/**
 * The Release Management host for an organization URL:
 * https://dev.azure.com/{org} -> https://vsrm.dev.azure.com/{org} and
 * https://{org}.visualstudio.com -> https://{org}.vsrm.visualstudio.com.
 */
export function releaseManagementUrl(orgUrl: string): string {
  const url = new URL(orgUrl);
  const host = url.hostname.toLowerCase();
  if (host === 'dev.azure.com') {
    url.hostname = 'vsrm.dev.azure.com';
  } else if (host.endsWith('.visualstudio.com') && !host.endsWith('.vsrm.visualstudio.com')) {
    url.hostname = host.replace(/\.visualstudio\.com$/, '.vsrm.visualstudio.com');
  }
  return url.toString().replace(/\/+$/, '');
}
