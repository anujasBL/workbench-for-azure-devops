import * as vscode from 'vscode';
import { GitCommit, PullRequestThread, Vote } from '../api/types';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { PR_TONE, prTone, stateCategory, stateKey, threadStatusKey, voteKey, workItemTypeKey } from '../util/adoTheme';
import { log } from '../util/log';
import { escapeHtml, nonce, sanitizeHtml, WEBVIEW_COMMON_SCRIPT } from '../util/html';
import { avatar, BASE_CSS, branchChip, ICONS, pill, stateLabel } from '../util/webviewStyle';
import { identityNames } from './prComments';
import {
  isDiscussionThread,
  isResolved,
  resolveMentions,
  rootCommentId,
  shortRef,
  threadLocation,
  threadStatusLabel,
  visibleComments,
  voteLabel,
  VOTES,
} from './prModel';
import { PrActions } from './prActions';
import { PrContentProvider } from './prContentProvider';
import { CHECK_STATE, checksHeadline, completionBlockers, PolicyCheck, summarizeChecks } from './policyModel';
import { DiffScope, PrService, PrSession } from './prSession';
import { actionButtons, commitsPage, diffNote, DiffThread, DiffView, fileDiff, FileDiff, filesPage, VOTE_ICON } from './prView';
import { PR_VIEW_CSS, PR_VIEW_SCRIPT } from './prViewAssets';
import { field } from '../workitems/workItemModel';

type Message =
  | { type: 'vote'; vote: Vote }
  | { type: 'checkout' | 'complete' | 'draft' | 'publish' | 'abandon' | 'reactivate' | 'browser' | 'refresh' }
  | { type: 'ready'; seq: number }
  | { type: 'diff'; path: string; view: DiffView; seq: number }
  | { type: 'scope'; commit: string }
  | { type: 'openFile'; path: string }
  | { type: 'openWorkItem'; id: number }
  | { type: 'openBuild'; id: number }
  | { type: 'reply'; threadId: number; text: string }
  | { type: 'comment'; text: string }
  | { type: 'setThreadStatus'; threadId: number; status: 'fixed' | 'active' };

interface Entry {
  panel: vscode.WebviewPanel;
  /** What the page shows, and a number that goes up each time it changes. */
  body: string;
  seq: number;
  /** The page's script is running, so updates can be posted to it. */
  ready: boolean;
  /** The commit chosen in the Files tab; undefined for all changes. */
  scope?: DiffScope;
  scopeSeq: number;
  commits?: GitCommit[];
  commitsError?: string;
  /** Source commit the list of commits was loaded for. */
  commitsFor?: string;
}

/**
 * Webview laid out like a pull request in Azure DevOps: an Overview tab
 * (checks, description, reviewers, work items, discussion), a Files tab with a
 * tree and the diffs, and a Commits tab. A webview is used here because the
 * description is Markdown/HTML that native views cannot render.
 */
