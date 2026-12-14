/**
 * Pure helpers for creating and editing work items: types and categories,
 * links between work items, areas and iterations, tags, descriptions and
 * the JSON Patch documents sent to Azure DevOps. No vscode dependency, so
 * they are unit tested.
 */
import {
  ClassificationNode,
  IdentityRef,
  JsonPatchOperation,
  WorkItem,
  WorkItemType,
  WorkItemTypeCategory,
} from '../api/types';

// ------------------------------------------------------------------ links

export type LinkKind = 'parent' | 'child' | 'related' | 'predecessor' | 'successor' | 'duplicate' | 'duplicateOf';

/** Work item link types, with the reference names from the Azure Boards link type reference. */
export const LINK_TYPES: Record<LinkKind, { label: string; rel: string; detail: string }> = {
  parent: { label: 'Parent', rel: 'System.LinkTypes.Hierarchy-Reverse', detail: 'The item this one belongs to. An item has at most one parent.' },
  child: { label: 'Child', rel: 'System.LinkTypes.Hierarchy-Forward', detail: 'An item that belongs to this one.' },
  related: { label: 'Related', rel: 'System.LinkTypes.Related', detail: 'Related work, no order or hierarchy.' },
  predecessor: { label: 'Predecessor', rel: 'System.LinkTypes.Dependency-Reverse', detail: 'Must be done before this one.' },
  successor: { label: 'Successor', rel: 'System.LinkTypes.Dependency-Forward', detail: 'Can start after this one is done.' },
  duplicate: { label: 'Duplicate', rel: 'System.LinkTypes.Duplicate-Forward', detail: 'Another item that duplicates this one.' },
  duplicateOf: { label: 'Duplicate of', rel: 'System.LinkTypes.Duplicate-Reverse', detail: 'The original that this item duplicates.' },
};

export const LINK_ORDER: LinkKind[] = ['parent', 'child', 'related', 'predecessor', 'successor', 'duplicate', 'duplicateOf'];

const REL_LABEL = new Map(Object.values(LINK_TYPES).map((t) => [t.rel.toLowerCase(), t.label]));

/** The REST URL Azure DevOps uses to point a link at a work item. */
export function workItemApiUrl(orgUrl: string, id: number): string {
  return `${orgUrl.replace(/\/+$/, '')}/_apis/wit/workItems/${id}`;
}

/** The id at the end of a work item link URL, or undefined for other links. */
export function linkedWorkItemId(url: string): number | undefined {
  const m = /\/_apis\/wit\/workItems\/(\d+)\/?$/i.exec(url);
  return m ? Number(m[1]) : undefined;
}

export interface WorkItemLink {
  /** Position in item.relations, which is what a remove operation needs. */
  index: number;
  rel: string;
  /** Parent, Child, Related, …; other link types by their reference name. */
  label: string;
  id: number;
}

/** Links from this item to other work items (not to commits, branches, PRs or files). */
export function workItemLinks(item: WorkItem): WorkItemLink[] {
  const links: WorkItemLink[] = [];
  (item.relations ?? []).forEach((r, index) => {
    const id = linkedWorkItemId(r.url ?? '');
    if (id === undefined || r.rel === 'ArtifactLink' || r.rel === 'Hyperlink' || r.rel === 'AttachedFile') {
      return;
    }
    const label = REL_LABEL.get(r.rel.toLowerCase()) ?? r.rel.replace(/^.*\.LinkTypes\./, '');
    links.push({ index, rel: r.rel, label, id });
  });
  return links;
}

/** The current parent link, if any. */
export function parentLink(item: WorkItem): WorkItemLink | undefined {
  return workItemLinks(item).find((l) => l.rel.toLowerCase() === LINK_TYPES.parent.rel.toLowerCase());
}

export interface RelatedWorkGroup {
  /** Parent, Child, Related, …, as Azure DevOps names them. */
  label: string;
  items: Array<{ id: number; item?: WorkItem }>;
}

/**
 * Links to other work items grouped by link type, in the order Azure DevOps
 * lists them (Parent, Child, Related, …, then other link types by name).
 * `linked` are the fetched targets; a target that could not be fetched
 * (deleted, or no access) keeps its id without an item.
 */
