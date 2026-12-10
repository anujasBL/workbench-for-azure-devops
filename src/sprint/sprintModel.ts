/**
 * Pure helpers for the current sprint view: items with their parents,
 * grouping by state category, remaining work and days left. No vscode
 * dependency, so they are unit tested.
 */
import { DEFAULT_WORK_ITEM_FIELDS } from '../api/client';
import { TeamSettingsIteration, WebApiTeam, WorkItem } from '../api/types';
import { StateCategory, stateCategory } from '../util/adoTheme';
import { field, PRIORITY, REMAINING_WORK } from '../workitems/workItemModel';

export const SPRINT_FIELDS = [...DEFAULT_WORK_ITEM_FIELDS, REMAINING_WORK, PRIORITY, 'System.IterationPath'];

export interface SprintItem {
  item: WorkItem;
  id: number;
  title: string;
  type: string;
  state: string;
  category: StateCategory;
  assignedTo?: string;
  assignedToId?: string;
  remaining?: number;
  priority?: number;
  parentId?: number;
}

export interface SprintGroup {
  /** Unique among the groups of one view: the state category or "person:<id>". */
  key: string;
  /** Set when grouped by state. */
  category?: StateCategory;
  /** Set when grouped by person. */
  person?: { id?: string; name?: string; isMe: boolean };
  label: string;
  items: SprintItem[];
}

export const GROUP_LABEL: Record<StateCategory, string> = {
  proposed: 'To do',
  inProgress: 'In progress',
  resolved: 'Resolved',
  completed: 'Done',
  removed: 'Removed',
};

const GROUP_ORDER: StateCategory[] = ['proposed', 'inProgress', 'resolved', 'completed', 'removed'];

function numberField(item: WorkItem, name: string): number | undefined {
  const v = item.fields?.[name];
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function identityId(value: unknown): string | undefined {
  return value && typeof value === 'object' ? (value as { id?: string }).id : undefined;
}

/**
 * Parent ids from the iteration's work item links (source is the parent,
 * target the child; roots have no source).
 */
export function parentsFromRelations(
  relations: ReadonlyArray<{ rel?: string | null; source?: { id: number } | null; target?: { id: number } | null }>,
): Map<number, number> {
  const parents = new Map<number, number>();
  for (const r of relations) {
    if (r.source?.id && r.target?.id && (!r.rel || r.rel === 'System.LinkTypes.Hierarchy-Forward')) {
      parents.set(r.target.id, r.source.id);
    }
  }
  return parents;
}

/** Every work item id the iteration lists, parents and children alike, in order. */
export function idsFromRelations(
  relations: ReadonlyArray<{ source?: { id: number } | null; target?: { id: number } | null }>,
): number[] {
  const ids = new Set<number>();
  for (const r of relations) {
    if (r.source?.id) {
      ids.add(r.source.id);
    }
    if (r.target?.id) {
      ids.add(r.target.id);
    }
  }
  return [...ids];
}

export function toSprintItems(items: readonly WorkItem[], parents: ReadonlyMap<number, number>): SprintItem[] {
  return items.map((w) => {
    const state = field(w, 'System.State');
    return {
      item: w,
      id: w.id,
      title: field(w, 'System.Title'),
      type: field(w, 'System.WorkItemType'),
      state,
      category: stateCategory(state),
      assignedTo: field(w, 'System.AssignedTo') || undefined,
      assignedToId: identityId(w.fields?.['System.AssignedTo']),
      remaining: numberField(w, REMAINING_WORK),
      priority: numberField(w, PRIORITY),
      parentId: parents.get(w.id),
    };
  });
}

/**
 * Groups by state category in board order (To do, In progress, Resolved,
 * Done). Inside a group: by priority (1 first, none last), then id.
 * Removed items are left out.
 */
export function groupByState(items: readonly SprintItem[]): SprintGroup[] {
  const groups: SprintGroup[] = [];
  for (const category of GROUP_ORDER) {
    if (category === 'removed') {
      continue;
    }
    const list = items
      .filter((i) => i.category === category)
      .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99) || a.id - b.id);
    if (list.length) {
      groups.push({ key: category, category, label: GROUP_LABEL[category], items: list });
    }
  }
  return groups;
}

