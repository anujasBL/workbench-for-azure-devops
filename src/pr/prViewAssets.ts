/** Styles and page script for the pull request page (see prView.ts). */

const BORDER = 'var(--vscode-widget-border, var(--vscode-panel-border))';

export const PR_VIEW_CSS = `
[hidden] { display: none !important; }
.small { font-size: 0.85em; }
.actions { display: flex; align-items: center; gap: 8px; margin-left: auto; flex: none; }

/* menus */
.menu-host { position: relative; display: inline-flex; }
.split > button:first-child { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.split > .split-arrow { border-top-left-radius: 0; border-bottom-left-radius: 0; padding: 4px 6px; border-left: 1px solid color-mix(in srgb, currentColor 30%, transparent); }
.split-arrow .icon { width: 12px; height: 12px; }
.icon-only { padding: 5px 7px; }
.menu { position: absolute; top: calc(100% + 4px); z-index: 10; min-width: 190px; max-width: 420px; max-height: 60vh; box-sizing: border-box; overflow-y: auto; padding: 4px; border-radius: var(--ado-card-radius);
  color: var(--vscode-menu-foreground, var(--vscode-foreground)); background: var(--vscode-menu-background, var(--vscode-editorWidget-background));
  border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, transparent)); box-shadow: 0 4px 14px rgba(0,0,0,0.3); }
.menu.right { right: 0; } .menu.left { left: 0; }
.menu button { display: flex; width: 100%; gap: 10px; padding: 5px 10px; text-align: left; white-space: nowrap; color: inherit; background: none; border: none; border-radius: var(--ado-radius); }
.menu button:hover:not(:disabled), .menu button:focus { color: var(--vscode-menu-selectionForeground, inherit); background: var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground)); outline: none; }
.menu button[aria-checked="true"] { font-weight: 600; }
.menu-sep { height: 1px; margin: 4px 6px; background: var(--vscode-menu-separatorBackground, ${BORDER}); }
.vote-mark { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; border-radius: 50%; background: var(--tone); color: #fff; }
.vote-mark .icon { width: 10px; height: 10px; }
.vote-now { display: inline-flex; color: var(--tone); }

/* tabs */
.pr-tabs { position: sticky; top: 0; z-index: 4; background: var(--vscode-editor-background); margin: 0 0 12px; }
.tab .badge { margin-left: 2px; }

/* files */
.files-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-bottom: 12px; }
#file-filter { width: 190px; box-sizing: border-box; padding: 4px 8px; font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, ${BORDER}); border-radius: 2px; }
#file-filter:focus { outline: 1px solid var(--vscode-focusBorder); }
.scope-note { flex: 0 1 auto; }
.segmented { display: inline-flex; margin-left: auto; }
.segmented button { background: none; color: var(--vscode-foreground); border: 1px solid ${BORDER}; }
.segmented button:first-child { border-radius: 2px 0 0 2px; } .segmented button:last-child { border-radius: 0 2px 2px 0; border-left: none; }
.segmented button[aria-pressed="true"] { color: var(--vscode-inputOption-activeForeground, var(--vscode-foreground)); background: var(--vscode-inputOption-activeBackground, var(--vscode-button-secondaryBackground)); box-shadow: inset 0 0 0 1px var(--vscode-inputOption-activeBorder, var(--vscode-focusBorder)); }
.files-layout { display: grid; grid-template-columns: 260px minmax(0, 1fr); gap: 16px; align-items: start; }
.tree { position: sticky; top: 44px; max-height: calc(100vh - 56px); overflow: auto; font-size: 0.95em; }
.tree-root { font-weight: 600; padding: 2px 4px 6px; }
.dir > summary, .tree-file { display: flex; align-items: center; gap: 6px; width: 100%; box-sizing: border-box; padding: 3px 4px; border-radius: var(--ado-radius); cursor: pointer; }
.dir > summary { list-style: none; } .dir > summary::-webkit-details-marker { display: none; }
.dir > summary > .icon { width: 12px; height: 12px; transform: rotate(-90deg); } .dir[open] > summary > .icon { transform: none; }
.folder-icon { display: inline-flex; color: #dcb67a; }
.dir-body { padding-left: 14px; }
.tree-file { padding-left: 22px; color: inherit; background: none; border: none; text-align: left; } .tree-file > .icon { opacity: 0.7; }
.tree-file:hover:not(:disabled), .dir > summary:hover { background: var(--vscode-list-hoverBackground); }
.tree-file.active { background: var(--vscode-list-inactiveSelectionBackground); }
.letter { margin-left: auto; font-size: 0.85em; font-weight: 600; } .badge.comments + .letter { margin-left: 0; }
.l-add, .k-add { --change: var(--vscode-gitDecoration-addedResourceForeground, #587c0c); } .l-delete, .k-delete { --change: var(--vscode-gitDecoration-deletedResourceForeground, #ad0707); }
.l-rename, .k-rename { --change: var(--vscode-gitDecoration-renamedResourceForeground, #007100); } .l-edit, .k-edit { --change: var(--vscode-gitDecoration-modifiedResourceForeground, #895503); }
.letter { color: var(--change); }
.kind { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 3px; font-family: var(--vscode-editor-font-family); font-size: 0.8em; font-weight: 700; color: var(--vscode-editor-background); background: var(--change); flex: none; }
.badge.comments { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; } .badge.comments .icon { width: 11px; height: 11px; }
.card.file { padding: 0; scroll-margin-top: 44px; }
.file-head { display: flex; align-items: center; gap: 10px; padding: 8px 12px; }
.file-head > button { flex: none; }
.file-title { flex: 1; min-width: 0; line-height: 1.35; } .file-line { display: flex; align-items: center; gap: 8px; } .file-line .badge.comments { margin-left: 0; }
.file-name { font-weight: 600; }
.count { font-size: 0.9em; } .count:empty { display: none; } .count.added { color: var(--ado-succeeded); } .count.deleted { color: var(--ado-failed); }
.file-toggle { background: none; border: none; padding: 4px; color: inherit; } .file-toggle[aria-expanded="false"] .icon { transform: rotate(-90deg); }
.diff { border-top: 1px solid ${BORDER}; }
.diff-note { margin: 0; padding: 12px 14px; }
.diff-scroll { overflow-x: auto; padding: 6px 0; }
.code-table { border-collapse: collapse; width: 100%; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size, 12px); line-height: 1.45; }
.code-table td { padding: 0 6px; vertical-align: top; }
.code-table .ln { width: 1%; min-width: 28px; text-align: right; color: var(--vscode-editorLineNumber-foreground); user-select: none; }
.code-table .sign { width: 1%; user-select: none; }
.code-table .code { white-space: pre; tab-size: 4; }
.code-table.split { table-layout: fixed; } .code-table.split .code { white-space: pre-wrap; overflow-wrap: anywhere; } .code-table.split .w-ln { width: 52px; } .code-table.split .ln { width: auto; }
.code-table .add { background: var(--vscode-diffEditor-insertedLineBackground, rgba(46,160,67,0.18)); }
.code-table .delete { background: var(--vscode-diffEditor-removedLineBackground, rgba(248,81,73,0.18)); }
.code-table .none { background: color-mix(in srgb, var(--vscode-editor-foreground) 4%, transparent); }
.code-table .gap td { height: 14px; background: linear-gradient(${BORDER}, ${BORDER}) center / 100% 1px no-repeat; }
.inline-threads { position: sticky; left: 0; box-sizing: border-box; max-width: 760px; padding: 8px 12px 0; font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); line-height: 1.5; }
.resolved-thread { margin-bottom: 10px; } .resolved-thread > summary { cursor: pointer; color: var(--vscode-descriptionForeground); } .resolved-thread > .thread { margin-top: 6px; }

/* commits */
.day { margin: 16px 0 8px; }
.commits { padding: 4px; }
.commit { display: flex; width: 100%; gap: 12px; padding: 8px 10px; text-align: left; color: inherit; background: none; border: none; border-radius: var(--ado-radius); }
.commit:hover:not(:disabled) { background: var(--vscode-list-hoverBackground); }
.commit-text { display: flex; flex-direction: column; min-width: 0; flex: 1; } .commit-subject { font-weight: 600; }

@media (max-width: 700px) {
  .files-layout { grid-template-columns: minmax(0, 1fr); }
  .tree { position: static; max-height: 220px; }
}
`;

