/**
 * The Azure DevOps palette, contributed as theme colors (package.json
 * `contributes.colors`) so tree icons, hovers and webviews share one set of
 * colors that users can override with `workbench.colorCustomizations`.
 * Defaults follow Azure DevOps: status greens/reds/blues, and the default
 * process colors for work item types and state categories.
 * No vscode dependency, so it is unit tested.
 */

export interface PaletteEntry {
  id: string;
  description: string;
  defaults: { dark: string; light: string; highContrast: string; highContrastLight: string };
}

function entry(id: string, description: string, dark: string, light: string, hc = dark, hcLight = light): PaletteEntry {
  return { id: `adoWorkbench.${id}`, description, defaults: { dark, light, highContrast: hc, highContrastLight: hcLight } };
}

export const PALETTE = {
  // statuses (runs, stages, votes, pull requests)
  succeeded: entry('status.succeeded', 'Succeeded runs and stages, approvals and completed items.', '#5FB672', '#107C10', '#89D185', '#0F6B0F'),
  failed: entry('status.failed', 'Failed runs and stages, rejected votes and merge conflicts.', '#E5615D', '#CD4A45', '#F48771', '#B5200D'),
  warning: entry('status.warning', 'Partially succeeded runs and "waiting for author" votes.', '#F8A800', '#C76E00', '#FFC864', '#8F5200'),
  running: entry('status.running', 'Running runs, deploying stages and active pull requests.', '#3899EC', '#0078D4', '#3794FF', '#0F4A85'),
  neutral: entry('status.neutral', 'Canceled, skipped, queued, draft and abandoned items.', '#9D9D9D', '#8A8886', '#C0C0C0', '#5E5E5E'),
  attention: entry('status.attention', 'Items waiting for you, such as release approvals.', '#B48EE0', '#8661C5', '#C9A6FF', '#5C2E91'),
  // Azure DevOps services, for the group rows of each view (as the service icons are colored in Azure DevOps)
  boards: entry('service.boards', 'Azure Boards icons: work item queries and groups.', '#3CB878', '#1E8A4C', '#5FD08F', '#176B3B'),
  repos: entry('service.repos', 'Azure Repos icons: pull request groups.', '#F07B3F', '#C9501C', '#FF9A66', '#A33F12'),
  pipelines: entry('service.pipelines', 'Azure Pipelines icons: release pipelines and definitions.', '#3899EC', '#0078D4', '#3794FF', '#0F4A85'),
  // work item types (Azure DevOps default process colors)
  epic: entry('workItem.epic', 'Epic work items.', '#FF8C1A', '#E06C00'),
  feature: entry('workItem.feature', 'Feature work items.', '#A66BC7', '#773B93'),
  story: entry('workItem.story', 'User Story, Product Backlog Item and Requirement work items.', '#1AB3E6', '#009CCC'),
  bug: entry('workItem.bug', 'Bug work items.', '#E05169', '#CC293D'),
  task: entry('workItem.task', 'Task work items.', '#F2CB1D', '#A88700'),
  issue: entry('workItem.issue', 'Issue and Impediment work items.', '#D84FC4', '#B4009E'),
  test: entry('workItem.test', 'Test Case, Test Plan and Test Suite work items.', '#2AA7AE', '#00676E'),
  // work item state categories
  proposed: entry('state.proposed', 'Work item states in the Proposed category, such as New and To Do.', '#B2B2B2', '#8A8886'),
  inProgress: entry('state.inProgress', 'Work item states in the In Progress category, such as Active and Committed.', '#3899EC', '#007ACC'),
  resolved: entry('state.resolved', 'Work item states in the Resolved category.', '#FF9D00', '#C76E00'),
  completed: entry('state.completed', 'Work item states in the Completed category, such as Closed and Done.', '#5FB672', '#339933'),
} as const;

export type PaletteKey = keyof typeof PALETTE;

/** Theme color id of a palette key, for `new vscode.ThemeColor(...)`. */
export function colorId(key: PaletteKey): string {
  return PALETTE[key].id;
}

/** The CSS variable VS Code exposes for a theme color inside webviews and hovers. */
export function cssVarName(key: PaletteKey): string {
  return `--vscode-${PALETTE[key].id.replace(/\./g, '-')}`;
}

/**
 * A colored "●" for a Markdown hover (MarkdownString with supportHtml).
 * Hovers allow `color:var(--vscode-…)` on spans, so the dot follows the theme.
 */
export function hoverDot(key: PaletteKey): string {
  return `<span style="color:var(${cssVarName(key)});">●</span>`;
}

// ------------------------------------------------------------- work items

export type WorkItemTypeKey = 'epic' | 'feature' | 'story' | 'bug' | 'task' | 'issue' | 'test' | 'neutral';

