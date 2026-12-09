/**
 * Pure helpers for work items: WIQL, query results, field formatting, branch
 * names and artifact link URIs. No vscode dependency, so they are unit tested.
 */
import { WiqlResult, WorkItem, WorkItemRelation } from '../api/types';

/** Field reference names used by sprint edits. */
export const REMAINING_WORK = 'Microsoft.VSTS.Scheduling.RemainingWork';
export const PRIORITY = 'Microsoft.VSTS.Common.Priority';

function wiqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** Items assigned to the signed-in user in this project, most recently changed first. */
export function assignedToMeWiql(excludedStates: readonly string[]): string {
  const clauses = ['[System.AssignedTo] = @Me', '[System.TeamProject] = @project'];
  const states = excludedStates.map((s) => s.trim()).filter(Boolean);
  if (states.length) {
    clauses.push(`[System.State] NOT IN (${states.map(wiqlString).join(', ')})`);
  }
  return `SELECT [System.Id] FROM WorkItems WHERE ${clauses.join(' AND ')} ORDER BY [System.ChangedDate] DESC`;
}

/** What the user typed into Search Work Items: an ID, words from the title, or both. */
export interface WorkItemSearch {
  /** Set when the whole input is an ID: "123", "#123", "AB#123" or a work item URL. */
  id?: number;
  /** Words that must all appear in the title (case-insensitive, any order). */
  words: string[];
}

const MAX_SEARCH_WORDS = 10;

/**
 * Parses search input. An ID-like input is also searched as title text, since
 * titles can contain numbers ("Upgrade to v2024"). Returns undefined when there
 * is nothing worth searching for yet (empty, or a single character that is not an ID).
 */
export function parseWorkItemSearch(input: string): WorkItemSearch | undefined {
  const text = input.trim();
  if (!text) {
    return undefined;
  }
  const url = /\/_workitems\/edit\/(\d+)/i.exec(text);
  if (url) {
    return { id: Number(url[1]), words: [] };
  }
  const idMatch = /^(?:[a-z]*#)?(\d{1,9})$/i.exec(text);
  if (idMatch) {
    const id = Number(idMatch[1]);
    return id > 0 ? { id, words: [idMatch[1]] } : { words: [idMatch[1]] };
  }
  if (text.length < 2) {
    return undefined;
  }
  const seen = new Set<string>();
  const words: string[] = [];
  for (const w of text.split(/\s+/)) {
    const key = w.toLowerCase();
    if (w && !seen.has(key) && words.length < MAX_SEARCH_WORDS) {
      seen.add(key);
      words.push(w);
    }
  }
  return { words };
}

/**
 * WIQL for a search: the ID in any project you can see, or titles in this
 * project containing every word, most recently changed first.
 */
export function workItemSearchWiql(search: WorkItemSearch): string {
  const clauses: string[] = [];
  if (search.id !== undefined) {
    clauses.push(`[System.Id] = ${search.id}`);
  }
  if (search.words.length) {
    const title = search.words.map((w) => `[System.Title] CONTAINS ${wiqlString(w)}`).join(' AND ');
    clauses.push(`([System.TeamProject] = @project AND ${title})`);
  }
  return `SELECT [System.Id] FROM WorkItems WHERE ${clauses.join(' OR ')} ORDER BY [System.ChangedDate] DESC`;
}

/** Search result ids with the exact ID match first, then the rest in query order. */
export function orderSearchIds(ids: readonly number[], id: number | undefined): number[] {
  if (id === undefined || !ids.includes(id)) {
    return [...ids];
  }
  return [id, ...ids.filter((i) => i !== id)];
}

/**
 * Work item ids from a WIQL result, in result order. Flat queries list
 * workItems; tree and one-hop queries list link pairs, from which every
 * source and target is taken once.
 */
export function idsFromWiql(result: WiqlResult): number[] {
  const ids: number[] = [];
  const seen = new Set<number>();
  const add = (id: number | undefined) => {
    if (id !== undefined && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };
  if (result.workItemRelations?.length) {
    for (const rel of result.workItemRelations) {
      add(rel.source?.id);
      add(rel.target?.id);
    }
  } else {
    for (const w of result.workItems ?? []) {
      add(w.id);
    }
  }
  return ids;
}

/** Field values arrive as strings, numbers or identity objects; this makes them displayable. */
export function fieldText(value: unknown): string {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value === 'object') {
    const v = value as { displayName?: string; uniqueName?: string; name?: string };
    return v.displayName ?? v.name ?? v.uniqueName ?? '';
  }
  return '';
}

export function field(item: WorkItem, name: string): string {
  return fieldText(item.fields?.[name]);
}

/** Lowercase, ASCII, hyphen-separated, at most `max` characters, never ending in a hyphen. */
export function slugify(text: string, max = 50): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.slice(0, max).replace(/-+$/g, '');
}

