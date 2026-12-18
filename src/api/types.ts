/** Subset of Azure DevOps REST response shapes used by the extension (api-version 7.1). */

export interface IdentityRef {
  id: string;
  displayName: string;
  uniqueName?: string;
  imageUrl?: string;
  isContainer?: boolean;
}

export interface ConnectionData {
  authenticatedUser: {
    id: string;
    providerDisplayName: string;
    properties?: Record<string, { $value?: string } | undefined>;
  };
  instanceId?: string;
}

export interface CurrentUser {
  id: string;
  displayName: string;
  uniqueName?: string;
}

// ----------------------------------------------------------- pull requests

/** 10 approved, 5 approved with suggestions, 0 no vote, -5 waiting for author, -10 rejected. */
export type Vote = 10 | 5 | 0 | -5 | -10;

export interface IdentityRefWithVote extends IdentityRef {
  vote: Vote;
  isRequired?: boolean;
  hasDeclined?: boolean;
  isFlagged?: boolean;
}

export type PullRequestStatus = 'active' | 'abandoned' | 'completed' | 'notSet' | 'all';
export type MergeStrategy = 'noFastForward' | 'squash' | 'rebase' | 'rebaseMerge';

export interface GitCommitRef {
  commitId: string;
}

/** A commit as listed for a pull request, or read on its own (which adds parents). */
export interface GitCommit {
  commitId: string;
  author?: { name?: string; email?: string; date?: string };
  committer?: { name?: string; email?: string; date?: string };
  comment?: string;
  /** The message was cut short in a list. */
  commentTruncated?: boolean;
  parents?: string[];
}

/** A change in a commit, compared with its first parent. */
export interface GitCommitChange {
  changeType: string;
  item: { path: string; isFolder?: boolean; gitObjectType?: string };
  /** The old path of a renamed file. */
  sourceServerItem?: string;
  originalPath?: string;
}

/** Fields of a pull request that can be changed on their own. */
export interface PullRequestUpdate {
  isDraft?: boolean;
  status?: 'active' | 'abandoned';
}

export interface CompletionOptions {
  mergeStrategy?: MergeStrategy;
  deleteSourceBranch?: boolean;
  transitionWorkItems?: boolean;
  mergeCommitMessage?: string;
  bypassPolicy?: boolean;
}

export interface GitPullRequest {
  pullRequestId: number;
  title: string;
  description?: string;
  status: PullRequestStatus;
  isDraft?: boolean;
  createdBy: IdentityRef;
  creationDate: string;
  sourceRefName: string;
  targetRefName: string;
  mergeStatus?: 'notSet' | 'queued' | 'conflicts' | 'succeeded' | 'rejectedByPolicy' | 'failure';
  reviewers: IdentityRefWithVote[];
  lastMergeSourceCommit?: GitCommitRef;
  lastMergeTargetCommit?: GitCommitRef;
  autoCompleteSetBy?: IdentityRef;
  completionOptions?: CompletionOptions;
  repository: { id: string; name: string; project: { id: string; name: string } };
  forkSource?: { name: string; repository?: { id: string; name: string } };
  url?: string;
}

export interface GitPullRequestIteration {
  id: number;
  description?: string;
  createdDate?: string;
  sourceRefCommit: GitCommitRef;
  targetRefCommit: GitCommitRef;
  commonRefCommit?: GitCommitRef;
}

export interface GitPullRequestChange {
  changeTrackingId: number;
  changeId?: number;
  /** e.g. "edit", "add", "delete", "rename", "edit, rename" */
  changeType: string;
  item: { path: string; objectId?: string; originalObjectId?: string; isFolder?: boolean; gitObjectType?: string };
  originalPath?: string;
}

export interface GitPullRequestIterationChanges {
  changeEntries: GitPullRequestChange[];
  nextSkip?: number;
  nextTop?: number;
}

export interface CommentPosition {
  line: number;
  offset: number;
}

export interface CommentThreadContext {
  filePath: string;
  leftFileStart?: CommentPosition;
  leftFileEnd?: CommentPosition;
  rightFileStart?: CommentPosition;
  rightFileEnd?: CommentPosition;
}

export type ThreadStatus = 'unknown' | 'active' | 'fixed' | 'wontFix' | 'closed' | 'byDesign' | 'pending';

export interface PullRequestComment {
  id: number;
  parentCommentId: number;
  author: IdentityRef;
  content?: string;
  publishedDate: string;
  lastUpdatedDate?: string;
  commentType: 'unknown' | 'text' | 'codeChange' | 'system';
  isDeleted?: boolean;
}

