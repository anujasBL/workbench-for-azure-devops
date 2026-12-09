/**
 * Pure helpers for creating a pull request: title and description from the
 * branch and its commits, work item ids mentioned in them, and target branch
 * ordering. No vscode dependency, so they are unit tested.
 */
import { NewPullRequest } from '../api/types';
import { shortRef } from './prModel';

/** Azure DevOps limits a pull request description to 4000 characters. */
export const MAX_DESCRIPTION = 4000;

export interface CommitInfo {
  message: string;
}

/** First line of a commit message. */
export function subject(message: string): string {
  return message.split(/\r?\n/)[0].trim();
}

/**
 * A readable title from a branch name:
 * "feature/1234-add-login_page" -> "Add login page".
 */
export function titleFromBranch(branch: string): string {
  const last = shortRef(branch).split('/').filter(Boolean).pop() ?? '';
  const words = last
    .replace(/^(?:ab)?#?\d+(?:[-_.]+|$)/i, '') // leading work item number
    .replace(/[-_.]+/g, ' ')
    .trim();
  const text = words || last;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** One commit: its subject. Several: a title from the branch name. */
export function suggestTitle(branch: string, commits: readonly CommitInfo[]): string {
  if (commits.length === 1) {
    const s = subject(commits[0].message);
    if (s) {
      return s;
    }
  }
  return titleFromBranch(branch);
}

/** Several commits: a bullet list of their subjects, oldest first (git log lists newest first). */
export function suggestDescription(commits: readonly CommitInfo[]): string {
  if (commits.length < 2) {
    const body = commits[0]?.message.split(/\r?\n/).slice(1).join('\n').trim() ?? '';
    return truncate(body, MAX_DESCRIPTION);
  }
  const lines = [...commits]
    .reverse()
    .map((c) => subject(c.message))
    .filter((s) => s && !/^Merge (branch|remote-tracking branch|pull request)\b/i.test(s))
    .map((s) => `- ${s}`);
  return truncate(lines.join('\n'), MAX_DESCRIPTION);
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Work item ids mentioned in text the way Azure Repos links them:
 * "#123" and "AB#123" (not "issue#123", not inside a word or URL fragment).
 */
export function workItemIdsFromText(text: string): number[] {
  const ids: number[] = [];
  const re = /(?:^|[^\w#&/])(?:AB)?#(\d{1,9})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    ids.push(Number(m[1]));
  }
  return unique(ids);
}

/**
 * Work item ids in a branch name, as created by "Create Branch from Work Item":
 * feature/123-title, bug/123, users/me/123_title, 123-title.
 */
export function workItemIdsFromBranch(branch: string): number[] {
  const ids: number[] = [];
  for (const part of shortRef(branch).split('/')) {
    const m = /^(?:AB)?#?(\d{1,9})(?:[-_.]|$)/i.exec(part);
    if (m) {
      ids.push(Number(m[1]));
    }
  }
  return unique(ids);
}

/** Work item ids from the branch name and every commit message, in that order. */
export function detectWorkItemIds(branch: string, commits: readonly CommitInfo[]): number[] {
  return unique([...workItemIdsFromBranch(branch), ...commits.flatMap((c) => workItemIdsFromText(c.message))]);
}

function unique(ids: number[]): number[] {
  return [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
}

/**
 * Candidate target branches (short names), the default branch first, then the
 * usual long-lived branches, then the rest alphabetically. The source branch
 * and remote HEAD aliases are left out.
 */
export function orderTargetBranches(branches: readonly string[], defaultBranch: string | undefined, source: string): string[] {
  const def = shortRef(defaultBranch);
  const src = shortRef(source);
  const names = [...new Set(branches.map(shortRef))].filter((b) => b && b !== src && b !== 'HEAD');
  if (def && def !== src && !names.includes(def)) {
    names.push(def);
  }
  const rank = (b: string): number => {
    if (b === def) {
      return 0;
    }
    if (/^(main|master|develop|development|dev|trunk)$/i.test(b)) {
      return 1;
    }
    if (/^(release|releases|hotfix)\//i.test(b)) {
      return 2;
    }
    return 3;
  };
  return names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** Short branch names from remote refs such as "origin/feature/x" for one remote. */
export function remoteBranchNames(refs: ReadonlyArray<{ name?: string; remote?: string }>, remote: string): string[] {
  const prefix = `${remote}/`;
  return refs
    .filter((r) => r.name && (r.remote === remote || r.name.startsWith(prefix)))
    .map((r) => (r.name!.startsWith(prefix) ? r.name!.slice(prefix.length) : r.name!))
    .filter((n) => n && n !== 'HEAD');
}

export interface CreatePrInput {
  source: string;
  target: string;
  title: string;
  description: string;
  isDraft: boolean;
  reviewerIds: readonly string[];
  workItemIds: readonly number[];
}

export function buildNewPullRequest(input: CreatePrInput): NewPullRequest {
  const ref = (b: string) => (b.startsWith('refs/') ? b : `refs/heads/${b}`);
  const body: NewPullRequest = {
    sourceRefName: ref(input.source),
    targetRefName: ref(input.target),
    title: input.title.trim(),
    description: truncate(input.description.trim(), MAX_DESCRIPTION),
    isDraft: input.isDraft,
  };
  if (input.reviewerIds.length) {
    body.reviewers = [...new Set(input.reviewerIds)].map((id) => ({ id }));
  }
  if (input.workItemIds.length) {
    body.workItemRefs = unique([...input.workItemIds]).map((id) => ({ id: String(id) }));
  }
  return body;
}