export function relatedWorkGroups(item: WorkItem, linked: WorkItem[]): RelatedWorkGroup[] {
  const byId = new Map(linked.map((w) => [w.id, w]));
  const groups = new Map<string, RelatedWorkGroup>();
  for (const link of workItemLinks(item)) {
    const group = groups.get(link.label) ?? { label: link.label, items: [] };
    if (!group.items.some((i) => i.id === link.id)) {
      group.items.push({ id: link.id, item: byId.get(link.id) });
    }
    groups.set(link.label, group);
  }
  const known = LINK_ORDER.map((k) => LINK_TYPES[k].label);
  const rank = (label: string) => (known.includes(label) ? known.indexOf(label) : known.length);
  return [...groups.values()].sort((a, b) => rank(a.label) - rank(b.label) || a.label.localeCompare(b.label));
}

/** Whether the item already links to `targetId` with this link type. */
export function hasLink(item: WorkItem, rel: string, targetId: number): boolean {
  return workItemLinks(item).some((l) => l.id === targetId && l.rel.toLowerCase() === rel.toLowerCase());
}

/**
 * Patch that adds a link, guarded by the revision. When `replaceIndex` is set
 * (an existing parent being replaced), that relation is removed first.
 */
export function addLinkOps(rev: number | undefined, rel: string, url: string, replaceIndex?: number): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = [];
  if (rev !== undefined) {
    ops.push({ op: 'test', path: '/rev', value: rev });
  }
  if (replaceIndex !== undefined) {
    ops.push({ op: 'remove', path: `/relations/${replaceIndex}` });
  }
  ops.push({ op: 'add', path: '/relations/-', value: { rel, url } });
  return ops;
}

/** Patch that removes relations. Highest index first, since each removal shifts the ones after it. */
export function removeLinkOps(rev: number | undefined, indexes: readonly number[]): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = rev !== undefined ? [{ op: 'test', path: '/rev', value: rev }] : [];
  for (const index of [...new Set(indexes)].sort((a, b) => b - a)) {
    ops.push({ op: 'remove', path: `/relations/${index}` });
  }
  return ops;
}

// ------------------------------------------------------- types and categories

export const CATEGORY = {
  epic: 'Microsoft.EpicCategory',
  feature: 'Microsoft.FeatureCategory',
  requirement: 'Microsoft.RequirementCategory',
  task: 'Microsoft.TaskCategory',
  bug: 'Microsoft.BugCategory',
  hidden: 'Microsoft.HiddenCategory',
} as const;

/** Backlog levels from top to bottom; other categories come after these. */
const CATEGORY_ORDER: string[] = [CATEGORY.epic, CATEGORY.feature, CATEGORY.requirement, CATEGORY.task, CATEGORY.bug];

/** Which backlog level a new child usually is, by the parent's level. */
const CHILD_CATEGORY: Record<string, string> = {
  [CATEGORY.epic]: CATEGORY.feature,
  [CATEGORY.feature]: CATEGORY.requirement,
  [CATEGORY.requirement]: CATEGORY.task,
  [CATEGORY.bug]: CATEGORY.task,
};

function sameName(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
}

/** The backlog category of a type: the highest level it belongs to, or undefined. */
export function categoryOf(type: string, categories: readonly WorkItemTypeCategory[]): string | undefined {
  for (const ref of CATEGORY_ORDER) {
    const c = categories.find((x) => x.referenceName === ref);
    if (c?.workItemTypes?.some((t) => sameName(t.name, type))) {
      return ref;
    }
  }
  return undefined;
}

/**
 * Types you can create, in backlog order (Epic, Feature, Story, Task, Bug,
 * then others by name). Types in the hidden category (code review, test
 * plan, shared steps and similar) and disabled types are left out.
 */
