import * as vscode from 'vscode';
import { WorkItem, WorkItemComment } from '../api/types';
import { ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { stateCategory, stateKey, workItemTypeKey } from '../util/adoTheme';
import { escapeHtml, nonce, sanitizeHtml, WEBVIEW_COMMON_SCRIPT } from '../util/html';
import { avatar, BASE_CSS, ICONS, stateLabel } from '../util/webviewStyle';
import { WorkItemActions } from './workItemActions';
import { WorkItemEditor } from './workItemEditor';
import { htmlToPlainText, hasRichFormatting, workItemLinks } from './workItemEditModel';
import { field, summarizeLinks } from './workItemModel';

/** Buttons that run a work item command on this item. */
const ITEM_COMMANDS = {
  edit: 'adoWorkbench.workItems.edit',
  editTitle: 'adoWorkbench.workItems.editTitle',
  reassign: 'adoWorkbench.workItems.reassign',
  editTags: 'adoWorkbench.workItems.editTags',
  setIteration: 'adoWorkbench.workItems.setIteration',
  setArea: 'adoWorkbench.workItems.setArea',
  addLink: 'adoWorkbench.workItems.addLink',
  removeLink: 'adoWorkbench.workItems.removeLink',
  newChild: 'adoWorkbench.workItems.newChild',
} as const;
type ItemCommand = keyof typeof ITEM_COMMANDS;

type Message =
  | { type: 'changeState' | 'createBranch' | 'linkCommit' | 'linkPullRequest' | 'browser' | 'refresh' }
  | { type: ItemCommand }
  | { type: 'saveDescription'; text: string }
  | { type: 'comment'; text: string }
  | { type: 'openWorkItem'; id: number };

/** HTML fields shown as sections when present, in this order. */
const RICH_FIELDS: Array<[string, string]> = [
  ['System.Description', 'Description'],
  ['Microsoft.VSTS.TCM.ReproSteps', 'Repro steps'],
  ['Microsoft.VSTS.TCM.SystemInfo', 'System info'],
  ['Microsoft.VSTS.Common.AcceptanceCriteria', 'Acceptance criteria'],
];

/**
 * Work item details. A webview is used because descriptions, repro steps and
 * comments are HTML, which native views cannot render.
 */
export class WorkItemPanelManager implements vscode.Disposable {
  private readonly panels = new Map<number, vscode.WebviewPanel>();
  private readonly disposables: vscode.Disposable[] = [];
  /** Items whose view should open with the description editor showing. */
  private readonly editDescriptionOnLoad = new Set<number>();
  /** Set after construction; the editor opens items through this manager. */
  editor?: WorkItemEditor;

  constructor(
    private readonly connections: ConnectionManager,
    private readonly actions: WorkItemActions,
  ) {
    this.disposables.push(
      actions.onDidChange((id) => {
        if (this.panels.has(id)) {
          void this.load(id);
        }
      }),
      connections.onDidChange(() => {
        this.panels.forEach((p) => p.dispose());
        this.panels.clear();
      }),
    );
  }

  dispose(): void {
    this.panels.forEach((p) => p.dispose());
    this.disposables.forEach((d) => d.dispose());
  }

  /** Opens the item with its description in edit mode. */
  async editDescription(id: number): Promise<void> {
    this.editDescriptionOnLoad.add(id);
    await this.open(id);
  }

  async open(id: number): Promise<void> {
    let panel = this.panels.get(id);
    if (panel) {
      panel.reveal();
    } else {
      panel = vscode.window.createWebviewPanel('adoWorkbench.workItem', `Work Item ${id}`, vscode.ViewColumn.Active, {
        enableScripts: true,
        enableCommandUris: false,
        localResourceRoots: [],
      });
      this.panels.set(id, panel);
      const p = panel;
      p.onDidDispose(() => {
        if (this.panels.get(id) === p) {
          this.panels.delete(id);
        }
      });
      p.webview.onDidReceiveMessage(async (m: Message) => {
        try {
          await this.onMessage(id, m);
        } catch (e) {
          showError('The action failed', e);
        }
      });
      panel.webview.html = shell(panel.webview, '<p class="muted">Loading work item…</p>');
    }
    await this.load(id);
  }

  private async load(id: number): Promise<void> {
    const panel = this.panels.get(id);
    const conn = this.connections.connection;
    if (!panel || !conn) {
      return;
    }
    try {
      const [item, comments] = await Promise.all([
        conn.client.getWorkItem(id),
        conn.client.getWorkItemComments(id).catch((e) => {
          showError(`Could not load comments of work item ${id}`, e);
          return [] as WorkItemComment[];
        }),
      ]);
      if (this.panels.get(id) !== panel) {
        return; // closed while loading
      }
      panel.title = `${field(item, 'System.WorkItemType')} ${id}: ${field(item, 'System.Title')}`;
      const editing = this.editDescriptionOnLoad.delete(id);
      panel.webview.html = shell(panel.webview, render(item, comments, editing));
    } catch (e) {
      if (this.panels.get(id) === panel) {
        panel.webview.html = shell(panel.webview, `<p class="error">Could not load work item ${id}.</p>`);
      }
      showError(`Could not load work item ${id}`, e);
    }
  }

  private async onMessage(id: number, m: Message): Promise<void> {
    switch (m.type) {
      case 'changeState':
        return this.actions.changeState(id);
      case 'createBranch':
        return this.actions.createBranch(id);
      case 'linkCommit':
        return this.actions.linkCommit(id);
      case 'linkPullRequest':
        return this.actions.linkPullRequest(id);
      case 'browser':
        return this.actions.openInBrowser(id);
      case 'refresh':
        return this.load(id);
      case 'edit':
      case 'editTitle':
      case 'reassign':
      case 'editTags':
      case 'setIteration':
      case 'setArea':
      case 'addLink':
      case 'removeLink':
      case 'newChild':
        await vscode.commands.executeCommand(ITEM_COMMANDS[m.type], id);
        return;
      case 'comment': {
        if (typeof m.text !== 'string') {
          return;
        }
        const ok = await this.actions.addComment(id, m.text);
        if (!ok) {
          // Give the text back so nothing the user typed is lost.
          void this.panels.get(id)?.webview.postMessage({ type: 'restoreDraft', id: 'new-comment', text: m.text });
        }
        return;
      }
      case 'saveDescription': {
        if (typeof m.text !== 'string' || !this.editor) {
          return;
        }
        const ok = await this.editor.saveDescription(id, m.text);
        if (!ok) {
          void this.panels.get(id)?.webview.postMessage({ type: 'restoreDraft', id: 'description-edit', text: m.text });
        }
        return;
      }
      case 'openWorkItem':
        if (Number.isInteger(m.id) && m.id > 0) {
          await this.open(m.id);
        }
        return;
    }
  }
}

function render(item: WorkItem, comments: WorkItemComment[], editDescription = false): string {
  const type = field(item, 'System.WorkItemType');
  const typeKey = workItemTypeKey(type);
  const state = field(item, 'System.State');
  const stateTone = stateKey(stateCategory(state));
  const assigned = field(item, 'System.AssignedTo');
  const changed = field(item, 'System.ChangedDate');

  const details: Array<[string, string]> = [
    ['Reason', field(item, 'System.Reason')],
    ['Priority', field(item, 'Microsoft.VSTS.Common.Priority')],
    ['Severity', field(item, 'Microsoft.VSTS.Common.Severity')],
    ['Effort', field(item, 'Microsoft.VSTS.Scheduling.StoryPoints') || field(item, 'Microsoft.VSTS.Scheduling.Effort')],
    ['Remaining work', field(item, 'Microsoft.VSTS.Scheduling.RemainingWork')],
    ['Updated', changed ? new Date(changed).toLocaleString() : ''],
  ];
  const detailsHtml = details
    .filter(([, v]) => v)
    .map(([k, v]) => `<div class="field"><div class="label">${escapeHtml(k)}</div><div class="value">${escapeHtml(v)}</div></div>`)
    .join('');

  const tags = field(item, 'System.Tags')
    .split(';')
    .map((t) => t.trim())
    .filter(Boolean);

  const description = field(item, 'System.Description');
  const descriptionEditor = `<div id="description-form" class="description-form"${editDescription ? '' : ' hidden'}>
      ${hasRichFormatting(description) ? '<p class="muted warn">This description has formatting (links, lists, images or bold text). Saving here replaces it with plain text; edit it in the browser to keep the formatting.</p>' : ''}
      <textarea id="description-edit" data-draft rows="10">${escapeHtml(htmlToPlainText(description))}</textarea>
      <div class="row"><button data-action="saveDescription" data-restore class="primary">${ICONS.check}Save</button><button data-action="cancelDescription">Cancel</button></div>
    </div>`;
  const descriptionCard = `<section class="card"><h2>Description <button class="link-button" data-action="editDescription" title="Edit the description as plain text">${ICONS.edit}Edit</button></h2>
      <div id="description-view"${editDescription ? ' hidden' : ''}>${description.trim() ? `<div class="rich untrusted">${sanitizeHtml(description)}</div>` : '<p class="muted">No description.</p>'}</div>
      ${descriptionEditor}
    </section>`;
  const sections =
    descriptionCard +
    RICH_FIELDS.filter(([name]) => name !== 'System.Description' && field(item, name).trim())
      .map(
        ([name, label]) =>
          `<section class="card"><h2>${escapeHtml(label)}</h2><div class="rich untrusted">${sanitizeHtml(field(item, name))}</div></section>`,
      )
      .join('');

  const links = summarizeLinks(item);
  const linkRows = [
    links.parent ? `<li>${ICONS.link}<span>Parent <a href="#" data-action="openWorkItem" data-id="${links.parent}">${links.parent}</a></span></li>` : '',
    links.children ? `<li>${ICONS.link}<span>${links.children} child item${links.children > 1 ? 's' : ''}</span></li>` : '',
    links.related ? `<li>${ICONS.link}<span>${links.related} related</span></li>` : '',
    links.pullRequests ? `<li>${ICONS.merge}<span>${links.pullRequests} pull request${links.pullRequests > 1 ? 's' : ''}</span></li>` : '',
    links.commits ? `<li>${ICONS.file}<span>${links.commits} commit${links.commits > 1 ? 's' : ''}</span></li>` : '',
    links.branches ? `<li>${ICONS.branch}<span>${links.branches} branch${links.branches > 1 ? 'es' : ''}</span></li>` : '',
  ].filter(Boolean);

  const commentsHtml = comments.length
    ? comments
        .map(
          (c) =>
            `<div class="comment">${avatar(c.createdBy.displayName)}<div><div class="author">${escapeHtml(
              c.createdBy.displayName,
            )}<span class="muted when">${escapeHtml(new Date(c.createdDate).toLocaleString())}</span></div><div class="content rich untrusted">${sanitizeHtml(
              c.text,
            )}</div></div></div>`,
        )
        .join('')
    : '<p class="muted">No comments yet.</p>';

  return `
    <header class="wi-header tone-${typeKey}">
      <div class="wi-type">${escapeHtml(type.toUpperCase())} ${item.id}</div>
      <h1>${escapeHtml(field(item, 'System.Title'))} <button class="icon-button" data-action="editTitle" title="Edit title">${ICONS.edit}</button></h1>
      <div class="wi-meta">
        <button class="person plain-button" data-action="reassign" title="Assign to someone">${assigned ? avatar(assigned, { small: true }) : '<span class="avatar small unassigned">?</span>'}${escapeHtml(
          assigned || 'Unassigned',
        )} ▾</button>
        <span class="meta-item"><span class="muted">State</span> ${stateLabel(state || 'Unknown', stateTone)}</span>
        <button class="meta-item plain-button" data-action="setArea" title="Change area"><span class="muted">Area</span> ${escapeHtml(field(item, 'System.AreaPath') || 'none')} ▾</button>
        <button class="meta-item plain-button" data-action="setIteration" title="Change iteration"><span class="muted">Iteration</span> ${escapeHtml(field(item, 'System.IterationPath') || 'none')} ▾</button>
      </div>
    </header>
    <div class="toolbar">
      <button data-action="changeState" class="state-button tone-${stateTone}" title="Change state"><span class="dot"></span>${escapeHtml(state || 'State')} ▾</button>
      <button data-action="edit" title="Edit a field">${ICONS.edit}Edit ▾</button>
      <button data-action="newChild" title="Create a work item under this one">${ICONS.plus}New Child</button>
      <span class="sep"></span>
      <button data-action="createBranch">${ICONS.branch}Create Branch</button>
      <button data-action="linkCommit">${ICONS.link}Link Commit</button>
      <button data-action="linkPullRequest">${ICONS.merge}Link Pull Request</button>
      <button data-action="browser">${ICONS.external}Open in Browser</button>
      <button data-action="refresh" title="Refresh">${ICONS.refresh}</button>
    </div>
    <div class="layout">
      <main>
        ${sections || '<section class="card"><h2>Description</h2><p class="muted">No description.</p></section>'}
        <section class="card"><h2>Discussion ${comments.length ? `<span class="badge">${comments.length}</span>` : ''}</h2>
          <div class="new-comment"><textarea id="new-comment" data-draft rows="3" placeholder="Add a comment"></textarea>
          <button data-action="comment" data-restore class="primary">${ICONS.comment}Comment</button></div>
          ${commentsHtml}
        </section>
      </main>
      <aside>
        <section class="card"><h2>Details</h2>${detailsHtml || '<p class="muted">No details.</p>'}</section>
        <section class="card"><h2>Tags <button class="link-button" data-action="editTags">${ICONS.edit}Edit</button></h2>${
          tags.length ? tags.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('') : '<p class="muted">No tags.</p>'
        }</section>
        <section class="card"><h2>Related work</h2>${
          linkRows.length ? `<ul class="plain related">${linkRows.join('')}</ul>` : '<p class="muted">No links.</p>'
        }<div class="row"><button data-action="addLink">${ICONS.link}Add Link</button>${
          workItemLinks(item).length ? `<button data-action="removeLink">${ICONS.close}Remove Link</button>` : ''
        }</div></section>
      </aside>
    </div>`;
}

function shell(webview: vscode.Webview, body: string): string {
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
<body>${body}<script nonce="${n}">${SCRIPT}</script></body></html>`;
}

const CSS = `${BASE_CSS}
.wi-header { border-left: 6px solid var(--tone); padding: 12px 0 12px 16px; margin: 16px 0 4px; background: color-mix(in srgb, var(--tone) 7%, transparent); border-radius: 0 var(--ado-radius) var(--ado-radius) 0; }
.wi-type { color: var(--tone); font-weight: 700; font-size: 0.8em; letter-spacing: 0.6px; }
.wi-header h1 { font-size: 1.5em; font-weight: 600; margin: 2px 0 10px; }
.wi-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 20px; }
.meta-item { display: inline-flex; align-items: center; gap: 6px; }
.avatar.unassigned { background: var(--ado-neutral); }
.state-button .dot { background: var(--tone); }
.field { margin-bottom: 10px; } .field .label { font-size: 0.8em; color: var(--vscode-descriptionForeground); } .field .value { word-break: break-word; }
.related .icon { color: var(--vscode-descriptionForeground); }
.plain-button { background: none; border: none; color: inherit; padding: 2px 4px; margin: 0 -4px; cursor: pointer; font: inherit; border-radius: var(--ado-radius); }
.plain-button:hover, .icon-button:hover, .link-button:hover { background: var(--vscode-toolbar-hoverBackground); }
.icon-button, .link-button { background: none; border: none; color: var(--vscode-textLink-foreground); cursor: pointer; padding: 2px 4px; font: inherit; font-size: 0.75rem; font-weight: normal; vertical-align: middle; border-radius: var(--ado-radius); }
.wi-header h1 .icon-button { opacity: 0.6; } .wi-header h1:hover .icon-button { opacity: 1; }
h2 .link-button { float: right; }
.description-form textarea { width: 100%; box-sizing: border-box; font-family: inherit; }
.description-form .warn { color: var(--ado-warning, inherit); }
.row { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
.new-comment { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; margin-bottom: 8px; }
`;

const SCRIPT = `${WEBVIEW_COMMON_SCRIPT}
const SIMPLE = ['changeState', 'createBranch', 'linkCommit', 'linkPullRequest', 'browser', 'refresh',
  'edit', 'editTitle', 'reassign', 'editTags', 'setIteration', 'setArea', 'addLink', 'removeLink', 'newChild'];
function showDescriptionEditor(on) {
  const view = document.getElementById('description-view');
  const form = document.getElementById('description-form');
  if (view && form) { view.hidden = on; form.hidden = !on; if (on) { document.getElementById('description-edit').focus(); } }
}
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  // Content from Azure DevOps lives in .untrusted and can never trigger actions.
  if (!el || el.disabled || !trusted(el)) { return; }
  ev.preventDefault();
  const action = el.dataset.action;
  if (action === 'comment') {
    const text = takeDraft('new-comment');
    if (text) { el.disabled = true; vscode.postMessage({ type: 'comment', text }); }
  } else if (action === 'editDescription') {
    showDescriptionEditor(true);
  } else if (action === 'cancelDescription') {
    delete state.drafts['description-edit']; saveDrafts();
    showDescriptionEditor(false);
  } else if (action === 'saveDescription') {
    const box = input('description-edit');
    if (box) { el.disabled = true; delete state.drafts['description-edit']; saveDrafts(); vscode.postMessage({ type: 'saveDescription', text: box.value }); }
  } else if (action === 'openWorkItem') {
    vscode.postMessage({ type: 'openWorkItem', id: Number(el.dataset.id) });
  } else if (SIMPLE.includes(action)) {
    vscode.postMessage({ type: action });
  }
});
`;
