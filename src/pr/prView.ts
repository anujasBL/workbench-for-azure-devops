/**
 * HTML for the pull request page that does not need VS Code: the action
 * buttons, the Files tab (tree and diffs) and the Commits tab. The styles and
 * page script are in prViewAssets.ts.
 */
import { GitCommit, GitPullRequest, GitPullRequestChange } from '../api/types';
import { voteKey } from '../util/adoTheme';
import { escapeHtml } from '../util/html';
import { avatar, ICONS } from '../util/webviewStyle';
import { DiffRow, diffHunks, diffLines, FileTreeFolder, fileTree, sideBySide, splitLines, treeOrder } from './diffModel';
import { changeKind, ChangeKind, DiffSide, voteLabel, VOTES } from './prModel';

export const VOTE_ICON: Record<number, string> = {
  10: ICONS.check,
  5: ICONS.checkAll,
  [-5]: ICONS.clock,
  [-10]: ICONS.close,
  0: ICONS.reset,
};

/** Same letters as the Source Control view. */
const CHANGE_LABEL: Record<ChangeKind, { letter: string; label: string }> = {
  add: { letter: 'A', label: 'Added' },
  edit: { letter: 'M', label: 'Modified' },
  delete: { letter: 'D', label: 'Deleted' },
  rename: { letter: 'R', label: 'Renamed' },
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

// ----------------------------------------------------------------- actions

interface MenuItem {
  html: string;
  /** Attributes of the button, such as data-action. Never put unescaped data here. */
  attrs: string;
  separated?: boolean;
  checked?: boolean;
}

const OPENS_MENU = 'data-menu aria-haspopup="menu" aria-expanded="false"';

function menu(label: string, items: MenuItem[], align: 'left' | 'right' = 'right'): string {
  return `<div class="menu ${align}" role="menu" aria-label="${escapeHtml(label)}" hidden>${items
    .map((i) => {
      const role = i.checked === undefined ? 'role="menuitem"' : `role="menuitemradio" aria-checked="${i.checked}"`;
      return `${i.separated ? '<div class="menu-sep" role="separator"></div>' : ''}<button ${role} tabindex="-1" ${i.attrs}>${i.html}</button>`;
    })
    .join('')}</div>`;
}

/** A button with a drop-down arrow, as in Azure DevOps. */
function splitButton(main: string, mainAttrs: string, label: string, items: MenuItem[], cls = ''): string {
  const name = escapeHtml(label);
  return `<div class="menu-host split"><button class="${cls}" ${mainAttrs}>${main}</button><button class="split-arrow ${cls}" ${OPENS_MENU} aria-label="${name}" title="${name}">${
    ICONS.chevron
  }</button>${menu(label, items)}</div>`;
}

const action = (name: string) => `data-action="${name}"`;

/**
 * The few buttons of a pull request: your vote, what happens to the pull
 * request next, and everything else behind one menu.
 */
export function actionButtons(pr: GitPullRequest, myVote: number): string {
  const active = pr.status === 'active';
  const buttons: string[] = [];
  if (active) {
    // Once you have voted the button shows your vote, and a click offers the others instead of voting again.
    const voted = myVote !== 0;
    buttons.push(
      splitButton(
        voted ? `<span class="vote-now tone-${voteKey(myVote)}">${VOTE_ICON[myVote] ?? ''}</span>${escapeHtml(voteLabel(myVote))}` : 'Approve',
        voted ? `${OPENS_MENU} title="Your vote"` : `${action('vote')} data-vote="10"`,
        'More votes',
        VOTES.map((v) => ({
          html: `<span class="vote-mark tone-${voteKey(v.vote)}">${VOTE_ICON[v.vote]}</span>${escapeHtml(v.label)}`,
          attrs: `${action('vote')} data-vote="${v.vote}"${v.vote === 0 && !voted ? ' disabled' : ''}`,
          separated: v.vote === 0,
          checked: voted && v.vote === myVote,
        })),
      ),
    );
    const abandon: MenuItem = { html: `${ICONS.trash}Abandon`, attrs: action('abandon') };
    const main: MenuItem = pr.isDraft
      ? { html: `${ICONS.play}Publish`, attrs: action('publish') }
      : { html: `${ICONS.merge}Complete`, attrs: action('complete') };
    const others = pr.isDraft ? [abandon] : [{ html: `${ICONS.edit}Mark as draft`, attrs: action('draft') }, abandon];
    buttons.push(splitButton(main.html, main.attrs, 'More ways to proceed', [main, ...others], 'primary'));
  } else if (pr.status === 'abandoned') {
    buttons.push(`<button class="primary" ${action('reactivate')}>Reactivate</button>`);
  }
  buttons.push(
    `<div class="menu-host"><button class="icon-only" ${OPENS_MENU} aria-label="More actions" title="More actions">${ICONS.more}</button>${menu('More actions', [
      ...(active ? [{ html: `${ICONS.branch}Check out branch`, attrs: action('checkout') }] : []),
      { html: `${ICONS.external}Open in browser`, attrs: action('browser') },
      { html: `${ICONS.refresh}Refresh`, attrs: action('refresh') },
    ])}</div>`,
  );
  return `<div class="actions">${buttons.join('')}</div>`;
}

// ------------------------------------------------------------------- files

export interface FilesPage {
  repoName: string;
  changes: GitPullRequestChange[];
  /** Active comment threads per file. */
  comments: ReadonlyMap<string, number>;
  /** The commit being shown; undefined for all changes. */
  commit?: GitCommit;
  /** Commits to choose from, once loaded. */
  commits: readonly GitCommit[];
}

const shortId = (commitId: string) => commitId.slice(0, 8);
const subject = (c: GitCommit) => (c.comment ?? '').split(/\r?\n/)[0].trim() || '(no message)';

function commentBadge(count: number | undefined): string {
  return count ? `<span class="badge comments" title="${plural(count, 'active comment thread')}">${ICONS.comment}${count}</span>` : '';
}

function treeHtml(folder: FileTreeFolder<GitPullRequestChange>, comments: ReadonlyMap<string, number>): string {
  const folders = folder.folders.map((f) => {
    const path = escapeHtml(f.path);
    return `<details class="dir" open data-dir="${path}"><summary title="${path}">${ICONS.chevron}<span class="folder-icon">${ICONS.folder}</span><span class="ellipsis">${escapeHtml(
      f.name,
    )}</span></summary><div class="dir-body">${treeHtml(f, comments)}</div></details>`;
  });
  const files = folder.files.map((f) => {
    const path = escapeHtml(f.path);
    const kind = changeKind(f.value);
    return `<button class="tree-file" data-goto="${path}" title="${path}">${ICONS.file}<span class="ellipsis">${escapeHtml(f.name)}</span>${commentBadge(
      comments.get(f.path),
    )}<span class="letter l-${kind}" title="${CHANGE_LABEL[kind].label}">${CHANGE_LABEL[kind].letter}</span></button>`;
  });
  return [...folders, ...files].join('');
}

function fileCard(change: GitPullRequestChange, comments: ReadonlyMap<string, number>): string {
  const path = escapeHtml(change.item.path);
  const name = escapeHtml(change.item.path.slice(change.item.path.lastIndexOf('/') + 1));
  const kind = changeKind(change);
  const moved = kind === 'rename' && change.originalPath && change.originalPath !== change.item.path;
  const where = moved ? `${escapeHtml(change.originalPath as string)} → ${path}` : path;
  return `<section class="card file" data-path="${path}">
    <header class="file-head">
      <button class="file-toggle" data-toggle aria-expanded="true" aria-label="Show or hide the changes in ${name}">${ICONS.chevron}</button>
      <span class="kind k-${kind}" title="${CHANGE_LABEL[kind].label}">${CHANGE_LABEL[kind].letter}</span>
      <div class="file-title">
        <div class="file-line"><span class="file-name ellipsis">${name}</span><span class="count added"></span><span class="count deleted"></span>${commentBadge(
          comments.get(change.item.path),
        )}</div>
        <div class="muted small ellipsis" title="${where}">${where}</div>
      </div>
      <button data-action="openFile" data-path="${path}" title="Open the full diff in an editor, where you can comment on any line">View</button>
    </header>
    <div class="diff"><p class="muted diff-note">Loading…</p></div>
  </section>`;
}

export function filesPage(page: FilesPage): string {
  const tree = fileTree(page.changes, (c) => c.item.path);
  const total = page.changes.length;
  const scopes: MenuItem[] = [
    { html: 'All Changes', attrs: 'data-scope=""', checked: !page.commit },
    ...page.commits.map((c, i) => ({
      html: `<code>${escapeHtml(shortId(c.commitId))}</code><span class="ellipsis">${escapeHtml(subject(c))}</span>`,
      attrs: `data-scope="${escapeHtml(c.commitId)}" title="${escapeHtml(subject(c))}"`,
      separated: i === 0,
      checked: c.commitId === page.commit?.commitId,
    })),
  ];
  const scope = page.commit ? `Commit ${escapeHtml(shortId(page.commit.commitId))}` : 'All Changes';
  const message = page.commit ? escapeHtml(subject(page.commit)) : '';
  const bar = `<div class="files-bar">
      <div class="menu-host"><button ${OPENS_MENU} title="Choose which changes to show">${scope}${ICONS.chevron}</button>${menu('Changes to show', scopes, 'left')}</div>
      <input id="file-filter" type="search" placeholder="Filter files" aria-label="Filter files by path">
      <span class="muted" id="file-count" data-total="${total}">${plural(total, 'changed file')}</span>
      ${message ? `<span class="muted ellipsis scope-note" title="${message}">${message}</span>` : ''}
      <div class="segmented" role="group" aria-label="Diff layout">
        <button data-view="inline">${ICONS.inline}Inline</button><button data-view="split">${ICONS.columns}Side-by-side</button>
      </div>
    </div>`;
  if (!total) {
    return `${bar}<p class="muted">No file changes.</p>`;
  }
  return `${bar}<div class="files-layout">
      <nav class="tree" id="tree" aria-label="Changed files"><div class="tree-root ellipsis">${escapeHtml(page.repoName)}</div>${treeHtml(tree, page.comments)}</nav>
      <div class="file-cards">${treeOrder(tree)
        .map((c) => fileCard(c, page.comments))
        .join('')}<p class="muted no-match" hidden>No files match the filter.</p></div>
    </div>`;
}

// ------------------------------------------------------------------- diffs

export type DiffView = 'inline' | 'split';

export interface DiffThread {
  side: DiffSide;
  /** 1-based; undefined for a comment on the whole file. */
  line?: number;
  html: string;
}

export interface FileDiff {
  html: string;
  added: number;
  deleted: number;
}

export interface FileContent {
  text: string;
  isBinary: boolean;
}

/** A page with more lines than this gets slow; the rest is left to the editor. */
const MAX_ROWS = 1500;
/** Minified files can have lines of a megabyte. */
const MAX_LINE = 2000;
const COLUMNS = 4;

const SIGN: Record<DiffRow['kind'], string> = { context: '', add: '+', delete: '−' };
const GAP = `<tr class="gap"><td colspan="${COLUMNS}"></td></tr>`;

export const diffNote = (text: string) => `<p class="muted diff-note">${escapeHtml(text)}</p>`;
const code = (text: string) => escapeHtml(text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text);
const threadList = (threads: readonly DiffThread[]) => (threads.length ? `<div class="inline-threads">${threads.map((t) => t.html).join('')}</div>` : '');
const isAt = (t: DiffThread, r: DiffRow) => t.line !== undefined && t.line === (t.side === 'left' ? r.oldLine : r.newLine);

/** The changed parts of a file with a few lines around them, and its comments under the lines they are on. */
export function fileDiff(before: FileContent, after: FileContent, view: DiffView, threads: readonly DiffThread[] = []): FileDiff {
  if (before.isBinary || after.isBinary) {
    return { html: threadList(threads) + diffNote('Binary file. The contents are not shown.'), added: 0, deleted: 0 };
  }
  const { rows, added, deleted } = diffLines(splitLines(before.text), splitLines(after.text));
  const placed = threads.filter((t) => rows.some((r) => isAt(t, r)));
  // Comments on the whole file, or on a line that is gone, go above the diff.
  const loose = threadList(threads.filter((t) => !placed.includes(t)));
  const hunks = diffHunks(rows, (r) => placed.some((t) => isAt(t, r)));
  if (!hunks.length) {
    const why = before.text === after.text ? 'The contents have not changed.' : 'Only line endings or the byte order mark changed.';
    return { html: loose + diffNote(why), added, deleted };
  }

  const threadRow = (...at: Array<DiffRow | undefined>) => {
    const here = threadList(placed.filter((t) => at.some((r) => r && isAt(t, r))));
    return here ? `<tr class="thread-row"><td colspan="${COLUMNS}">${here}</td></tr>` : '';
  };
  const body: string[] = [];
  let room = MAX_ROWS;
  let last: DiffRow | undefined;
  for (const hunk of hunks) {
    const shown = hunk.slice(0, room);
    if (!shown.length) {
      break;
    }
    room -= shown.length;
    if (shown[0] !== rows[0]) {
      body.push(GAP);
    }
    if (view === 'split') {
      for (const { left, right } of sideBySide(shown)) {
        body.push(`<tr>${splitCells(left, left?.oldLine)}${splitCells(right, right?.newLine)}</tr>`, threadRow(left, right));
      }
    } else {
      for (const r of shown) {
        body.push(
          `<tr class="${r.kind}"><td class="ln">${r.oldLine ?? ''}</td><td class="ln">${r.newLine ?? ''}</td><td class="sign">${SIGN[r.kind]}</td><td class="code">${code(r.text)}</td></tr>`,
          threadRow(r),
        );
      }
    }
    last = shown[shown.length - 1];
  }
  if (last !== rows[rows.length - 1]) {
    body.push(GAP);
  }
  const total = hunks.reduce((n, h) => n + h.length, 0);
  return {
    html: `${loose}<div class="diff-scroll"><table class="code-table ${view}">${
      view === 'split' ? '<colgroup><col class="w-ln"><col><col class="w-ln"><col></colgroup>' : ''
    }<tbody>${body.join('')}</tbody></table></div>${
      total > MAX_ROWS ? diffNote(`Large diff: the first ${MAX_ROWS} of ${total} lines are shown. Use View to see all of it.`) : ''
    }`,
    added,
    deleted,
  };
}

function splitCells(row: DiffRow | undefined, line: number | undefined): string {
  const cls = row?.kind ?? 'none';
  return `<td class="ln ${cls}">${line ?? ''}</td><td class="code ${cls}">${row ? code(row.text) : ''}</td>`;
}

// ----------------------------------------------------------------- commits

/** Commits grouped by day, in the order given. Choosing one shows its changes in the Files tab. */
export function commitsPage(commits: readonly GitCommit[] | undefined, error?: string): string {
  if (error) {
    return `<p class="error">${escapeHtml(error)}</p>`;
  }
  if (!commits) {
    return '<p class="muted">Loading commits…</p>';
  }
  if (!commits.length) {
    return '<p class="muted">No commits.</p>';
  }
  const days = new Map<string, string[]>();
  for (const c of commits) {
    const date = new Date(c.author?.date ?? '');
    const known = !Number.isNaN(date.getTime());
    const day = known ? date.toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }) : 'Unknown date';
    const time = known ? ` · ${date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : '';
    const author = c.author?.name ?? 'Unknown author';
    const row = `<button class="commit" data-scope="${escapeHtml(c.commitId)}" title="${escapeHtml(c.comment ?? '')}">${avatar(author)}<span class="commit-text"><span class="commit-subject ellipsis">${escapeHtml(
      subject(c),
    )}</span><span class="muted small">${escapeHtml(author + time)}</span></span><code>${escapeHtml(shortId(c.commitId))}</code></button>`;
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  return [...days].map(([day, rows]) => `<h2 class="day">${escapeHtml(day)}</h2><section class="card commits">${rows.join('')}</section>`).join('');
}