export function creatableTypes(types: readonly WorkItemType[], categories: readonly WorkItemTypeCategory[]): WorkItemType[] {
  const hidden = new Set(
    (categories.find((c) => c.referenceName === CATEGORY.hidden)?.workItemTypes ?? []).map((t) => t.name.toLowerCase()),
  );
  const rank = (t: WorkItemType) => {
    const c = categoryOf(t.name, categories);
    return c ? CATEGORY_ORDER.indexOf(c) : CATEGORY_ORDER.length;
  };
  return types
    .filter((t) => !t.isDisabled && !hidden.has(t.name.toLowerCase()))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The type a new child of `parentType` most likely is (Feature under Epic, Task under Story, …). */
export function suggestedChildType(parentType: string, categories: readonly WorkItemTypeCategory[]): string | undefined {
  const parent = categoryOf(parentType, categories);
  const child = parent ? CHILD_CATEGORY[parent] : undefined;
  return child ? categories.find((c) => c.referenceName === child)?.defaultWorkItemType?.name : undefined;
}

// ------------------------------------------------------- areas and iterations

export interface ClassificationEntry {
  /** As stored in System.AreaPath / System.IterationPath: "Project\Team\Sprint 1". */
  path: string;
  name: string;
  depth: number;
  startDate?: Date;
  finishDate?: Date;
}

/**
 * Flattens an area or iteration tree, depth first. Paths are built from node
 * names, which gives the field format ("Fabrikam\Sprint 1"); the API's own
 * `path` property includes the structure name ("\Fabrikam\Iteration\Sprint 1").
 */
export function flattenClassification(root: ClassificationNode): ClassificationEntry[] {
  const out: ClassificationEntry[] = [];
  const visit = (node: ClassificationNode, parentPath: string | undefined, depth: number) => {
    const path = parentPath === undefined ? node.name : `${parentPath}\\${node.name}`;
    const start = node.attributes?.startDate ? new Date(node.attributes.startDate) : undefined;
    const finish = node.attributes?.finishDate ? new Date(node.attributes.finishDate) : undefined;
    out.push({
      path,
      name: node.name,
      depth,
      startDate: start && !isNaN(start.getTime()) ? start : undefined,
      finishDate: finish && !isNaN(finish.getTime()) ? finish : undefined,
    });
    for (const child of node.children ?? []) {
      visit(child, path, depth + 1);
    }
  };
  visit(root, undefined, 0);
  return out;
}

export interface IterationGroups {
  current: ClassificationEntry[];
  upcoming: ClassificationEntry[];
  past: ClassificationEntry[];
  /** No dates: the project root, folders and the backlog itself. */
  undated: ClassificationEntry[];
}

const DAY_MS = 86_400_000;

/**
 * Iterations as a sprint picker wants them: current sprint first, then
 * upcoming by start date, then past ones, most recent first. Finish dates are
 * whole days (a sprint ending on the 11th is current all day on the 11th).
 */
export function groupIterations(entries: readonly ClassificationEntry[], today: Date): IterationGroups {
  const now = today.getTime();
  const groups: IterationGroups = { current: [], upcoming: [], past: [], undated: [] };
  for (const e of entries) {
    if (!e.startDate || !e.finishDate) {
      groups.undated.push(e);
    } else if (now < e.startDate.getTime()) {
      groups.upcoming.push(e);
    } else if (now < e.finishDate.getTime() + DAY_MS) {
      groups.current.push(e);
    } else {
      groups.past.push(e);
    }
  }
  const start = (e: ClassificationEntry) => e.startDate?.getTime() ?? 0;
  groups.current.sort((a, b) => start(a) - start(b));
  groups.upcoming.sort((a, b) => start(a) - start(b));
  groups.past.sort((a, b) => start(b) - start(a));
  return groups;
}

// ------------------------------------------------------------------- fields

export const TITLE_MAX = 255;

export function titleProblem(title: string): string | undefined {
  const t = title.trim();
  if (!t) {
    return 'A title is required';
  }
  return t.length > TITLE_MAX ? `At most ${TITLE_MAX} characters (now ${t.length})` : undefined;
}

/** System.Tags is one string, "tag one; tag two". */
export function parseTags(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const t of value.split(';').map((x) => x.trim())) {
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      tags.push(t);
    }
  }
  return tags;
}

export function joinTags(tags: readonly string[]): string {
  return parseTags(tags.join(';')).join('; ');
}

export function sameTags(a: readonly string[], b: readonly string[]): boolean {
  const key = (x: readonly string[]) => parseTags(x.join(';')).map((t) => t.toLowerCase()).sort().join(';');
  return key(a) === key(b);
}