/** Rules from git check-ref-format, simplified to what users can hit by typing. */
export function isValidBranchName(name: string): boolean {
  if (!name || name.length > 250) {
    return false;
  }
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(name)) {
    return false;
  }
  if (name.includes('..') || name.includes('@{') || name.includes('//')) {
    return false;
  }
  if (name.startsWith('/') || name.endsWith('/') || name.startsWith('-') || name.endsWith('.') || name === '@') {
    return false;
  }
  return !name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'));
}

/** Expands ${id}, ${title} and ${type} in the branch template. */
export function branchNameFromTemplate(template: string, item: { id: number; title: string; type: string }): string {
  const name = (template || 'feature/${id}-${title}')
    .replace(/\$\{id\}/g, String(item.id))
    .replace(/\$\{title\}/g, slugify(item.title))
    .replace(/\$\{type\}/g, slugify(item.type, 30))
    .replace(/\/{2,}/g, '/')
    .replace(/-{2,}/g, '-')
    .replace(/[-/]+$/g, '')
    .replace(/^[-/]+/g, '')
    .replace(/\/-+/g, '/');
  return name;
}

// ------------------------------------------------------------ artifact links

export const LINK_NAMES = {
  commit: 'Fixed in Commit',
  branch: 'Branch',
  pullRequest: 'Pull Request',
} as const;

export function commitArtifactUrl(projectId: string, repoId: string, commitId: string): string {
  return `vstfs:///Git/Commit/${projectId}%2F${repoId}%2F${commitId}`;
}

export function branchArtifactUrl(projectId: string, repoId: string, branch: string): string {
  const name = branch.replace(/^refs\/heads\//, '');
  return `vstfs:///Git/Ref/${projectId}%2F${repoId}%2FGB${encodeURIComponent(name)}`;
}

export function pullRequestArtifactUrl(projectId: string, repoId: string, prId: number): string {
  return `vstfs:///Git/PullRequestId/${projectId}%2F${repoId}%2F${prId}`;
}

/** True if the work item already links to this artifact (vstfs URLs compare case-insensitively). */
export function hasArtifactLink(item: WorkItem, url: string): boolean {
  const target = decodeURIComponent(url).toLowerCase();
  return (item.relations ?? []).some(
    (r: WorkItemRelation) => r.rel === 'ArtifactLink' && decodeURIComponent(r.url).toLowerCase() === target,
  );
}

export interface LinkSummary {
  pullRequests: number;
  commits: number;
  branches: number;
  parent?: number;
  children: number;
  related: number;
}

export function summarizeLinks(item: WorkItem): LinkSummary {
  const summary: LinkSummary = { pullRequests: 0, commits: 0, branches: 0, children: 0, related: 0 };
  for (const r of item.relations ?? []) {
    if (r.rel === 'ArtifactLink') {
      const url = r.url.toLowerCase();
      if (url.startsWith('vstfs:///git/pullrequestid/')) {
        summary.pullRequests++;
      } else if (url.startsWith('vstfs:///git/commit/')) {
        summary.commits++;
      } else if (url.startsWith('vstfs:///git/ref/')) {
        summary.branches++;
      }
    } else if (r.rel === 'System.LinkTypes.Hierarchy-Reverse') {
      const id = Number(r.url.split('/').pop());
      summary.parent = Number.isFinite(id) ? id : undefined;
    } else if (r.rel === 'System.LinkTypes.Hierarchy-Forward') {
      summary.children++;
    } else if (r.rel === 'System.LinkTypes.Related') {
      summary.related++;
    }
  }
  return summary;
}

/** Plain text into the HTML a work item comment expects. */
export function textToCommentHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return escaped
    .split(/\r?\n/)
    .map((line) => line || '&nbsp;')
    .map((line) => `<div>${line}</div>`)
    .join('');
}

/**
 * Icons contributed by this extension (Fluent UI System Icons, see
 * media/icons), chosen to look like the work item type icons in Azure Boards.
 */
const TYPE_ICONS: Record<string, string> = {
  bug: 'adoWorkbench-bug',
  task: 'adoWorkbench-task',
  'user story': 'adoWorkbench-story',
  'product backlog item': 'adoWorkbench-story',
  requirement: 'adoWorkbench-story',
  issue: 'adoWorkbench-issue',
  impediment: 'adoWorkbench-issue',
  feature: 'adoWorkbench-feature',
  epic: 'adoWorkbench-epic',
  'test case': 'adoWorkbench-test',
  'test plan': 'adoWorkbench-test',
  'test suite': 'adoWorkbench-test',
};

/** Icon id for a work item type; usable in ThemeIcon and as $(id) in labels. */
export function workItemIcon(type: string): string {
  return TYPE_ICONS[type.toLowerCase()] ?? 'adoWorkbench-work-item';
}
