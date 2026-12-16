/**
 * Line diffs and the changed-files tree for the Files tab of a pull request.
 * No vscode dependency, so they are unit tested.
 */

export interface DiffRow {
  kind: 'context' | 'add' | 'delete';
  /** 1-based line numbers; a missing side is undefined. */
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface LineDiff {
  rows: DiffRow[];
  added: number;
  deleted: number;
}

/** Lines of a file without their line endings, and without a byte order mark. Empty text has no lines. */
export function splitLines(text: string): string[] {
  const body = text.replace(/^\uFEFF/, '');
  return body === '' ? [] : body.split(/\r\n|\n|\r/);
}

/** Above this many differing lines the exact diff gets slow; the region is shown as replaced instead. */
const MAX_EDITS = 2000;

/** The whole file as rows: unchanged, deleted and added lines in order (Myers' algorithm). */
export function diffLines(oldLines: readonly string[], newLines: readonly string[], maxEdits = MAX_EDITS): LineDiff {
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const rows: DiffRow[] = [];
  const context = (o: number, n: number) => rows.push({ kind: 'context', oldLine: o + 1, newLine: n + 1, text: newLines[n] });
  for (let i = 0; i < start; i++) {
    context(i, i);
  }
  // Deletions before additions within each change, as diffs are usually read.
  let o = start;
  let n = start;
  const changeTo = (oldTo: number, newTo: number) => {
    for (; o < oldTo; o++) {
      rows.push({ kind: 'delete', oldLine: o + 1, text: oldLines[o] });
    }
    for (; n < newTo; n++) {
      rows.push({ kind: 'add', newLine: n + 1, text: newLines[n] });
    }
  };
  for (const [a, b] of commonLines(oldLines.slice(start, oldEnd), newLines.slice(start, newEnd), maxEdits)) {
    changeTo(start + a, start + b);
    context(o++, n++);
  }
  changeTo(oldEnd, newEnd);
  while (o < oldLines.length) {
    context(o++, n++);
  }
  return {
    rows,
    added: rows.filter((r) => r.kind === 'add').length,
    deleted: rows.filter((r) => r.kind === 'delete').length,
  };
}

/** Index pairs of a longest common subsequence, in order; none when the texts differ by more than maxEdits. */
function commonLines(a: readonly string[], b: readonly string[], maxEdits: number): Array<[number, number]> {
  if (!a.length || !b.length) {
    return [];
  }
  const limit = Math.min(a.length + b.length, maxEdits);
  const v = new Int32Array(2 * limit + 3);
  const mid = limit + 1;
  /** For each number of edits d, the furthest x on diagonals -d..d before that step. */
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= limit && found < 0; d++) {
    trace.push(v.slice(mid - d - 1, mid + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[mid + k - 1] < v[mid + k + 1]) ? v[mid + k + 1] : v[mid + k - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) {
        x++;
      }
      v[mid + k] = x;
      if (x >= a.length && x - k >= b.length) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) {
    return [];
  }
  const pairs: Array<[number, number]> = [];
  let x = a.length;
  let y = b.length;
  for (let d = found; d >= 0; d--) {
    const before = trace[d];
    const at = (k: number) => before[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : at(prevK);
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      pairs.push([--x, --y]);
    }
    x = prevX;
    y = prevY;
  }
  return pairs.reverse();
}

/**
 * The parts of a diff worth showing: each change with some unchanged lines
 * around it, plus any row `keep` asks for (lines with comments).
 */
export function diffHunks(rows: readonly DiffRow[], keep: (row: DiffRow) => boolean = () => false, around = 3): DiffRow[][] {
  const hunks: DiffRow[][] = [];
  let shownTo = 0;
  let last = -1;
  rows.forEach((row, i) => {
    if (row.kind === 'context' && !keep(row)) {
      return;
    }
    const from = Math.max(shownTo, i - around);
    const to = Math.min(rows.length, i + around + 1);
    if (last < 0 || from > shownTo) {
      hunks.push([]);
      last++;
    }
    hunks[last].push(...rows.slice(from, to));
    shownTo = Math.max(shownTo, to);
  });
  return hunks;
}

/** Rows for a side-by-side view: runs of deleted and added lines are put next to each other. */
export function sideBySide(rows: readonly DiffRow[]): Array<{ left?: DiffRow; right?: DiffRow }> {
  const out: Array<{ left?: DiffRow; right?: DiffRow }> = [];
  let deleted: DiffRow[] = [];
  let added: DiffRow[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(deleted.length, added.length); i++) {
      out.push({ left: deleted[i], right: added[i] });
    }
    deleted = [];
    added = [];
  };
  for (const row of rows) {
    if (row.kind === 'delete') {
      if (added.length) {
        flush();
      }
      deleted.push(row);
    } else if (row.kind === 'add') {
      added.push(row);
    } else {
      flush();
      out.push({ left: row, right: row });
    }
  }
  flush();
  return out;
}

// -------------------------------------------------------------------- tree

export interface FileTreeFolder<T> {
  /** Folder name, or several joined with "/" when they contain nothing but each other. */
  name: string;
  path: string;
  folders: Array<FileTreeFolder<T>>;
  files: Array<{ name: string; path: string; value: T }>;
}

/** Groups files by folder. Folders come before files, both by name. */
export function fileTree<T>(files: readonly T[], pathOf: (file: T) => string): FileTreeFolder<T> {
  const root: FileTreeFolder<T> = { name: '', path: '', folders: [], files: [] };
  for (const value of files) {
    const path = pathOf(value);
    const parts = path.split('/').filter(Boolean);
    const name = parts.pop() ?? path;
    let folder = root;
    for (const part of parts) {
      let next = folder.folders.find((f) => f.name === part);
      if (!next) {
        next = { name: part, path: `${folder.path}/${part}`, folders: [], files: [] };
        folder.folders.push(next);
      }
      folder = next;
    }
    folder.files.push({ name, path, value });
  }
  const tidy = (folder: FileTreeFolder<T>): FileTreeFolder<T> => {
    const folders = folder.folders.map((child) => {
      let f = child;
      while (f.files.length === 0 && f.folders.length === 1) {
        const only = f.folders[0];
        f = { ...only, name: `${f.name}/${only.name}` };
      }
      return tidy(f);
    });
    return {
      ...folder,
      folders: folders.sort((a, b) => a.name.localeCompare(b.name)),
      files: folder.files.slice().sort((a, b) => a.name.localeCompare(b.name)),
    };
  };
  return tidy(root);
}

/** Files in the order the tree shows them. */
export function treeOrder<T>(folder: FileTreeFolder<T>): T[] {
  return [...folder.folders.flatMap(treeOrder), ...folder.files.map((f) => f.value)];
}