export interface PullRequestThread {
  id: number;
  status?: ThreadStatus;
  threadContext?: CommentThreadContext | null;
  pullRequestThreadContext?: {
    changeTrackingId?: number;
    iterationContext?: { firstComparingIteration: number; secondComparingIteration: number };
  } | null;
  comments: PullRequestComment[];
  isDeleted?: boolean;
  publishedDate?: string;
  properties?: Record<string, unknown>;
}

export interface GitItem {
  path: string;
  content?: string;
  contentMetadata?: { isBinary?: boolean; encoding?: number };
}

export interface ResourceRef {
  id: string;
  url?: string;
}

// --------------------------------------------------------------- pipelines

export type BuildStatus = 'none' | 'inProgress' | 'completed' | 'cancelling' | 'postponed' | 'notStarted' | 'all';
export type BuildResult = 'none' | 'succeeded' | 'partiallySucceeded' | 'failed' | 'canceled';

export interface Build {
  id: number;
  buildNumber: string;
  status: BuildStatus;
  result?: BuildResult;
  queueTime?: string;
  startTime?: string;
  finishTime?: string;
  sourceBranch: string;
  sourceVersion?: string;
  reason?: string;
  definition: { id: number; name: string; path?: string };
  requestedFor?: IdentityRef;
  repository?: { id: string; type: string };
  _links?: { web?: { href: string } };
}

export interface BuildDefinitionReference {
  id: number;
  name: string;
  path?: string;
  queueStatus?: 'enabled' | 'paused' | 'disabled';
  repository?: { id: string; type: string };
  _links?: { web?: { href: string } };
}

export type TimelineRecordState = 'pending' | 'inProgress' | 'completed';
export type TaskResult = 'succeeded' | 'succeededWithIssues' | 'failed' | 'canceled' | 'skipped' | 'abandoned';

export interface TimelineIssue {
  type: 'error' | 'warning';
  category?: string;
  message: string;
  data?: Record<string, string | undefined> & {
    sourcepath?: string;
    linenumber?: string;
    columnnumber?: string;
    logFileLineNumber?: string;
  };
}

export interface TimelineRecord {
  id: string;
  parentId?: string | null;
  type: string; // Stage | Phase | Job | Task | Checkpoint | ...
  name: string;
  identifier?: string | null;
  order?: number;
  state?: TimelineRecordState;
  result?: TaskResult | null;
  startTime?: string | null;
  finishTime?: string | null;
  log?: { id: number; url?: string } | null;
  issues?: TimelineIssue[] | null;
  errorCount?: number;
  warningCount?: number;
  attempt?: number;
}

export interface Timeline {
  id: string;
  records: TimelineRecord[];
}

/** A build (pipeline) definition. process.type is 2 for YAML pipelines, 1 for classic designer builds. */
export interface BuildDefinition {
  id: number;
  name: string;
  path?: string;
  process?: { type: number; yamlFilename?: string };
  repository?: { id: string; type: string; name?: string; defaultBranch?: string };
  /** Variables defined on the pipeline; those with allowOverride can be set when queuing a run. */
  variables?: Record<string, { value?: string; isSecret?: boolean; allowOverride?: boolean } | undefined>;
  _links?: { web?: { href: string } };
}

/** Pipelines - Runs: Run Pipeline body. https://learn.microsoft.com/rest/api/azure/devops/pipelines/runs/run-pipeline */
export interface RunPipelineParameters {
  previewRun?: boolean;
  resources?: { repositories?: Record<string, { refName?: string; version?: string }> };
  stagesToSkip?: string[];
  templateParameters?: Record<string, unknown>;
  variables?: Record<string, { value: string; isSecret?: boolean }>;
}

export interface PipelineRun {
  id: number;
  name: string;
  state?: 'unknown' | 'inProgress' | 'canceling' | 'completed';
  result?: 'unknown' | 'succeeded' | 'failed' | 'canceled';
  /** The YAML after templates are expanded; returned for preview runs. */
  finalYaml?: string;
}

export interface BuildArtifact {
  id: number;
  name: string;
  /** Id of the job that produced the artifact. */
  source?: string;
  resource?: {
    type?: string;
    data?: string;
    downloadUrl?: string;
    url?: string;
    properties?: Record<string, string | undefined>;
  };
}

/** YAML pipeline approvals (Approvals and Checks). */
export type PipelineApprovalStatus =
  | 'undefined'
  | 'uninitiated'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'skipped'
  | 'canceled'
  | 'timedOut'
  | 'failed'
  | 'completed'
  | 'all';