export class PrOverviewManager implements vscode.Disposable {
  private readonly panels = new Map<number, Entry>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly connections: ConnectionManager,
    private readonly prs: PrService,
    private readonly actions: PrActions,
    private readonly content: PrContentProvider,
  ) {
    this.disposables.push(
      prs.onDidUpdate((s) => {
        const entry = this.panels.get(s.pr.pullRequestId);
        if (entry) {
          void this.render(entry, s);
        }
      }),
      connections.onDidChange(() => {
        [...this.panels.values()].forEach((e) => e.panel.dispose());
        this.panels.clear();
      }),
    );
  }

  dispose(): void {
    [...this.panels.values()].forEach((e) => e.panel.dispose());
    this.disposables.forEach((d) => d.dispose());
  }

  async open(prId: number): Promise<void> {
    let entry = this.panels.get(prId);
    if (entry) {
      entry.panel.reveal();
    } else {
      const panel = vscode.window.createWebviewPanel('adoWorkbench.prOverview', `PR #${prId}`, vscode.ViewColumn.Active, {
        enableScripts: true,
        enableCommandUris: false,
        localResourceRoots: [],
        retainContextWhenHidden: false,
      });
      const created: Entry = { panel, body: '', seq: 0, ready: false, scopeSeq: 0 };
      entry = created;
      this.panels.set(prId, created);
      panel.onDidDispose(() => {
        if (this.panels.get(prId) === created) {
          this.panels.delete(prId);
        }
      });
      panel.onDidChangeViewState(() => {
        if (!panel.visible && created.ready) {
          // A hidden webview is rebuilt from its html when shown again, so leave the latest page there.
          created.ready = false;
          panel.webview.html = shell(panel.webview, created.body, created.seq);
        }
      });
      panel.webview.onDidReceiveMessage(async (m: Message) => {
        try {
          await this.onMessage(prId, m);
        } catch (e) {
          showError('The action failed', e);
        }
      });
      this.show(created, '<p class="muted">Loading pull request…</p>');
    }
    try {
      const session = await this.prs.load(prId);
      await this.render(entry, session);
    } catch (e) {
      if (this.isOpen(entry)) {
        this.show(entry, `<p class="error">Could not load pull request #${prId}.</p>`);
      }
      showError(`Could not load pull request #${prId}`, e);
    }
  }

  private isOpen(entry: Entry): boolean {
    return [...this.panels.values()].includes(entry);
  }

  private async onMessage(prId: number, m: Message): Promise<void> {
    const conn = this.connections.connection;
    const session = this.prs.get(prId);
    const entry = this.panels.get(prId);
    switch (m.type) {
      case 'ready':
        if (entry) {
          entry.ready = true;
          if (m.seq !== entry.seq) {
            // The page was rebuilt from older html, for example after moving to another editor group.
            void entry.panel.webview.postMessage({ type: 'render', html: entry.body, seq: entry.seq });
          }
        }
        return;
      case 'diff':
        if (entry && session) {
          await this.sendDiff(entry, session, m);
        }
        return;
      case 'scope':
        if (entry && session && typeof m.commit === 'string') {
          await this.setScope(entry, session, m.commit);
        }
        return;
      case 'draft':
        return this.actions.markAsDraft(prId);
      case 'publish':
        return this.actions.publish(prId);
      case 'abandon':
        return this.actions.abandon(prId);
      case 'reactivate':
        return this.actions.reactivate(prId);
      case 'vote':
        if (!VOTES.some((v) => v.vote === m.vote)) {
          return;
        }
        return this.actions.vote(prId, m.vote);
      case 'checkout':
        return this.actions.checkout(prId);
      case 'complete':
        return this.actions.complete(prId);
      case 'browser':
        return this.actions.openInBrowser(prId);
      case 'refresh':
        if (entry?.commitsError) {
          entry.commitsFor = undefined; // try the list of commits again
        }
        try {
          await this.prs.load(prId, true);
        } catch (e) {
          showError('Could not refresh the pull request', e);
        }
        return;
      case 'openFile':
        if (typeof m.path === 'string') {
          await this.prs.openDiff(prId, m.path, entry?.scope);
        }
        return;
      case 'openBuild':
        if (conn && Number.isSafeInteger(m.id) && m.id > 0) {
          const url = `${conn.remote.orgUrl}/${encodeURIComponent(conn.repo.project.name)}/_build/results?buildId=${m.id}`;
          await vscode.env.openExternal(vscode.Uri.parse(url));
        }
        return;
      case 'openWorkItem': {
        const commands = await vscode.commands.getCommands(true);
        if (commands.includes('adoWorkbench.workItems.open')) {
          await vscode.commands.executeCommand('adoWorkbench.workItems.open', m.id);
        } else if (conn) {
          const url = `${conn.remote.orgUrl}/${encodeURIComponent(conn.repo.project.name)}/_workitems/edit/${m.id}`;
          await vscode.env.openExternal(vscode.Uri.parse(url));
        }
        return;
      }
    }
    if (!conn || !session) {
      return;
    }
    const draftId = m.type === 'reply' ? `reply-${m.threadId}` : m.type === 'comment' ? 'new-comment' : undefined;
    try {
      if (m.type === 'reply') {
        const t = session.threads.find((x) => x.id === m.threadId);
        if (!t || typeof m.text !== 'string' || !m.text.trim()) {
          return;
        }
        await conn.client.replyToThread(session.repoId, prId, m.threadId, m.text.trim(), rootCommentId(t));
      } else if (m.type === 'comment') {
        if (typeof m.text !== 'string' || !m.text.trim()) {
          return;
        }
        await conn.client.createThread(session.repoId, prId, { content: m.text.trim() });
      } else if (m.type === 'setThreadStatus') {
        if ((m.status !== 'fixed' && m.status !== 'active') || !session.threads.some((t) => t.id === m.threadId)) {
          return;
        }
        await conn.client.setThreadStatus(session.repoId, prId, m.threadId, m.status);
      } else {
        return;
      }
    } catch (e) {
      // Give the text back so nothing the user typed is lost.
      if (draftId && 'text' in m) {
        void entry?.panel.webview.postMessage({ type: 'restoreDraft', id: draftId, text: m.text });
      }
      showError('Could not update the discussion', e);
      return;
    }
    try {
      await this.prs.refreshThreads(prId);
    } catch (e) {
      showError('Could not refresh the discussion', e);
    }
  }

  private async render(entry: Entry, s: PrSession): Promise<void> {
    if (!this.isOpen(entry)) {
      return;
    }
    const { panel } = entry;
    void this.loadCommits(entry, s);
    const pr = s.pr;
    const me = this.connections.connection?.user.id;
    const names = identityNames(s);
    panel.title = `PR #${pr.pullRequestId}: ${pr.title}`;

    const description = await renderMarkdown(resolveMentions(pr.description ?? '', names));
    const tone = PR_TONE[prTone(pr)];
    const status = pr.isDraft && pr.status === 'active' ? 'Draft' : capitalize(pr.status);
    const statusTone = pr.status === 'completed' ? 'succeeded' : pr.status === 'active' && !pr.isDraft ? 'running' : 'neutral';
    const canAct = pr.status === 'active';
    const myVote = pr.reviewers.find((r) => r.id === me)?.vote ?? 0;

    const reviewers = pr.reviewers.length
      ? pr.reviewers
          .slice()
          .sort((a, b) => Number(!!b.isRequired) - Number(!!a.isRequired) || a.displayName.localeCompare(b.displayName))
          .map((r) => {
            const badge = r.vote !== 0 ? { voteTone: voteKey(r.vote), voteIcon: VOTE_ICON[r.vote] } : {};
            return `<li>${avatar(r.displayName, badge)}<span class="reviewer"><span class="ellipsis">${escapeHtml(r.displayName)}${
              r.isContainer ? ' <span class="muted">(group)</span>' : ''
            }</span><span class="vote-text tone-${voteKey(r.vote)}">${escapeHtml(voteLabel(r.vote))}</span></span>${
              r.isRequired ? pill('Required', 'neutral') : ''
            }</li>`;
          })
          .join('')
      : '<li class="muted">No reviewers</li>';

    const workItems = s.workItems.length
      ? s.workItems
          .map((w) => {
            const type = field(w, 'System.WorkItemType') || 'Item';
            const state = field(w, 'System.State');
            return `<li class="wi-link tone-${workItemTypeKey(type)}"><div class="ellipsis"><a href="#" data-action="openWorkItem" data-id="${
              w.id
            }"><span class="wi-type">${escapeHtml(type)} ${w.id}</span></a> ${escapeHtml(field(w, 'System.Title'))}</div>${
              state ? `<div class="wi-state">${stateLabel(state, stateKey(stateCategory(state)))}</div>` : ''
            }</li>`;
          })
          .join('')
      : '<li class="muted">No linked work items</li>';

    const commentCounts = new Map<string, number>();
    for (const t of s.threads) {
      const loc = isDiscussionThread(t) ? threadLocation(t) : undefined;
      if (loc && !isResolved(t.status)) {
        commentCounts.set(loc.path, (commentCounts.get(loc.path) ?? 0) + 1);
      }
    }
    const checksCard = canAct ? renderChecks(pr, s.checks, s.checksError) : '';
    const headline = canAct ? checksHeadline(summarizeChecks(s.checks ?? []), completionBlockers(pr, s.checks)) : undefined;

    const generalThreads = s.threads.filter((t) => isDiscussionThread(t) && !threadLocation(t));
    const discussion = (await Promise.all(generalThreads.map((t) => renderThread(t, names, canAct)))).join('');
    if (!this.isOpen(entry) || (this.prs.get(pr.pullRequestId) ?? s) !== s) {
      return; // closed or reloaded while rendering
    }
    const scope = entry.scope;

    const commentsOnFiles = [...commentCounts.values()].reduce((a, b) => a + b, 0);
    const tab = (id: string, label: string, count?: number) =>
      `<button class="tab" role="tab" data-tab="${id}">${label}${count === undefined ? '' : ` <span class="badge">${count}</span>`}</button>`;

    const body = `
      <header class="page-header">
        <div class="title-row">
          ${pill(status, statusTone, true)}
          <h1>${escapeHtml(pr.title)} <span class="muted pr-id">#${pr.pullRequestId}</span></h1>
          ${actionButtons(pr, myVote)}
        </div>
        <div class="meta">
          <span class="person">${avatar(pr.createdBy.displayName, { small: true })}<strong>${escapeHtml(pr.createdBy.displayName)}</strong></span>
          <span class="muted">wants to merge</span> ${branchChip(shortRef(pr.sourceRefName))}
          <span class="muted">into</span> ${branchChip(shortRef(pr.targetRefName))}
          <span class="muted">· ${escapeHtml(new Date(pr.creationDate).toLocaleString())}</span>
        </div>
        <div class="meta">
          ${pill(tone.label, tone.key)}
          ${headline ? pill(headline.text, headline.key) : ''}
          ${pr.autoCompleteSetBy ? pill(`Auto-complete set by ${pr.autoCompleteSetBy.displayName}`, 'running') : ''}
        </div>
      </header>
      <nav class="tabs pr-tabs" role="tablist">${tab('overview', 'Overview')}${tab('files', 'Files', s.changes.length)}${tab('commits', 'Commits', entry.commits?.length)}</nav>
      <section class="tab-page" data-page="overview">
        <div class="layout">
          <main>
            ${checksCard}
            <section class="card"><h2>Description</h2><div class="description untrusted">${description || '<p class="muted">No description.</p>'}</div></section>
            <section class="card"><h2>Discussion</h2>${
              commentsOnFiles ? `<p class="muted"><a href="#" data-tab="files">${commentsOnFiles} active comment thread${commentsOnFiles === 1 ? '' : 's'} on files</a></p>` : ''
            }${discussion || '<p class="muted">No general comments.</p>'}
              ${
                canAct
                  ? `<div class="new-comment"><textarea id="new-comment" data-draft rows="3" placeholder="Add a comment (Markdown supported)"></textarea>
                     <button data-action="comment" data-restore class="primary">${ICONS.comment}Comment</button></div>`
                  : ''
              }
            </section>
          </main>
          <aside>
            <section class="card"><h2>Reviewers</h2><ul class="plain reviewers">${reviewers}</ul></section>
            <section class="card"><h2>Work items</h2><ul class="plain work-items">${workItems}</ul></section>
          </aside>
        </div>
      </section>
      <section class="tab-page" data-page="files" data-shown="${escapeHtml(scope?.headCommit ?? '')}" hidden>${filesPage({
        repoName: pr.repository.name,
        changes: (scope ?? s).changes,
        comments: scope ? new Map() : commentCounts,
        commit: scope?.commit,
        commits: entry.commits ?? [],
      })}</section>
      <section class="tab-page" data-page="commits" hidden>${commitsPage(entry.commits, entry.commitsError)}</section>`;
    this.show(entry, body);
  }

  /** The first page is set as html; later ones are posted, so scrolling and typed text survive. */
  private show(entry: Entry, body: string): void {
    entry.body = body;
    entry.seq++;
    if (entry.panel.visible && entry.ready) {
      void entry.panel.webview.postMessage({ type: 'render', html: body, seq: entry.seq });
    } else {
      entry.ready = false;
      entry.panel.webview.html = shell(entry.panel.webview, body, entry.seq);
    }
  }

  /** Commits are only needed by two of the tabs, so they are loaded after the page is shown. */
  private async loadCommits(entry: Entry, s: PrSession): Promise<void> {
    const conn = this.connections.connection;
    if (!conn || entry.commitsFor === s.headCommit) {
      return;
    }
    entry.commitsFor = s.headCommit;
    let commits: GitCommit[] | undefined;
    let error: string | undefined;
    try {
      commits = await conn.client.getPullRequestCommits(s.repoId, s.pr.pullRequestId);
    } catch (e) {
      log.warn(`Could not list the commits of PR ${s.pr.pullRequestId}: ${e instanceof Error ? e.message : String(e)}`);
      error = 'The commits could not be loaded. Use Refresh to try again.';
    }
    if (entry.commitsFor !== s.headCommit) {
      return; // new commits were pushed meanwhile
    }
    entry.commits = commits;
    entry.commitsError = error;
    await this.render(entry, this.prs.get(s.pr.pullRequestId) ?? s);
  }

  /** Shows all changes, or only those of one commit. */
  private async setScope(entry: Entry, s: PrSession, commitId: string): Promise<void> {
    const request = ++entry.scopeSeq;
    let scope: DiffScope | undefined;
    if (commitId) {
      if (!entry.commits?.some((c) => c.commitId === commitId)) {
        return;
      }
      try {
        scope = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Loading commit' }, () =>
          this.prs.commitScope(s.repoId, commitId),
        );
      } catch (e) {
        showError(`Could not load commit ${commitId.slice(0, 8)}`, e);
        return;
      }
    }
    if (request === entry.scopeSeq) {
      entry.scope = scope;
      await this.render(entry, this.prs.get(s.pr.pullRequestId) ?? s);
    }
  }

  private async sendDiff(entry: Entry, s: PrSession, m: { path: string; view: DiffView; seq: number }): Promise<void> {
    const scope = entry.scope;
    const change = (scope ?? s).changes.find((c) => c.item.path === m.path);
    if (!change || m.seq !== entry.seq) {
      return;
    }
    const view: DiffView = m.view === 'split' ? 'split' : 'inline';
    let diff: FileDiff;
    try {
      const { left, right } = this.prs.diffSides(scope ?? s, change);
      const [before, after, threads] = await Promise.all([
        this.content.read(s.repoId, left.path, left.commit),
        this.content.read(s.repoId, right.path, right.commit),
        scope ? [] : fileThreads(s, m.path),
      ]);
      diff = fileDiff(before, after, view, threads);
    } catch (e) {
      log.warn(`Could not show the changes in ${m.path}: ${e instanceof Error ? e.message : String(e)}`);
      diff = { html: diffNote('The changes could not be loaded. Use View to open them in an editor, or Refresh to try again.'), added: 0, deleted: 0 };
    }
    if (this.isOpen(entry)) {
      void entry.panel.webview.postMessage({ type: 'diff', path: m.path, view, seq: m.seq, ...diff });
    }
  }
}

