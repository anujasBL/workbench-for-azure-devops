/**
 * Pure helpers for pipeline runs: shaping the timeline into a tree, status
 * icons, finding file locations in logs and mapping build-agent paths back
 * to the workspace. No vscode dependency, so they are unit tested.
 */
import { Build, TimelineRecord } from '../api/types';
import { PaletteKey } from '../util/adoTheme';

export interface TimelineNode {
  record: TimelineRecord;
  children: TimelineNode[];
}

/** Record types shown in the tree. Phases are folded away; checkpoints (approvals) are hidden. */
const SHOWN = new Set(['stage', 'job', 'task']);

/**
 * Builds Stage -> Job -> Task. Phase records sit between stages and jobs in
 * multi-stage pipelines; their children are lifted to the phase's parent.
 * Classic builds without stages produce jobs at the root.
 */
export function buildTimelineTree(records: TimelineRecord[]): TimelineNode[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const children = new Map<string | null, TimelineRecord[]>();

  /** Nearest ancestor that is shown, or null for the root. */
  const shownParent = (r: TimelineRecord): string | null => {
    let parentId = r.parentId ?? null;
    const seen = new Set<string>();
    while (parentId) {
      if (seen.has(parentId)) {
        return null; // defensive: malformed cycle
      }
      seen.add(parentId);
      const parent = byId.get(parentId);
      if (!parent) {
        return null;
      }
      if (SHOWN.has(parent.type.toLowerCase())) {
        return parent.id;
      }
      if (parent.type.toLowerCase() !== 'phase') {
        return '__hidden__'; // under a hidden type such as Checkpoint
      }
      parentId = parent.parentId ?? null;
    }
    return null;
  };

  for (const r of records) {
    if (!SHOWN.has(r.type.toLowerCase())) {
      continue;
    }
    const parent = shownParent(r);
    if (parent === '__hidden__') {
      continue;
    }
    const list = children.get(parent) ?? [];
    list.push(r);
    children.set(parent, list);
  }

  const build = (parent: string | null): TimelineNode[] =>
    (children.get(parent) ?? [])
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.startTime ?? '').localeCompare(b.startTime ?? ''))
      .map((record) => ({ record, children: build(record.id) }));

  return build(null);
}

export type StatusKind = 'succeeded' | 'partial' | 'failed' | 'canceled' | 'skipped' | 'running' | 'queued';

export function buildStatusKind(build: Pick<Build, 'status' | 'result'>): StatusKind {
  if (build.status === 'inProgress' || build.status === 'cancelling') {
    return 'running';
  }
  if (build.status !== 'completed') {
    return 'queued';
  }
  switch (build.result) {
    case 'succeeded':
      return 'succeeded';
    case 'partiallySucceeded':
      return 'partial';
    case 'failed':
      return 'failed';
    case 'canceled':
      return 'canceled';
    default:
      return 'queued';
  }
}

export function recordStatusKind(record: Pick<TimelineRecord, 'state' | 'result'>): StatusKind {
  if (record.state === 'inProgress') {
    return 'running';
  }
  if (record.state !== 'completed') {
    return 'queued';
  }
  switch (record.result) {
    case 'succeeded':
      return 'succeeded';
    case 'succeededWithIssues':
      return 'partial';
    case 'failed':
      return 'failed';
    case 'canceled':
    case 'abandoned':
      return 'canceled';
    case 'skipped':
      return 'skipped';
    default:
      return 'queued';
  }
}

/** Codicon, palette color and label for a status, as Azure Pipelines shows them. */
export const STATUS_ICON: Record<StatusKind, { icon: string; color: PaletteKey; label: string }> = {
  succeeded: { icon: 'pass-filled', color: 'succeeded', label: 'Succeeded' },
  partial: { icon: 'warning', color: 'warning', label: 'Partially succeeded' },
  failed: { icon: 'error', color: 'failed', label: 'Failed' },
  canceled: { icon: 'circle-slash', color: 'neutral', label: 'Canceled' },
  skipped: { icon: 'debug-step-over', color: 'neutral', label: 'Skipped' },
  running: { icon: 'sync~spin', color: 'running', label: 'Running' },
  queued: { icon: 'clock', color: 'neutral', label: 'Queued' },
};

export function formatDuration(start?: string | null, finish?: string | null, now = Date.now()): string {
  if (!start) {
    return '';
  }
  const s = Date.parse(start);
  const f = finish ? Date.parse(finish) : now;
  if (Number.isNaN(s) || Number.isNaN(f) || f < s) {
    return '';
  }
  const total = Math.round((f - s) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h) {
    return `${h}h ${m}m`;
  }
  if (m) {
    return `${m}m ${sec}s`;
  }
  return `${sec}s`;
}