/** Runs in the page, after WEBVIEW_COMMON_SCRIPT. */
export const PR_VIEW_SCRIPT = `
state.tab = state.tab || 'overview';
state.view = state.view || 'inline';
state.closed = state.closed || {};
state.scroll = state.scroll || {};
let seq = Number(document.body.dataset.seq);
const root = document.getElementById('root');
const all = (selector, from) => [...(from || root).querySelectorAll(selector)];

// ---- menus
function closeMenus() {
  all('.menu:not([hidden])').forEach((m) => {
    m.hidden = true;
    all('[data-menu]', m.parentElement).forEach((b) => b.setAttribute('aria-expanded', 'false'));
  });
}
function openMenu(button) {
  const menu = button.parentElement.querySelector('.menu');
  const wasOpen = !menu.hidden;
  closeMenus();
  if (wasOpen) { return; }
  menu.hidden = false;
  button.setAttribute('aria-expanded', 'true');
  const first = menu.querySelector('button:not(:disabled)');
  if (first) { first.focus(); }
}
document.addEventListener('keydown', (ev) => {
  const menu = root.querySelector('.menu:not([hidden])');
  if (!menu) { return; }
  const items = all('button:not(:disabled)', menu);
  const i = items.indexOf(document.activeElement);
  const go = { ArrowDown: (i + 1) % items.length, ArrowUp: (i - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[ev.key];
  if (go !== undefined) { ev.preventDefault(); items[go].focus(); }
  if (ev.key === 'Escape' || ev.key === 'Tab') {
    const opener = menu.parentElement.querySelector('[data-menu]');
    closeMenus();
    if (ev.key === 'Escape') { opener.focus(); }
  }
});

// ---- tabs
function showTab() {
  all('.tab').forEach((t) => {
    const on = t.dataset.tab === state.tab;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  all('.tab-page').forEach((p) => { p.hidden = p.dataset.page !== state.tab; });
}
function goToTab(tab) {
  if (tab === state.tab) { return; }
  state.scroll[state.tab] = window.scrollY;
  state.tab = tab;
  saveDrafts();
  showTab();
  window.scrollTo(0, state.scroll[tab] || 0);
}

// ---- files: each diff is asked for when its card comes near the screen
const key = (kind, path) => kind + ':' + path;
const near = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { loadDiff(e.target); } }), { rootMargin: '500px 0px' });
function loadDiff(card) {
  if (card.dataset.asked || state.closed[key('file', card.dataset.path)]) { return; }
  card.dataset.asked = '1';
  vscode.postMessage({ type: 'diff', path: card.dataset.path, view: state.view, seq });
}
function watch(card) { near.unobserve(card); near.observe(card); }
function showFileState(card) {
  const closed = !!state.closed[key('file', card.dataset.path)];
  card.querySelector('.diff').hidden = closed;
  card.querySelector('[data-toggle]').setAttribute('aria-expanded', String(!closed));
}
function showCounts(card, added, deleted) {
  card.dataset.added = added;
  card.dataset.deleted = deleted;
  card.querySelector('.count.added').textContent = Number(added) ? '+' + added : '';
  card.querySelector('.count.deleted').textContent = Number(deleted) ? '−' + deleted : '';
}
function applyFilter() {
  const count = document.getElementById('file-count');
  if (!count) { return; }
  const text = (state.filter || '').trim().toLowerCase();
  const match = (path) => path.toLowerCase().includes(text);
  let shown = 0;
  all('.file').forEach((c) => { c.hidden = !match(c.dataset.path); if (!c.hidden) { shown++; } });
  all('.tree-file').forEach((b) => { b.hidden = !match(b.dataset.goto); });
  all('.dir').forEach((d) => {
    d.hidden = !all('.tree-file', d).some((b) => !b.hidden);
    d.open = text ? true : !state.closed[key('dir', d.dataset.dir)];
  });
  const total = Number(count.dataset.total);
  const files = total + ' changed file' + (total === 1 ? '' : 's');
  count.textContent = text ? shown + ' of ' + files : files;
  const none = root.querySelector('.no-match');
  if (none) { none.hidden = shown > 0; }
}
function showView() { all('[data-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === state.view))); }

/** Applies the remembered state to a page that was just put in place. */
function apply() {
  showTab();
  const box = document.getElementById('file-filter');
  if (box) { box.value = state.filter || ''; }
  applyFilter();
  showView();
  all('.file').forEach((c) => { showFileState(c); watch(c); });
  showDrafts(root);
}

/** Runs a change to the page and puts the cursor back where it was. */
function keepFocus(change) {
  const before = document.activeElement;
  const id = before && before.id;
  const at = id && 'selectionStart' in before ? before.selectionStart : undefined;
  change();
  const after = id && document.activeElement !== before && document.getElementById(id);
  if (after && trusted(after)) {
    after.focus({ preventScroll: true });
    if (typeof at === 'number') { after.setSelectionRange(at, at); }
  }
}

/** Replaces the page, keeping the scroll position and the diffs already on screen. */
function replacePage(html) {
  const shownScope = () => { const f = root.querySelector('[data-page=files]'); return f ? f.dataset.shown : undefined; };
  const y = window.scrollY;
  const tree = document.getElementById('tree');
  const treeY = tree ? tree.scrollTop : 0;
  const scope = shownScope();
  const old = new Map(all('.file').filter((c) => c.dataset.added !== undefined).map((c) => [c.dataset.path, c]));
  near.disconnect();
  keepFocus(() => {
    root.innerHTML = html;
    if (scope === shownScope()) {
      // Shown until the diff is loaded again, so the page does not jump.
      all('.file').forEach((c) => {
        const before = old.get(c.dataset.path);
        if (before) {
          c.querySelector('.diff').innerHTML = before.querySelector('.diff').innerHTML;
          showCounts(c, before.dataset.added, before.dataset.deleted);
        }
      });
    }
    apply();
  });
  window.scrollTo(0, scope === shownScope() ? y : 0);
  const next = document.getElementById('tree');
  if (next) { next.scrollTop = treeY; }
}

document.addEventListener('input', (ev) => {
  if (ev.target.id === 'file-filter' && trusted(ev.target)) { state.filter = ev.target.value; saveDrafts(); applyFilter(); }
});
document.addEventListener('toggle', (ev) => {
  const dir = ev.target;
  if (dir.matches('.dir') && trusted(dir) && !(state.filter || '').trim()) {
    if (dir.open) { delete state.closed[key('dir', dir.dataset.dir)]; } else { state.closed[key('dir', dir.dataset.dir)] = 1; }
    saveDrafts();
  }
}, true);
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('button, a');
  if (!el || !trusted(el) || el.disabled) { closeMenus(); return; }
  const d = el.dataset;
  if ('menu' in d) { openMenu(el); return; }
  closeMenus();
  if (d.tab) {
    ev.preventDefault();
    goToTab(d.tab);
  } else if (d.view) {
    if (state.view !== d.view) {
      state.view = d.view;
      saveDrafts();
      showView();
      all('.file').forEach((c) => { delete c.dataset.asked; watch(c); });
    }
  } else if (d.scope !== undefined) {
    goToTab('files');
    vscode.postMessage({ type: 'scope', commit: d.scope });
  } else if ('toggle' in d) {
    const card = el.closest('.file');
    const k = key('file', card.dataset.path);
    if (state.closed[k]) { delete state.closed[k]; } else { state.closed[k] = 1; }
    saveDrafts();
    showFileState(card);
    watch(card);
  } else if (d.goto !== undefined) {
    all('.tree-file').forEach((b) => b.classList.toggle('active', b === el));
    const card = all('.file').find((c) => c.dataset.path === d.goto);
    if (card) {
      delete state.closed[key('file', d.goto)];
      saveDrafts();
      showFileState(card);
      loadDiff(card);
      card.scrollIntoView({ block: 'start' });
    }
  }
});
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m) { return; }
  if (m.type === 'render' && typeof m.html === 'string') {
    seq = m.seq;
    replacePage(m.html);
  } else if (m.type === 'diff' && m.seq === seq && m.view === state.view) {
    const card = all('.file').find((c) => c.dataset.path === m.path);
    if (card) {
      keepFocus(() => {
        card.querySelector('.diff').innerHTML = m.html;
        showCounts(card, m.added, m.deleted);
        showDrafts(card);
      });
    }
  }
});
apply();
vscode.postMessage({ type: 'ready', seq });
`;