export interface PipelineApprovalStep {
  assignedApprover?: IdentityRef;
  actualApprover?: IdentityRef;
  status?: PipelineApprovalStatus;
  comment?: string;
  initiatedOn?: string;
  lastModifiedOn?: string;
  order?: number;
}

export interface PipelineApproval {
  id: string;
  status: PipelineApprovalStatus;
  createdOn?: string;
  lastModifiedOn?: string;
  instructions?: string;
  minRequiredApprovers?: number;
  executionOrder?: 'anyOrder' | 'inSequence';
  blockedApprovers?: IdentityRef[];
  steps?: PipelineApprovalStep[];
  /** Not in the reference docs, but returned by the service: the pipeline and run waiting for the approval. */
  pipeline?: { id?: string | number; name?: string; owner?: { id?: number; name?: string; _links?: { web?: { href: string } } } };
}

export interface PipelineApprovalUpdate {
  approvalId: string;
  status?: 'approved' | 'rejected';
  comment?: string;
  /** With reassignTo: the approver (you, or your group) handing the approval on. */
  assignedApprover?: { id: string };
  reassignTo?: { id: string };
}

// -------------------------------------------------------------- work items

export interface WorkItem {
  id: number;
  rev?: number;
  fields: Record<string, unknown>;
  relations?: WorkItemRelation[];
  url?: string;
  _links?: { html?: { href: string } };
}

export interface WorkItemRelation {
  rel: string;
  url: string;
  attributes?: Record<string, unknown>;
}

export interface WiqlResult {
  queryType?: 'flat' | 'tree' | 'oneHop';
  workItems?: Array<{ id: number }>;
  workItemRelations?: Array<{ rel?: string | null; source?: { id: number } | null; target?: { id: number } | null }>;
}

export interface QueryHierarchyItem {
  id: string;
  name: string;
  path?: string;
  isFolder?: boolean;
  hasChildren?: boolean;
  isPublic?: boolean;
  children?: QueryHierarchyItem[];
  queryType?: 'flat' | 'tree' | 'oneHop';
}

export interface WorkItemStateColor {
  name: string;
  color?: string;
  category?: string;
}

export interface WorkItemComment {
  id: number;
  text: string;
  createdBy: IdentityRef;
  createdDate: string;
  modifiedDate?: string;
  isDeleted?: boolean;
}

export interface WorkItemType {
  name: string;
  referenceName?: string;
  description?: string;
  color?: string;
  isDisabled?: boolean;
}

export interface WorkItemTypeCategory {
  name: string;
  referenceName: string;
  defaultWorkItemType?: { name: string };
  workItemTypes?: Array<{ name: string }>;
}

/** An area or iteration node (Classification Nodes API). */
export interface ClassificationNode {
  id?: number;
  name: string;
  structureType?: 'area' | 'iteration';
  hasChildren?: boolean;
  path?: string;
  attributes?: { startDate?: string | null; finishDate?: string | null };
  children?: ClassificationNode[];
}

export interface WorkItemTagDefinition {
  id?: string;
  name: string;
}

export type JsonPatchOperation =
  | { op: 'add' | 'replace' | 'test'; path: string; value: unknown }
  | { op: 'remove'; path: string };

export interface GitRepository {
  id: string;
  name: string;
  defaultBranch?: string;
  webUrl?: string;
  remoteUrl?: string;
  isDisabled?: boolean;
  project: { id: string; name: string };
}

// ------------------------------------------------------------------ releases
// Classic release pipelines, served by vsrm.dev.azure.com.
// https://learn.microsoft.com/rest/api/azure/devops/release

export type ReleaseStatus = 'undefined' | 'draft' | 'active' | 'abandoned';

export type EnvironmentStatus =
  | 'undefined'
  | 'notStarted'
  | 'inProgress'
  | 'succeeded'
  | 'canceled'
  | 'rejected'
  | 'queued'
  | 'scheduled'
  | 'partiallySucceeded';

export type ApprovalStatus = 'undefined' | 'pending' | 'approved' | 'rejected' | 'reassigned' | 'canceled' | 'skipped';

export interface WebLinks {
  web?: { href: string };
}