const TYPE_KEYS: Record<string, WorkItemTypeKey> = {
  epic: 'epic',
  feature: 'feature',
  'user story': 'story',
  'product backlog item': 'story',
  requirement: 'story',
  bug: 'bug',
  task: 'task',
  issue: 'issue',
  impediment: 'issue',
  'test case': 'test',
  'test plan': 'test',
  'test suite': 'test',
};

/** Palette key for a work item type; unknown (custom) types are neutral. */
export function workItemTypeKey(type: string): WorkItemTypeKey {
  return TYPE_KEYS[type.trim().toLowerCase()] ?? 'neutral';
}

export type StateCategory = 'proposed' | 'inProgress' | 'resolved' | 'completed' | 'removed';

const STATE_CATEGORIES: Record<string, StateCategory> = {
  new: 'proposed',
  'to do': 'proposed',
  proposed: 'proposed',
  approved: 'proposed',
  design: 'proposed',
  open: 'proposed',
  active: 'inProgress',
  'in progress': 'inProgress',
  committed: 'inProgress',
  doing: 'inProgress',
  resolved: 'resolved',
  closed: 'completed',
  done: 'completed',
  completed: 'completed',
  removed: 'removed',
  cut: 'removed',
};

/**
 * State category for a state name. Uses the category Azure DevOps reports
 * when known (from the states API), else common state names; custom states
 * default to In Progress, where most custom states sit.
 */
export function stateCategory(state: string, apiCategory?: string): StateCategory {
  switch (apiCategory?.toLowerCase()) {
    case 'proposed':
      return 'proposed';
    case 'inprogress':
      return 'inProgress';
    case 'resolved':
      return 'resolved';
    case 'completed':
      return 'completed';
    case 'removed':
      return 'removed';
  }
  return STATE_CATEGORIES[state.trim().toLowerCase()] ?? 'inProgress';
}

export function stateKey(category: StateCategory): PaletteKey {
  return category === 'removed' ? 'neutral' : category;
}

// ---------------------------------------------------------- pull requests

export type PrTone = 'draft' | 'conflicts' | 'rejected' | 'waiting' | 'approved' | 'active' | 'completed' | 'abandoned';

export interface PrToneInput {
  status: string;
  isDraft?: boolean;
  mergeStatus?: string;
  reviewers: ReadonlyArray<{ vote: number }>;
}

/** How a pull request reads at a glance, like the colored icons in Azure Repos. */
export function prTone(pr: PrToneInput): PrTone {
  if (pr.status === 'completed') {
    return 'completed';
  }
  if (pr.status === 'abandoned') {
    return 'abandoned';
  }
  if (pr.isDraft) {
    return 'draft';
  }
  if (pr.mergeStatus === 'conflicts') {
    return 'conflicts';
  }
  if (pr.reviewers.some((r) => r.vote === -10)) {
    return 'rejected';
  }
  if (pr.reviewers.some((r) => r.vote === -5)) {
    return 'waiting';
  }
  if (pr.reviewers.some((r) => r.vote > 0)) {
    return 'approved';
  }
  return 'active';
}

export const PR_TONE: Record<PrTone, { key: PaletteKey; label: string }> = {
  draft: { key: 'neutral', label: 'Draft' },
  conflicts: { key: 'failed', label: 'Merge conflicts' },
  rejected: { key: 'failed', label: 'Rejected by a reviewer' },
  waiting: { key: 'warning', label: 'Waiting for author' },
  approved: { key: 'succeeded', label: 'Approved' },
  active: { key: 'running', label: 'Active' },
  completed: { key: 'succeeded', label: 'Completed' },
  abandoned: { key: 'neutral', label: 'Abandoned' },
};

/** Palette key for a reviewer vote. */
export function voteKey(vote: number): PaletteKey {
  if (vote > 0) {
    return 'succeeded';
  }
  if (vote === -5) {
    return 'warning';
  }
  if (vote < 0) {
    return 'failed';
  }
  return 'neutral';
}

/** Palette key for a comment thread status. */
export function threadStatusKey(status: string | undefined): PaletteKey {
  switch (status) {
    case 'active':
      return 'running';
    case 'pending':
      return 'warning';
    case 'fixed':
      return 'succeeded';
    default:
      return 'neutral';
  }
}

// ----------------------------------------------------------------- people

/** Initials for an avatar: "Ada Lovelace" -> "AL", "[Fabrikam]\\Contributors" -> "CO". */
export function initials(name: string): string {
  const cleaned = name
    .replace(/^\[[^\]]*\]\\?/, '')
    .replace(/^.*\\/, '')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return '?';
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** Number of avatar background colors (classes av-0 … av-9 in the webview CSS). */
export const AVATAR_COLORS = 10;

/** A stable avatar color index for a name, so a person keeps their color everywhere. */
export function avatarIndex(name: string): number {
  let h = 0;
  for (const ch of name.toLowerCase()) {
    h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  }
  return h % AVATAR_COLORS;
}