/** Comments on one file. Resolved ones are folded up. */
async function fileThreads(s: PrSession, path: string): Promise<DiffThread[]> {
  const names = identityNames(s);
  const canAct = s.pr.status === 'active';
  const threads = s.threads.filter((t) => isDiscussionThread(t) && t.threadContext?.filePath === path);
  return Promise.all(
    threads.map(async (t) => {
      const at = threadLocation(t);
      const ctx = t.threadContext;
      const html = await renderThread(t, names, canAct);
      const author = visibleComments(t)[0].author.displayName;
      return {
        side: at?.side ?? 'right',
        line: at && (ctx?.rightFileStart || ctx?.leftFileStart) ? at.endLine + 1 : undefined,
        html: isResolved(t.status)
          ? `<details class="resolved-thread"><summary>${escapeHtml(`${threadStatusLabel(t.status)}: comment by ${author}`)}</summary>${html}</details>`
          : html,
      };
    }),
  );
}

/**
 * "Why can't I complete?": things that block completion that are not policies
 * (draft, conflicts, required reviewers), then every policy check.
 */
function renderChecks(pr: PrSession['pr'], checks: PolicyCheck[] | undefined, error: string | undefined): string {
  const blockers = completionBlockers(pr, checks);
  const headline = checksHeadline(summarizeChecks(checks ?? []), blockers);
  const other = completionBlockers(pr, checks, { includePolicies: false });
  const otherRows = other
    .map((reason) => `<li class="check"><span class="check-mark tone-warning">!</span><div class="check-text">${escapeHtml(reason)}</div></li>`)
    .join('');
  const checkRows = (checks ?? [])
    .map((c) => {
      const st = CHECK_STATE[c.state];
      const build = c.buildId ? ` · <a href="#" data-action="openBuild" data-id="${c.buildId}">View build</a>` : '';
      return `<li class="check"><span class="check-mark tone-${st.key}" title="${escapeHtml(st.label)}">${st.symbol}</span><div class="check-text"><div>${escapeHtml(
        c.name,
      )}</div><div class="muted small">${escapeHtml(c.detail)}${build}</div></div><span class="check-tags">${pill(st.label, st.key)}<span class="muted small">${
        c.required ? 'Required' : 'Optional'
      }</span></span></li>`;
    })
    .join('');
  const empty = !error && !checks?.length ? '<li class="muted">No branch policies apply to this pull request.</li>' : '';
  const errorRow = error ? `<li class="muted">${escapeHtml(error)}</li>` : '';
  return `<section class="card checks tone-${headline.key}"><h2>Checks ${pill(headline.text, headline.key)}</h2>
    <ul class="plain">${otherRows}${checkRows}${empty}${errorRow}</ul></section>`;
}