/**
 * Groups by who the work is assigned to: you first, then others by name,
 * then unassigned work. Within a person, items go by state (to do first),
 * then priority. Removed items are left out.
 */
export function groupByPerson(items: readonly SprintItem[], me: { id: string; displayName: string }): SprintGroup[] {
  const byKey = new Map<string, SprintGroup>();
  for (const i of items) {
    if (i.category === 'removed') {
      continue;
    }
    const isMe = i.assignedToId ? i.assignedToId === me.id : !!i.assignedTo && i.assignedTo === me.displayName;
    const key = i.assignedToId ?? i.assignedTo ?? '';
    let g = byKey.get(key);
    if (!g) {
      g = {
        key: `person:${key || 'unassigned'}`,
        person: key ? { id: i.assignedToId, name: i.assignedTo, isMe } : { isMe: false },
        label: key ? i.assignedTo ?? key : 'Unassigned',
        items: [],
      };
      byKey.set(key, g);
    }
    g.items.push(i);
  }
  const rank = (g: SprintGroup) => (g.person?.isMe ? 0 : g.person?.name || g.person?.id ? 1 : 2);
  const order = (c: StateCategory) => GROUP_ORDER.indexOf(c);
  const groups = [...byKey.values()].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  for (const g of groups) {
    g.items.sort((a, b) => order(a.category) - order(b.category) || (a.priority ?? 99) - (b.priority ?? 99) || a.id - b.id);
  }
  return groups;
}

export function onlyMine(items: readonly SprintItem[], me: { id: string; displayName: string }): SprintItem[] {
  return items.filter((i) => (i.assignedToId ? i.assignedToId === me.id : i.assignedTo === me.displayName));
}

export interface SprintTotals {
  total: number;
  done: number;
  /** Sum of remaining work on items that are not done. */
  remaining: number;
}

export function sprintTotals(items: readonly SprintItem[]): SprintTotals {
  const active = items.filter((i) => i.category !== 'removed');
  return {
    total: active.length,
    done: active.filter((i) => i.category === 'completed').length,
    remaining: active.filter((i) => i.category !== 'completed').reduce((sum, i) => sum + (i.remaining ?? 0), 0),
  };
}

/** Iteration dates are midnight UTC; compare calendar days, not instants. */
function utcDay(iso: string): number {
  const d = new Date(iso);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Working days (Monday to Friday) from today through the finish date,
 * counting today. 0 on or after the last day has passed; undefined without dates.
 */
export function workingDaysLeft(iteration: TeamSettingsIteration, now: Date): number | undefined {
  const finish = iteration.attributes?.finishDate;
  if (!finish) {
    return undefined;
  }
  const end = utcDay(finish);
  let day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  let count = 0;
  for (let guard = 0; day <= end && guard < 400; guard++) {
    const weekday = new Date(day).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      count++;
    }
    day += 86_400_000;
  }
  return count;
}

/** "1 Dec – 14 Dec" (dates shown in UTC, as Azure DevOps stores them). */
export function dateRange(iteration: TeamSettingsIteration): string | undefined {
  const { startDate, finishDate } = iteration.attributes ?? {};
  if (!startDate || !finishDate) {
    return undefined;
  }
  const fmt = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${fmt(startDate)} – ${fmt(finishDate)}`;
}

export function hours(n: number): string {
  return `${Math.round(n * 10) / 10}h`;
}

/**
 * The team to show: the remembered one if still listed, else the project's
 * default team ("<Project> Team"), else the first by name.
 */
export function chooseTeam(teams: readonly WebApiTeam[], remembered: string | undefined, project: string): WebApiTeam | undefined {
  return (
    teams.find((t) => t.id === remembered) ??
    teams.find((t) => t.name.toLowerCase() === `${project} team`.toLowerCase()) ??
    [...teams].sort((a, b) => a.name.localeCompare(b.name))[0]
  );
}