export function relativeTime(iso: string | undefined, now = Date.now()): string {
  if (!iso) {
    return '';
  }
  const t = Date.parse(iso);
  if (Number.isNaN(t)) {
    return '';
  }
  const diff = Math.max(0, Math.round((now - t) / 1000));
  if (diff < 60) {
    return 'just now';
  }
  if (diff < 3600) {
    return `${Math.floor(diff / 60)}m ago`;
  }
  if (diff < 86400) {
    return `${Math.floor(diff / 3600)}h ago`;
  }
  return `${Math.floor(diff / 86400)}d ago`;
}

// --------------------------------------------------------------------- logs

const TIMESTAMP_PREFIX = /^\uFEFF?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z /;

/** Strips the ISO timestamp Azure Pipelines puts at the start of every log line. */
export function cleanLogText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(TIMESTAMP_PREFIX, ''))
    .join('\n');
}

export interface LogLocation {
  path: string;
  line: number;
  column?: number;
  /** Character range of the match within the log line, for document links. */
  start: number;
  end: number;
}

// A path: optional drive or leading slash, segments, and a file name with an extension.
// Spaces are not allowed inside segments, so surrounding prose is never swallowed.
const PATH = String.raw`(?:[A-Za-z]:[\\/]|[\\/]|\.{1,2}[\\/])?(?:[\w@.+-]+[\\/])*[\w@.+-]+\.[A-Za-z0-9]{1,10}`;

const LOCATION_PATTERNS: RegExp[] = [
  // MSBuild / tsc / C#: path(12,5) or path(12)
  new RegExp(String.raw`(${PATH})\((\d+)(?:,(\d+))?(?:,\d+,\d+)?\)`, 'g'),
  // gcc / eslint / tsc --pretty / go / rust / node stacks: path:12:5 or path:12
  new RegExp(String.raw`(${PATH}):(\d+)(?::(\d+))?\b`, 'g'),
  // Python tracebacks: File "path", line 12
  new RegExp(String.raw`File "(${PATH})", line (\d+)`, 'g'),
];

/** Finds file:line references in one log line. URLs are ignored. */
export function findLogLocations(line: string): LogLocation[] {
  const found: LogLocation[] = [];
  for (const pattern of LOCATION_PATTERNS) {
    pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(line))) {
      const path = m[1].trim();
      const start = m.index + m[0].indexOf(m[1]);
      const end = m.index + m[0].length;
      const before = line.slice(Math.max(0, start - 3), start);
      if (/:\/\/?$/.test(before) || /^[a-z]+:\/\//i.test(path) || /^\/\//.test(path)) {
        continue; // part of a URL such as https://host:443/x
      }
      if (/^\d+(\.\d+)+$/.test(path)) {
        continue; // version numbers such as 1.2.3:4
      }
      if (found.some((f) => start < f.end && end > f.start)) {
        continue; // overlaps a match from an earlier, more specific pattern
      }
      const lineNo = Number(m[2]);
      if (!lineNo) {
        continue;
      }
      found.push({ path, line: lineNo, column: m[3] ? Number(m[3]) : undefined, start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** Folders hosted and self-hosted agents check sources out into ("s" is Build.SourcesDirectory). */
const AGENT_SOURCE_ROOTS: RegExp[] = [
  /^[A-Za-z]:\/a\/\d+\/s\//i, // Windows hosted: D:\a\1\s\
  /^\/home\/vsts\/work\/\d+\/s\//, // Ubuntu hosted
  /^\/Users\/runner\/work\/\d+\/s\//, // macOS hosted
  /^.*?\/_work\/\d+\/s\//, // self-hosted default work folder
  /^.*?\/work\/\d+\/s\//,
];

/**
 * Turns a path from a build log into workspace-relative candidates, best
 * first. Known agent source roots are stripped; otherwise every suffix of the
 * path is tried, longest first, so `/agent/x/s/src/a.ts` still finds `src/a.ts`.
 */
export function workspaceCandidates(rawPath: string): string[] {
  const normalized = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const candidates: string[] = [];
  const add = (p: string) => {
    const clean = p.replace(/^\/+/, '');
    if (clean && !candidates.includes(clean) && !clean.split('/').includes('..')) {
      candidates.push(clean);
    }
  };
  for (const root of AGENT_SOURCE_ROOTS) {
    if (root.test(normalized)) {
      add(normalized.replace(root, ''));
      break;
    }
  }
  const isAbsolute = /^([A-Za-z]:)?\//.test(normalized);
  const segments = normalized.replace(/^[A-Za-z]:/, '').split('/').filter(Boolean);
  for (let i = isAbsolute ? 1 : 0; i < segments.length; i++) {
    add(segments.slice(i).join('/'));
  }
  if (!isAbsolute) {
    add(normalized);
  }
  return candidates;
}