async function renderThread(t: PullRequestThread, names: ReadonlyMap<string, string>, canAct: boolean): Promise<string> {
  const resolved = isResolved(t.status);
  const comments = await Promise.all(
    visibleComments(t)
      .sort((a, b) => a.id - b.id)
      .map(async (c) => {
        const html = await renderMarkdown(resolveMentions(c.content ?? '', names));
        return `<div class="comment">${avatar(c.author.displayName)}<div><div class="author">${escapeHtml(c.author.displayName)}<span class="muted when">${escapeHtml(
          new Date(c.publishedDate).toLocaleString(),
        )}</span></div><div class="content untrusted">${html}</div></div></div>`;
      }),
  );
  const statusButton = canAct
    ? resolved
      ? `<button data-action="setThreadStatus" data-thread="${t.id}" data-status="active">Reactivate</button>`
      : `<button class="toned tone-succeeded" data-action="setThreadStatus" data-thread="${t.id}" data-status="fixed">${ICONS.check}Resolve</button>`
    : '';
  const reply = canAct
    ? `<div class="reply"><textarea rows="2" id="reply-${t.id}" data-draft placeholder="Write a reply"></textarea><button data-action="reply" data-restore data-thread="${t.id}" class="primary">Reply</button>${statusButton}</div>`
    : '';
  const key = threadStatusKey(t.status);
  return `<div class="thread tone-${key}${resolved ? ' resolved' : ''}"><div class="thread-status">${pill(threadStatusLabel(t.status), key)}</div>${comments.join(
    '',
  )}${reply}</div>`;
}

