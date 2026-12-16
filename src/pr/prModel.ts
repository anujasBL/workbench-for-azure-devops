/**
 * Pure helpers for pull request data: thread placement, status and vote
 * labels, change types. No vscode dependency, so they are unit tested.
 */
import {
  CommentThreadContext,
  GitCommitChange,
  GitPullRequestChange,
  PullRequestComment,
  PullRequestThread,
  ThreadStatus,
  Vote,
} from '../api/types';

export type DiffSide = 'left' | 'right';

export interface ThreadLocation {
  path: string;
  side: DiffSide;
  /** 0-based inclusive line range, as VS Code expects. */
  startLine: number;
  endLine: number;
}

/** Where a file thread sits in the diff, or undefined for PR-level threads. */
export function threadLocation(thread: PullRequestThread): ThreadLocation | undefined {
  const ctx = thread.threadContext;
  if (!ctx?.filePath) {
    return undefined;
  }
  const side: DiffSide = ctx.rightFileStart ? 'right' : ctx.leftFileStart ? 'left' : 'right';
  const start = side === 'right' ? ctx.rightFileStart : ctx.leftFileStart;
  const end = side === 'right' ? ctx.rightFileEnd : ctx.leftFileEnd;
  const startLine = Math.max(0, (start?.line ?? 1) - 1);
  const endLine = Math.max(startLine, (end?.line ?? start?.line ?? 1) - 1);
  return { path: ctx.filePath, side, startLine, endLine };
}

const RESOLVED: ReadonlySet<ThreadStatus> = new Set(['fixed', 'wontFix', 'closed', 'byDesign']);

export function isResolved(status: ThreadStatus | undefined): boolean {
  return !!status && RESOLVED.has(status);
}

export function threadStatusLabel(status: ThreadStatus | undefined): string {
  switch (status) {
    case 'active':
      return 'Active';
    case 'pending':
      return 'Pending';
    case 'fixed':
      return 'Resolved';
    case 'wontFix':
      return "Won't fix";
    case 'closed':
      return 'Closed';
    case 'byDesign':
      return 'By design';
    default:
      return '';
  }
}

/** Comments a person wrote (not system messages, not deleted). */
export function visibleComments(thread: PullRequestThread): PullRequestComment[] {
  return (thread.comments ?? []).filter((c) => !c.isDeleted && c.commentType !== 'system' && (c.content ?? '').trim() !== '');
}

/** Threads worth showing: not deleted and with at least one human comment. */
export function isDiscussionThread(thread: PullRequestThread): boolean {
  return !thread.isDeleted && visibleComments(thread).length > 0;
}

/** The comment a reply should hang off: the thread's first comment. */
export function rootCommentId(thread: PullRequestThread): number {
  const first = [...(thread.comments ?? [])].sort((a, b) => a.id - b.id)[0];
  return first?.id ?? 1;
}

/**
 * Builds threadContext for a new comment on lines startLine..endLine (0-based)
 * of one side of the diff. Offsets follow the Azure DevOps web client, which
 * sends 1-based character columns covering whole lines.
 */
export function newThreadContext(
  path: string,
  side: DiffSide,
  startLine: number,
  endLine: number,
  endLineLength: number,
): CommentThreadContext {
  const start = { line: startLine + 1, offset: 1 };
  const end = { line: endLine + 1, offset: Math.max(1, endLineLength + 1) };
  return side === 'right'
    ? { filePath: path, rightFileStart: start, rightFileEnd: end }
    : { filePath: path, leftFileStart: start, leftFileEnd: end };
}

export const VOTES: ReadonlyArray<{ vote: Vote; label: string; icon: string }> = [
  { vote: 10, label: 'Approve', icon: 'check' },
  { vote: 5, label: 'Approve with suggestions', icon: 'check-all' },
  { vote: -5, label: 'Wait for author', icon: 'clock' },
  { vote: -10, label: 'Reject', icon: 'close' },
  { vote: 0, label: 'Reset feedback', icon: 'circle-slash' },
];

export function voteLabel(vote: number): string {
  switch (vote) {
    case 10:
      return 'Approved';
    case 5:
      return 'Approved with suggestions';
    case -5:
      return 'Waiting for author';
    case -10:
      return 'Rejected';
    default:
      return 'No vote';
  }
}

export type ChangeKind = 'add' | 'delete' | 'rename' | 'edit';

/** changeType arrives as a comma-separated flag list such as "edit, rename". */
export function changeKind(change: GitPullRequestChange): ChangeKind {
  const flags = (change.changeType ?? '').toLowerCase().split(/[,\s]+/);
  if (flags.includes('add')) {
    return 'add';
  }
  if (flags.includes('delete')) {
    return 'delete';
  }
  if (flags.includes('rename') || flags.includes('sourcerename')) {
    return 'rename';
  }
  return 'edit';
}

/** File changes only (folders dropped), sorted by path. */
export function fileChanges(changes: GitPullRequestChange[]): GitPullRequestChange[] {
  return changes
    .filter((c) => c.item && !c.item.isFolder && c.item.gitObjectType !== 'tree' && c.item.path)
    .sort((a, b) => a.item.path.localeCompare(b.item.path));
}

/** A commit's changes in the shape of pull request changes. */
export function commitFileChanges(changes: GitCommitChange[]): GitPullRequestChange[] {
  return fileChanges(
    changes.map((c, i) => ({
      changeTrackingId: i + 1,
      changeType: c.changeType,
      item: c.item,
      originalPath: c.originalPath ?? c.sourceServerItem,
    })),
  );
}

/** refs/heads/feature/x -> feature/x */
export function shortRef(ref: string | undefined): string {
  return (ref ?? '').replace(/^refs\/heads\//, '');
}

/**
 * Replaces Azure DevOps mention markup `@<GUID>` with display names when known.
 */
export function resolveMentions(text: string, names: ReadonlyMap<string, string>): string {
  return text.replace(/@<([0-9a-fA-F-]{36})>/g, (_m, id: string) => `@${names.get(id.toLowerCase()) ?? 'user'}`);
}