export interface ReleaseApproval {
  id: number;
  status: ApprovalStatus;
  approvalType?: 'undefined' | 'preDeploy' | 'postDeploy' | 'all';
  approver?: IdentityRef;
  /** Who acted on it; differs from approver for group approvals. */
  approvedBy?: IdentityRef;
  isAutomated?: boolean;
  comments?: string;
  createdOn?: string;
  modifiedOn?: string;
  /** Deployment attempt the approval belongs to. */
  attempt?: number;
  /** Order for sequential approvers. */
  rank?: number;
  release?: { id: number; name: string; _links?: WebLinks };
  releaseDefinition?: { id: number; name: string };
  releaseEnvironment?: { id: number; name: string };
}

export interface DeploymentAttempt {
  id?: number;
  attempt?: number;
  status?: 'undefined' | 'notDeployed' | 'inProgress' | 'succeeded' | 'partiallySucceeded' | 'failed' | 'all';
  operationStatus?: string;
  queuedOn?: string;
  lastModifiedOn?: string;
  requestedBy?: IdentityRef;
  requestedFor?: IdentityRef;
  reason?: string;
  releaseDeployPhases?: ReleaseDeployPhase[];
  preDeploymentGates?: ReleaseGates;
  postDeploymentGates?: ReleaseGates;
}

export type ReleaseTaskStatus =
  | 'unknown'
  | 'pending'
  | 'inProgress'
  | 'success'
  | 'failure'
  | 'canceled'
  | 'skipped'
  | 'succeeded'
  | 'failed'
  | 'partiallySucceeded';

export interface ReleaseTask {
  id: number;
  name: string;
  status?: ReleaseTaskStatus;
  rank?: number;
  startTime?: string;
  finishTime?: string;
  logUrl?: string;
  lineCount?: number;
  agentName?: string;
  timelineRecordId?: string;
  issues?: Array<{ issueType?: string; message?: string }>;
}

export interface ReleaseDeployPhase {
  id?: number;
  phaseId?: string;
  name?: string;
  phaseType?: string;
  rank?: number;
  status?: string;
  startedOn?: string;
  deploymentJobs?: Array<{ job?: ReleaseTask; tasks?: ReleaseTask[] }>;
}

export type GateStatus = 'none' | 'pending' | 'inProgress' | 'succeeded' | 'failed' | 'canceled';

/** The state of a stage's deployment gates for one deployment attempt. */
export interface ReleaseGates {
  id?: number;
  status?: GateStatus;
  startedOn?: string;
  lastModifiedOn?: string;
  succeedingSince?: string;
  stabilizationCompletedOn?: string;
  ignoredGates?: Array<{ name?: string; lastModifiedOn?: string }>;
}

/** The gate configuration a stage was created with. */
export interface GatesSnapshot {
  gatesOptions?: {
    isEnabled?: boolean;
    timeout?: number;
    samplingInterval?: number;
    stabilizationTime?: number;
    minimumSuccessDuration?: number;
  };
  gates?: Array<{ tasks?: Array<{ name?: string; enabled?: boolean }> }>;
}

export interface ConfigurationVariableValue {
  value?: string;
  isSecret?: boolean;
  allowOverride?: boolean;
}

export interface VariableGroup {
  id: number;
  name: string;
  description?: string;
  type?: string;
  variables?: Record<string, { value?: string; isSecret?: boolean; isReadOnly?: boolean } | undefined>;
}

export interface ReleaseEnvironment {
  id: number;
  name: string;
  status: EnvironmentStatus;
  rank?: number;
  definitionEnvironmentId?: number;
  preDeployApprovals?: ReleaseApproval[];
  postDeployApprovals?: ReleaseApproval[];
  deploySteps?: DeploymentAttempt[];
  scheduledDeploymentTime?: string | null;
  /** When the stage starts: on release creation (event), after other stages (environmentState), or artifact filters. */
  conditions?: ReleaseCondition[];
  variables?: Record<string, ConfigurationVariableValue | undefined>;
  variableGroups?: VariableGroup[];
  preDeploymentGatesSnapshot?: GatesSnapshot;
  postDeploymentGatesSnapshot?: GatesSnapshot;
}

export interface ArtifactSourceReference {
  id?: string;
  name?: string;
}

export interface ReleaseArtifact {
  alias: string;
  type: string;
  isPrimary?: boolean;
  /** Keys depend on the artifact type; Build artifacts have definition, project and version info. */
  definitionReference?: Record<string, ArtifactSourceReference | undefined>;
}