async function renderMarkdown(text: string): Promise<string> {
  if (!text.trim()) {
    return '';
  }
  try {
    const html = await vscode.commands.executeCommand<string>('markdown.api.render', text);
    if (typeof html === 'string') {
      return sanitizeHtml(html);
    }
  } catch {
    // markdown extension unavailable: fall through to plain text
  }
  return `<pre class="plain-text">${escapeHtml(text)}</pre>`;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function shell(webview: vscode.Webview, body: string, seq: number): string {
  const n = nonce();
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} https: data:`,
    `style-src 'nonce-${n}'`,
    `script-src 'nonce-${n}'`,
  ].join('; ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${n}">${CSS}</style></head>
<body data-seq="${seq}"><div id="root">${body}</div>
<script nonce="${n}">${SCRIPT}</script></body></html>`;
}

const CSS = `${BASE_CSS}${PR_VIEW_CSS}
body { max-width: none; } .tab-page[data-page="overview"], .tab-page[data-page="commits"] { max-width: 1200px; }
.card.checks { border-left: 3px solid var(--tone); }
.card.checks h2 { display: flex; align-items: center; gap: 10px; }
li.check { display: flex; align-items: flex-start; gap: 10px; padding: 6px 0; border-bottom: 1px solid var(--vscode-widget-border, transparent); }
li.check:last-child { border-bottom: none; }
.check-mark { flex: none; width: 20px; height: 20px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-weight: 700; color: #fff; background: var(--tone); font-size: 0.85em; }
.check-text { flex: 1; min-width: 0; }
.check-tags { display: flex; flex-direction: column; align-items: flex-end; gap: 2px; flex: none; }
.title-row { display: flex; align-items: flex-start; gap: 10px; flex-wrap: wrap; } .title-row > .pill { margin-top: 6px; }
.title-row h1 { flex: 1 1 320px; min-width: 0; font-size: 1.6em; font-weight: 600; line-height: 1.3; margin: 0; }
.pr-id { font-weight: normal; }
.meta { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.reviewers li { padding: 6px 0; } .reviewer { display: flex; flex-direction: column; min-width: 0; flex: 1; line-height: 1.3; }
.vote-text { font-size: 0.85em; color: var(--tone); }
.vote-text.tone-neutral { color: var(--vscode-descriptionForeground); }
.work-items li.wi-link { display: block; border-left: 4px solid var(--tone); padding: 4px 0 4px 10px; margin-bottom: 6px; border-radius: var(--ado-radius); background: color-mix(in srgb, var(--tone) 6%, transparent); }
.wi-type { font-weight: 600; } .wi-state { font-size: 0.85em; color: var(--vscode-descriptionForeground); }
.thread { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-left: 3px solid var(--tone); border-radius: var(--ado-card-radius); padding: 6px 12px 10px; margin-bottom: 12px; }
.thread.resolved { opacity: 0.8; } .thread-status { float: right; margin-top: 8px; }
.reply, .new-comment { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin-top: 8px; }
.reply textarea, .new-comment textarea { flex-basis: 100%; }
`;