/** A tag name Azure DevOps accepts: not empty, no ";" or ",", at most 400 characters. */
export function tagProblem(tag: string): string | undefined {
  const t = tag.trim();
  if (!t) {
    return 'Type a tag name';
  }
  if (/[;,]/.test(t)) {
    return 'Tags cannot contain ";" or ","';
  }
  return t.length > 400 ? 'At most 400 characters' : undefined;
}

/**
 * Patch that sets a field, guarded by the revision. An empty value removes
 * the field (when it is set), since some fields reject an empty string.
 */
export function setFieldOps(rev: number | undefined, name: string, value: unknown, currentlySet: boolean): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = rev !== undefined ? [{ op: 'test', path: '/rev', value: rev }] : [];
  if (value === '' || value === undefined || value === null) {
    if (currentlySet) {
      ops.push({ op: 'remove', path: `/fields/${name}` });
    }
  } else {
    ops.push({ op: 'add', path: `/fields/${name}`, value });
  }
  return ops;
}

export interface NewWorkItem {
  title: string;
  /** Link URL of the parent (workItemApiUrl). */
  parentUrl?: string;
  areaPath?: string;
  iterationPath?: string;
  /** Account name, usually the sign-in email. */
  assignedTo?: string;
}

/** The JSON Patch body for Work Items - Create. */
export function newWorkItemOps(item: NewWorkItem): JsonPatchOperation[] {
  const ops: JsonPatchOperation[] = [{ op: 'add', path: '/fields/System.Title', value: item.title.trim() }];
  if (item.areaPath) {
    ops.push({ op: 'add', path: '/fields/System.AreaPath', value: item.areaPath });
  }
  if (item.iterationPath) {
    ops.push({ op: 'add', path: '/fields/System.IterationPath', value: item.iterationPath });
  }
  if (item.assignedTo) {
    ops.push({ op: 'add', path: '/fields/System.AssignedTo', value: item.assignedTo });
  }
  if (item.parentUrl) {
    ops.push({ op: 'add', path: '/relations/-', value: { rel: LINK_TYPES.parent.rel, url: item.parentUrl } });
  }
  return ops;
}

// -------------------------------------------------------------- description

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** Readable text from an HTML description: paragraphs, line breaks and list items become lines. */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/\r\n?/g, '\n')
    .replace(/\n/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<\/(p|div|h[1-6]|ul|ol|tr|blockquote|pre)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      const lower = e.toLowerCase();
      if (lower.startsWith('#x')) {
        return String.fromCodePoint(parseInt(lower.slice(2), 16));
      }
      if (lower.startsWith('#')) {
        return lower === '#39' ? "'" : String.fromCodePoint(Number(lower.slice(1)));
      }
      return ENTITIES[lower] ?? m;
    })
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Whether saving plain text would lose formatting: links, images, lists,
 * tables, headings, code or emphasis. Plain paragraphs and line breaks are not.
 */
export function hasRichFormatting(html: string): boolean {
  return /<(a|img|ul|ol|li|table|h[1-6]|pre|code|b|strong|i|em|u|s|strike|blockquote|span\s+style|font)\b/i.test(html);
}

// ------------------------------------------------------------------ people

export interface Person {
  id: string;
  displayName: string;
  /** What System.AssignedTo takes: the account name, usually an email. */
  uniqueName: string;
}

/** People from your teams, each once, without groups, by name. */
export function peopleFromTeams(members: ReadonlyArray<{ identity: IdentityRef }>): Person[] {
  const byId = new Map<string, Person>();
  for (const m of members) {
    const i = m.identity;
    if (!i?.id || i.isContainer || !i.uniqueName || byId.has(i.id)) {
      continue;
    }
    byId.set(i.id, { id: i.id, displayName: i.displayName || i.uniqueName, uniqueName: i.uniqueName });
  }
  return [...byId.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** A rough check for "someone else" typed by hand: an email or DOMAIN\user account name. */
export function looksLikeAccountName(text: string): boolean {
  const t = text.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) || /^[^\s\\]+\\[^\s\\]+$/.test(t);
}