export interface Release {
  id: number;
  name: string;
  status: ReleaseStatus;
  createdOn: string;
  createdBy?: IdentityRef;
  /** Who the release was created for, when someone or something created it on their behalf. */
  createdFor?: IdentityRef;
  modifiedOn?: string;
  description?: string;
  reason?: string;
  releaseDefinition: { id: number; name: string; path?: string };
  environments?: ReleaseEnvironment[];
  artifacts?: ReleaseArtifact[];
  variables?: Record<string, ConfigurationVariableValue | undefined>;
  variableGroups?: VariableGroup[];
  modifiedBy?: IdentityRef;
  keepForever?: boolean;
  _links?: WebLinks;
}

export interface ReleaseCondition {
  conditionType: 'undefined' | 'event' | 'environmentState' | 'artifact';
  name: string;
  value?: string;
  /** On a release's stage: whether the condition has been met. */
  result?: boolean;
}

export interface ReleaseDefinitionEnvironment {
  id: number;
  name: string;
  rank?: number;
  conditions?: ReleaseCondition[];
}

export interface ReleaseDefinition {
  id: number;
  name: string;
  path?: string;
  isDeleted?: boolean;
  environments?: ReleaseDefinitionEnvironment[];
  artifacts?: ReleaseArtifact[];
  _links?: WebLinks;
}

export interface ArtifactMetadata {
  alias: string;
  instanceReference: { id: string; name?: string; sourceBranch?: string };
}

export interface ReleaseStartMetadata {
  definitionId: number;
  description?: string;
  isDraft: boolean;
  reason?: 'none' | 'manual' | 'continuousIntegration' | 'schedule' | 'pullRequest';
  /** Artifacts left out use the default version configured on the definition. */
  artifacts?: ArtifactMetadata[];
  /** Stages that would deploy automatically when the release is created, but should wait for a manual deploy. */
  manualEnvironments?: string[];
}

// ------------------------------------------------------- pull request create

/** Body of Pull Requests - Create. Required reviewers from branch policies are added by the server. */
export interface NewPullRequest {
  sourceRefName: string;
  targetRefName: string;
  title: string;
  description?: string;
  isDraft?: boolean;
  reviewers?: Array<{ id: string; isRequired?: boolean }>;
  workItemRefs?: Array<{ id: string }>;
}

// ------------------------------------------------------------------ policies
// https://learn.microsoft.com/rest/api/azure/devops/policy/evaluations/list

export type PolicyEvaluationStatus = 'queued' | 'running' | 'approved' | 'rejected' | 'notApplicable' | 'broken';

export interface PolicyEvaluationRecord {
  evaluationId: string;
  status?: PolicyEvaluationStatus;
  artifactId?: string;
  startedDate?: string;
  completedDate?: string;
  configuration: {
    id: number;
    isBlocking?: boolean;
    isEnabled?: boolean;
    isDeleted?: boolean;
    settings?: Record<string, unknown>;
    type: { id: string; displayName?: string };
  };
  /** Policy-specific state, e.g. buildId and isExpired for build validation. Not documented field by field. */
  context?: Record<string, unknown> | null;
}

// --------------------------------------------------------------- teams/sprints

export interface WebApiTeam {
  id: string;
  name: string;
  description?: string;
  projectId?: string;
  projectName?: string;
}

export interface TeamMember {
  identity: IdentityRef;
  isTeamAdmin?: boolean;
}

export interface TeamSettingsIteration {
  id: string;
  name: string;
  path?: string;
  attributes?: { startDate?: string | null; finishDate?: string | null; timeFrame?: 'past' | 'current' | 'future' };
}

export interface IterationWorkItems {
  workItemRelations?: Array<{ rel?: string | null; source?: { id: number } | null; target?: { id: number } | null }>;
}

// -------------------------------------------------------------------- wiki

/** projectWiki: the project's own wiki. codeWiki: a folder of a repository published as a wiki. */
export type WikiType = 'projectWiki' | 'codeWiki';

export interface WikiV2 {
  id: string;
  name: string;
  type: WikiType;
  projectId?: string;
  repositoryId?: string;
  /** Folder of the repository that a code wiki publishes, such as /docs. */
  mappedPath?: string;
  /** Published branches of a code wiki. A project wiki has one, wikiMaster. */
  versions?: Array<{ version: string }>;
  /** The wiki in the web UI. */
  remoteUrl?: string;
}

export interface WikiPage {
  id?: number;
  /** Page path from the wiki root, such as /Onboarding/Getting Started. The root is /. */
  path: string;
  order?: number;
  isParentPage?: boolean;
  gitItemPath?: string;
  /** Markdown, when asked for with includeContent. */
  content?: string;
  /** The page in the web UI. */
  remoteUrl?: string;
  subPages?: WikiPage[];
}