const SCRIPT = `${WEBVIEW_COMMON_SCRIPT}${PR_VIEW_SCRIPT}
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  // Content from Azure DevOps lives in .untrusted and can never trigger actions.
  if (!el || el.disabled || !trusted(el)) { return; }
  ev.preventDefault();
  const action = el.dataset.action;
  switch (action) {
    case 'vote': vscode.postMessage({ type: 'vote', vote: Number(el.dataset.vote) }); break;
    case 'openFile': vscode.postMessage({ type: 'openFile', path: el.dataset.path }); break;
    case 'openWorkItem': vscode.postMessage({ type: 'openWorkItem', id: Number(el.dataset.id) }); break;
    case 'openBuild': vscode.postMessage({ type: 'openBuild', id: Number(el.dataset.id) }); break;
    case 'reply': {
      const id = 'reply-' + el.dataset.thread;
      const text = takeDraft(id);
      if (text) { el.disabled = true; vscode.postMessage({ type: 'reply', threadId: Number(el.dataset.thread), text }); }
      break;
    }
    case 'comment': {
      const text = takeDraft('new-comment');
      if (text) { el.disabled = true; vscode.postMessage({ type: 'comment', text }); }
      break;
    }
    case 'setThreadStatus': vscode.postMessage({ type: 'setThreadStatus', threadId: Number(el.dataset.thread), status: el.dataset.status }); break;
    case 'checkout': case 'complete': case 'draft': case 'publish': case 'abandon': case 'reactivate': case 'browser': case 'refresh': vscode.postMessage({ type: action }); break;
  }
});
`;
