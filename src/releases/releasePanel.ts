import * as vscode from 'vscode';
import { Release, ReleaseApproval, ReleaseEnvironment } from '../api/types';
import { ConnectionManager } from '../connection';
import { PaletteKey } from '../util/adoTheme';
import { showError } from '../util/errors';
import { escapeHtml, nonce } from '../util/html';
import { log } from '../util/log';
import { avatar, BASE_CSS, ICONS, pill } from '../util/webviewStyle';
import {
  APPROVAL_PHASE,
  ApprovalPhase,
  approvalPhase,
  approvalStatus,
  artifactSummary,
  gateState,
  gatesLabel,
  isActiveRelease,
  releaseHistory,
  releaseVariables,
  VariableSection,
  releaseReasonLabel,
  releaseWebUrl,
  STAGE_ICON,
  stageActions,
  stageGraph,
  StageKind,
  stageKind,
  stageLines,
  StageNode,
} from './releaseModel';
import { ReleasesService } from './releasesService';

type Message =
  | { type: 'refresh' | 'browser' | 'deployPick' | 'cancelPick' | 'approveAll' | 'abandon' }
  | { type: 'deploy' | 'cancel' | 'logs'; env: number }
  | { type: 'gate'; env: number; phase: ApprovalPhase }
  | { type: 'approve' | 'reject'; approval: number }
  | { type: 'artifact'; index: number };

interface Entry {
  panel: vscode.WebviewPanel;
  release?: Release;
  /** My pending approvals in this release. */
  mine: ReleaseApproval[];
  /** The page has been set once since it was last hidden, so updates can be posted to it. */
  rendered: boolean;
  loading: boolean;
  again: boolean;
  loadedAt: number;
  timer?: NodeJS.Timeout;
}

/**
 * A release laid out like its page in Azure DevOps: the release (trigger and
 * artifacts) on the left and its stages as a graph, each with its pre- and
 * post-deployment approval gates, status and actions. Actions go through the
 * Releases commands, so they confirm exactly as they do from the tree.
 */
export class ReleasePanelManager implements vscode.Disposable {
  private readonly entries = new Map<number, Entry>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly connections: ConnectionManager,
    private readonly service: ReleasesService,
  ) {
    this.disposables.push(
      // Actions (and the tree's refreshes) invalidate the service: reload open releases.
      service.onDidChange(() => this.entries.forEach((_, id) => void this.load(id))),
      connections.onDidChange(() => {
        [...this.entries.values()].forEach((e) => e.panel.dispose());
        this.entries.clear();
      }),
    );
  }

  dispose(): void {
    [...this.entries.values()].forEach((e) => e.panel.dispose());
    this.disposables.forEach((d) => d.dispose());
  }

  async open(releaseId: number, name?: string): Promise<void> {
    const existing = this.entries.get(releaseId);
    if (existing) {
      existing.panel.reveal();
      await this.load(releaseId);
      return;
    }
    const panel = vscode.window.createWebviewPanel('adoWorkbench.release', name ?? `Release ${releaseId}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      enableCommandUris: false,
      localResourceRoots: [],
    });
    const entry: Entry = { panel, mine: [], rendered: false, loading: false, again: false, loadedAt: 0 };
    this.entries.set(releaseId, entry);
    panel.onDidDispose(() => {
      clearTimeout(entry.timer);
      if (this.entries.get(releaseId) === entry) {
        this.entries.delete(releaseId);
      }
    });
    panel.onDidChangeViewState(() => {
      if (!panel.visible) {
        // A hidden webview is rebuilt from its html when shown again; set it fresh then.
        entry.rendered = false;
        clearTimeout(entry.timer);
      } else if (Date.now() - entry.loadedAt > 5000) {
        void this.load(releaseId);
      } else if (entry.release) {
        this.show(entry, render(entry.release, entry.mine));
        this.schedule(releaseId, entry);
      }
    });
    panel.webview.onDidReceiveMessage(async (m: Message) => {
      try {
        await this.onMessage(releaseId, m);
      } catch (e) {
        showError('The action failed', e);
      }
    });
    panel.webview.html = shell('<p class="muted">Loading release…</p>');
    await this.load(releaseId);
  }

  private async load(id: number): Promise<void> {
    const entry = this.entries.get(id);
    const conn = this.connections.connection;
    if (!entry || !conn) {
      return;
    }
    if (entry.loading) {
      entry.again = true;
      return;
    }
    entry.loading = true;
    clearTimeout(entry.timer);
    try {
      const [release, approvals] = await Promise.all([
        conn.client.getRelease(id),
        this.service.getApprovals().catch(() => [] as ReleaseApproval[]),
      ]);
      if (this.entries.get(id) !== entry) {
        return;
      }
      entry.release = release;
      entry.mine = approvals.filter((a) => a.release?.id === id && a.status === 'pending');
      entry.loadedAt = Date.now();
      entry.panel.title = `${release.name} · ${release.releaseDefinition.name}`;
      this.show(entry, render(release, entry.mine));
    } catch (e) {
      if (this.entries.get(id) === entry) {
        if (entry.release) {
          // Keep showing the last good state; a later refresh may succeed.
          log.warn(`Could not refresh release ${id}: ${e instanceof Error ? e.message : String(e)}`);
        } else {
          entry.panel.webview.html = shell(`<p class="error">Could not load release ${id}.</p>`);
          entry.rendered = true;
          showError(`Could not load release ${id}`, e);
        }
      }
    } finally {
      entry.loading = false;
      if (entry.again && this.entries.get(id) === entry) {
        entry.again = false;
        void this.load(id);
      } else {
        this.schedule(id, entry);
      }
    }
  }

  /** The first render sets the page; later ones are posted so scroll positions survive. */
  private show(entry: Entry, body: string): void {
    if (entry.rendered && entry.panel.visible) {
      void entry.panel.webview.postMessage({ type: 'render', html: body });
    } else {
      entry.panel.webview.html = shell(body);
      entry.rendered = entry.panel.visible;
    }
  }

  /** Polls while the release is shown: quickly while a stage deploys, slowly otherwise. */
  private schedule(id: number, entry: Entry): void {
    clearTimeout(entry.timer);
    const release = entry.release;
    if (!release || release.status !== 'active' || !entry.panel.visible || this.entries.get(id) !== entry) {
      return;
    }
    const config = vscode.workspace.getConfiguration('adoWorkbench.pipelines');
    const fast = Math.max(5, config.get<number>('pollIntervalSeconds') ?? 15) * 1000;
    const idle = Math.max(30, config.get<number>('idlePollIntervalSeconds') ?? 120) * 1000;
    entry.timer = setTimeout(
      () => (vscode.window.state.focused ? void this.load(id) : this.schedule(id, entry)),
      isActiveRelease(release) ? fast : idle,
    );
  }

  private stageNode(release: Release, env: ReleaseEnvironment) {
    return { kind: 'stage' as const, release, env };
  }

  private async onMessage(id: number, m: Message): Promise<void> {
    const entry = this.entries.get(id);
    const release = entry?.release;
    const conn = this.connections.connection;
    if (!entry || !conn) {
      return;
    }
    if (m.type === 'refresh') {
      return this.load(id);
    }
    if (!release) {
      return;
    }
    const envById = (envId: unknown) => (release.environments ?? []).find((e) => e.id === envId);
    switch (m.type) {
      case 'browser':
        await vscode.env.openExternal(vscode.Uri.parse(releaseWebUrl(conn.remote.orgUrl, conn.client.project, release)));
        return;
      case 'logs': {
        const env = envById(m.env);
        if (env) {
          await vscode.commands.executeCommand('adoWorkbench.releases.openLogs', this.stageNode(release, env));
        }
        return;
      }
      case 'abandon':
        await vscode.commands.executeCommand('adoWorkbench.releases.abandon', { kind: 'release', release });
        return;
      case 'artifact': {
        const artifact = Number.isInteger(m.index) ? release.artifacts?.[m.index] : undefined;
        const url = artifact ? artifactSummary(artifact).url : undefined;
        if (url) {
          await vscode.env.openExternal(vscode.Uri.parse(url));
        }
        return;
      }
      case 'deploy':
      case 'cancel': {
        const env = envById(m.env);
        if (env) {
          await vscode.commands.executeCommand(`adoWorkbench.releases.${m.type}`, this.stageNode(release, env));
        }
        return;
      }
      case 'deployPick':
      case 'cancelPick': {
        const deploy = m.type === 'deployPick';
        const stages = stageGraph(release)
          .map((n) => n.env)
          .filter((e) => (deploy ? stageActions(release, e).deploy : stageActions(release, e).cancel));
        if (stages.length === 0) {
          void vscode.window.showInformationMessage(deploy ? 'No stage of this release can be deployed now.' : 'No stage of this release is deploying.');
          return;
        }
        const pick = await vscode.window.showQuickPick(
          stages.map((env) => ({ label: env.name, description: STAGE_ICON[stageKind(env)].label, env })),
          { title: `${deploy ? 'Deploy' : 'Cancel the deployment of'} ${release.name}`, placeHolder: 'Select a stage' },
        );
        if (pick) {
          await vscode.commands.executeCommand(`adoWorkbench.releases.${deploy ? 'deploy' : 'cancel'}`, this.stageNode(release, pick.env));
        }
        return;
      }
      case 'approve':
      case 'reject': {
        const approval = entry.mine.find((a) => a.id === m.approval);
        if (approval) {
          await vscode.commands.executeCommand(`adoWorkbench.releases.${m.type}`, { kind: 'approval', approval });
        }
        return;
      }
      case 'gate': {
        const mine = entry.mine.filter((a) => a.releaseEnvironment?.id === m.env && approvalPhase(a) === m.phase);
        if (mine.length === 0) {
          return;
        }
        const choice = await vscode.window.showQuickPick(
          [
            { label: '$(check) Approve', status: 'approve' as const },
            { label: '$(close) Reject', status: 'reject' as const },
          ],
          { title: `${APPROVAL_PHASE[m.phase].label} of ${mine[0].releaseEnvironment?.name ?? 'stage'}` },
        );
        if (choice) {
          await vscode.commands.executeCommand(`adoWorkbench.releases.${choice.status}`, { kind: 'approval', approval: mine[0] });
        }
        return;
      }
      case 'approveAll':
        return this.approveMany(id, entry);
    }
  }

  /** Approves several of my pending approvals in this release with one comment, like "Approve multiple" on the web. */
  private async approveMany(id: number, entry: Entry): Promise<void> {
    const conn = this.connections.connection;
    if (!conn || entry.mine.length === 0) {
      return;
    }
    if (entry.mine.length === 1) {
      await vscode.commands.executeCommand('adoWorkbench.releases.approve', { kind: 'approval', approval: entry.mine[0] });
      return;
    }
    const picks = await vscode.window.showQuickPick(
      entry.mine.map((a) => ({
        label: a.releaseEnvironment?.name ?? 'stage',
        description: APPROVAL_PHASE[approvalPhase(a)].label,
        detail: a.approver?.displayName ? `Assigned to ${a.approver.displayName}` : undefined,
        picked: true,
        approval: a,
      })),
      { title: `Approve stages of ${entry.release?.name ?? 'the release'}`, canPickMany: true, placeHolder: 'Tick the approvals to approve' },
    );
    if (!picks?.length) {
      return;
    }
    const comment = await vscode.window.showInputBox({
      title: `Approve ${picks.length} stage${picks.length > 1 ? 's' : ''}`,
      prompt: 'Comment (optional). Press Enter to approve, Escape to cancel.',
    });
    if (comment === undefined) {
      return;
    }
    const failed: string[] = [];
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Approving…' }, async () => {
      for (const p of picks) {
        try {
          await conn.client.updateApproval(p.approval.id, 'approved', comment.trim() || undefined);
        } catch (e) {
          failed.push(p.label);
          showError(`Could not approve ${p.label}`, e);
        }
      }
    });
    const done = picks.length - failed.length;
    if (done) {
      vscode.window.setStatusBarMessage(`$(check) Approved ${done} stage${done > 1 ? 's' : ''} of ${entry.release?.name ?? 'the release'}`, 5000);
    }
    this.service.invalidate();
    void this.load(id);
  }
}

// ------------------------------------------------------------------ layout
// Fixed sizes, so cards can be placed by class (the CSP allows no style
// attributes) and the connectors drawn in SVG behind them.

const RELEASE_W = 230;
const TRUNK = 52;
const CARD_W = 214;
const CARD_H = 128;
const COL_GAP = 84;
const ROW_GAP = 24;
const TOP = 8;
/** Center of the gate circles, from the top of a card. */
const GATE_Y = 34;
const GATE_R = 15;
const MAX_COLS = 24;
const MAX_ROWS = 100;

const colLeft = (c: number) => RELEASE_W + TRUNK + Math.min(c, MAX_COLS - 1) * (CARD_W + COL_GAP);
const rowTop = (r: number) => TOP + Math.min(r, MAX_ROWS - 1) * (CARD_H + ROW_GAP);

const POSITION_CSS = [
  ...Array.from({ length: MAX_COLS }, (_, c) => `.c${c}{left:${colLeft(c)}px}`),
  ...Array.from({ length: MAX_ROWS }, (_, r) => `.r${r}{top:${rowTop(r)}px}`),
].join('');

/** An orthogonal connector with rounded corners: right, down or up at `xm`, then right. */
function connector(x1: number, y1: number, xm: number, x2: number, y2: number): string {
  if (Math.abs(y2 - y1) < 1) {
    return `M${x1} ${y1}H${x2}`;
  }
  const r = Math.min(8, Math.abs(y2 - y1) / 2, xm - x1, x2 - xm);
  const dy = y2 > y1 ? 1 : -1;
  return `M${x1} ${y1}H${xm - r}Q${xm} ${y1} ${xm} ${y1 + dy * r}V${y2 - dy * r}Q${xm} ${y2} ${xm + r} ${y2}H${x2}`;
}

const KIND_ICON: Record<StageKind, string> = {
  notStarted: ICONS.circle,
  queued: ICONS.clock,
  scheduled: ICONS.clock,
  inProgress: ICONS.refresh.replace('class="icon"', 'class="icon spin"'),
  preApproval: ICONS.clock,
  postApproval: ICONS.clock,
  gates: ICONS.shield,
  succeeded: ICONS.passCircle,
  partial: ICONS.warningCircle,
  failed: ICONS.errorCircle,
  rejected: ICONS.errorCircle,
  canceled: ICONS.reset,
};

function gateHtml(env: ReleaseEnvironment, phase: ApprovalPhase, mine: ReleaseApproval[]): string {
  const gate = gateState(env, phase);
  const label = APPROVAL_PHASE[phase].label;
  const who = gate.approvals.map((a) => {
    const status = approvalStatus(a).label;
    const by = a.status !== 'pending' && a.approvedBy?.displayName ? ` by ${a.approvedBy.displayName}` : '';
    return `${a.approver?.displayName ?? 'Approver'}: ${status}${by}${a.comments ? ` (“${a.comments}”)` : ''}`;
  });
  const gates = gate.gates
    ? [
        `Gates (${gatesLabel(gate.gates).toLowerCase()}): ${gate.gates.names.join(', ') || 'configured'}`,
        gate.gates.succeedingSince ? `Succeeding since ${new Date(gate.gates.succeedingSince).toLocaleString()}` : '',
        gate.gates.ignored.length ? `Ignored: ${gate.gates.ignored.join(', ')}` : '',
      ]
    : [];
  const mineHere = mine.some((a) => a.releaseEnvironment?.id === env.id && approvalPhase(a) === phase);
  const title = [`${label.replace('approval', 'conditions')}: ${gate.label}`, ...who, ...gates, mineHere ? 'Click to approve or reject.' : '']
    .filter(Boolean)
    .join('\n');
  const pending = gate.tone === 'attention';
  const cls = `gate ${phase} tone-${gate.tone}${pending ? ' filled' : ''}`;
  // A person for approvals; a shield when the stage only has gates.
  const icon = gate.approvals.length === 0 && gate.gates ? ICONS.shield : ICONS.person;
  return mineHere
    ? `<button class="${cls} mine" data-action="gate" data-env="${env.id}" data-phase="${phase}" title="${escapeHtml(title)}">${icon}</button>`
    : `<span class="${cls}" title="${escapeHtml(title)}">${icon}</span>`;
}

function stageCard(release: Release, node: StageNode, mine: ReleaseApproval[]): string {
  const env = node.env;
  const kind = stageKind(env);
  const st = STAGE_ICON[kind];
  const tone: PaletteKey = kind === 'preApproval' || kind === 'postApproval' ? 'running' : st.color;
  // The full label does not fit on a card; it is in the tooltip.
  const status = kind === 'preApproval' ? 'Pre-deploy approval' : kind === 'postApproval' ? 'Post-deploy approval' : st.label;
  const lines = stageLines(env);
  const actions = stageActions(release, env);
  const myHere = mine.find((a) => a.releaseEnvironment?.id === env.id);
  // Approve and Reject sit on the side of the gate they belong to, as on the web.
  const side = myHere && approvalPhase(myHere) === 'post' ? ' post' : '';
  const deployVerb = env.status === 'notStarted' || env.status === 'undefined' ? 'Deploy' : 'Redeploy';
  // A card fits two or three buttons. While an approval of mine is waiting, only Approve and Reject
  // are shown; the stage's Deploy and Cancel stay in the toolbar's Deploy ▾ and Cancel ▾.
  const buttons = myHere
    ? `<button class="small primary" data-action="approve" data-approval="${myHere.id}" title="${escapeHtml(APPROVAL_PHASE[approvalPhase(myHere)].label)}">${ICONS.check}Approve</button>
       <button class="small" data-action="reject" data-approval="${myHere.id}">${ICONS.close}Reject</button>`
    : [
        actions.deploy ? `<button class="small" data-action="deploy" data-env="${env.id}">${ICONS.play}${deployVerb}</button>` : '',
        actions.cancel ? `<button class="small" data-action="cancel" data-env="${env.id}">${ICONS.stop}Cancel</button>` : '',
        env.status !== 'notStarted' && env.status !== 'undefined'
          ? `<button class="small link" data-action="logs" data-env="${env.id}" title="Open the deployment logs in the browser">Logs</button>`
          : '',
      ].join('');
  return `<div class="stage c${node.col} r${node.row} tone-${tone}">
    ${gateHtml(env, 'pre', mine)}
    <div class="stage-name ellipsis" title="${escapeHtml(env.name)}">${escapeHtml(env.name)}</div>
    <div class="stage-status" title="${escapeHtml(st.label)}">${KIND_ICON[kind]}<span class="ellipsis">${escapeHtml(status)}</span></div>
    ${lines.map((l) => `<div class="stage-line muted ellipsis" title="${escapeHtml(l)}">${escapeHtml(l)}</div>`).join('')}
    <div class="stage-actions${side}">${buttons}</div>
    ${gateHtml(env, 'post', mine)}
  </div>`;
}

function releaseCard(release: Release): string {
  const who = release.createdFor?.displayName ?? release.createdBy?.displayName;
  const artifacts = (release.artifacts ?? []).map((a, i) => {
    const s = artifactSummary(a);
    const version = s.version
      ? s.url
        ? `<a href="#" data-action="artifact" data-index="${i}" title="Open this version in the browser">${escapeHtml(s.version)}</a>`
        : escapeHtml(s.version)
      : '<span class="muted">default version</span>';
    return `<div class="artifact">
      <div class="artifact-alias">${ICONS.box}<span class="ellipsis" title="${escapeHtml(`${s.alias} (${s.type})`)}">${escapeHtml(s.alias)}</span>${s.primary ? '<span class="muted">primary</span>' : ''}</div>
      <div class="artifact-version">${version}</div>
      ${s.branch ? `<div class="muted ellipsis" title="${escapeHtml(s.branch)}">${ICONS.branch}${escapeHtml(s.branch)}</div>` : ''}
    </div>`;
  });
  return `<div class="release-card">
    <div class="release-trigger">${escapeHtml(releaseReasonLabel(release.reason))}</div>
    ${who ? `<div class="person release-by">${avatar(who, { small: true })}<span class="ellipsis">by ${escapeHtml(who)}</span></div>` : ''}
    <div class="muted">${escapeHtml(new Date(release.createdOn).toLocaleString())}</div>
    <div class="release-sep"></div>
    <div class="muted release-label">Artifacts</div>
    ${artifacts.length ? artifacts.join('') : '<div class="muted">None</div>'}
  </div>`;
}

export function render(release: Release, mine: ReleaseApproval[]): string {
  const nodes = stageGraph(release);
  const byId = new Map(nodes.map((n) => [n.env.id, n]));
  const cols = Math.max(1, ...nodes.map((n) => Math.min(n.col, MAX_COLS - 1) + 1));
  const rows = Math.max(1, ...nodes.map((n) => Math.min(n.row, MAX_ROWS - 1) + 1));
  const artifactRows = Math.max(1, release.artifacts?.length ?? 0);
  const width = colLeft(cols - 1) + CARD_W + GATE_R + 8;
  const height = Math.max(rowTop(rows - 1) + CARD_H + TOP, TOP + 150 + artifactRows * 66);

  const paths: string[] = [];
  for (const n of nodes) {
    const x2 = colLeft(n.col) - GATE_R;
    const y2 = rowTop(n.row) + GATE_Y;
    if (n.fromRelease) {
      paths.push(connector(RELEASE_W, TOP + GATE_Y, RELEASE_W + TRUNK / 2 - 6, x2, y2));
    }
    for (const p of n.after) {
      const from = byId.get(p);
      if (from) {
        const x1 = colLeft(from.col) + CARD_W + GATE_R;
        paths.push(connector(x1, rowTop(from.row) + GATE_Y, Math.max(x1 + 4, x2 - 22), x2, y2));
      }
    }
  }
  const svg = `<svg class="edges" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">${paths
    .map((d) => `<path d="${d}"/>`)
    .join('')}</svg>`;

  const canDeploy = nodes.some((n) => stageActions(release, n.env).deploy);
  const canCancel = nodes.some((n) => stageActions(release, n.env).cancel);
  const statusPill = release.status === 'abandoned' ? pill('Abandoned', 'neutral') : release.status === 'draft' ? pill('Draft', 'neutral') : '';

  return `
    <header class="page-header">
      <div class="muted crumbs">${escapeHtml(release.releaseDefinition.name)}</div>
      <h1>${escapeHtml(release.name)} ${statusPill}</h1>
      ${release.description ? `<div class="muted">${escapeHtml(release.description)}</div>` : ''}
    </header>
    <div class="toolbar">
      <button data-action="deployPick"${canDeploy ? '' : ' disabled'}>${ICONS.play}Deploy ▾</button>
      <button data-action="cancelPick"${canCancel ? '' : ' disabled'}>${ICONS.stop}Cancel ▾</button>
      ${mine.length ? `<button class="primary" data-action="approveAll">${ICONS.person}${mine.length > 1 ? `Approve multiple (${mine.length})` : 'Approve'}</button>` : ''}
      ${release.status === 'active' ? `<button data-action="abandon" title="Stop the release; it can no longer be deployed">${ICONS.close}Abandon</button>` : ''}
      <span class="sep"></span>
      <button data-action="refresh" title="Refresh">${ICONS.refresh}Refresh</button>
      <button data-action="browser">${ICONS.external}Open in Browser</button>
    </div>
    <nav class="tabs" role="tablist">
      <button class="tab" role="tab" data-tab="pipeline">Pipeline</button>
      <button class="tab" role="tab" data-tab="variables">Variables</button>
      <button class="tab" role="tab" data-tab="history">History</button>
    </nav>
    <section class="tab-page" data-page="pipeline">
      <div class="headings"><span class="h-release">Release</span><span class="h-stages">Stages</span></div>
      <div class="graph-scroll" id="graph-scroll">
        <div class="graph">
          ${svg}
          ${releaseCard(release)}
          ${nodes.length ? nodes.map((n) => stageCard(release, n, mine)).join('') : '<div class="stage c0 r0 empty muted">No stages</div>'}
        </div>
      </div>
    </section>
    <section class="tab-page" data-page="variables" hidden>${variablesPage(release)}</section>
    <section class="tab-page" data-page="history" hidden>${historyPage(release)}</section>`;
}

const SECTION_KIND: Record<VariableSection['kind'], string> = { release: 'Release variables', stage: 'Stage', group: 'Variable group' };

function variablesPage(release: Release): string {
  const sections = releaseVariables(release);
  if (sections.length === 0) {
    return '<p class="muted">This release has no variables.</p>';
  }
  return sections
    .map(
      (s) => `<section class="card"><h2><span class="muted">${escapeHtml(SECTION_KIND[s.kind])}</span>${s.kind === 'release' ? '' : escapeHtml(s.title)}</h2>
      <table class="vars"><tbody>${s.rows
        .map(
          (r) =>
            `<tr><td class="var-name">${escapeHtml(r.name)}</td><td class="var-value">${
              r.secret ? '<span class="muted">•••••• (secret)</span>' : r.value ? `<code>${escapeHtml(r.value)}</code>` : '<span class="muted">(empty)</span>'
            }</td></tr>`,
        )
        .join('')}</tbody></table></section>`,
    )
    .join('');
}

function historyPage(release: Release): string {
  const events = releaseHistory(release);
  if (events.length === 0) {
    return '<p class="muted">No history.</p>';
  }
  const rows = events.map(
    (e) => `<li class="event tone-${e.tone}"><span class="dot"></span><div class="event-body">
      <div>${escapeHtml(e.text)}${e.who ? ` <span class="muted">· ${escapeHtml(e.who)}</span>` : ''}</div>
      ${e.detail ? `<div class="muted event-detail">“${escapeHtml(e.detail)}”</div>` : ''}
      <div class="muted event-when" title="${escapeHtml(new Date(e.when).toLocaleString())}">${escapeHtml(new Date(e.when).toLocaleString())}</div>
    </div></li>`,
  );
  return `<section class="card"><ul class="plain history">${rows.join('')}</ul>
    <p class="muted small-note">Built from the release's deployments, approvals and gates. Edits to the release itself are only shown on the web.</p></section>`;
}

export function shell(body: string): string {
  const n = nonce();
  const csp = ["default-src 'none'", `style-src 'nonce-${n}'`, `script-src 'nonce-${n}'`].join('; ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${n}">${CSS}</style></head>
<body><div id="root">${body}</div><script nonce="${n}">${SCRIPT}</script></body></html>`;
}

const CSS = `${BASE_CSS}
body { max-width: none; }
.page-header h1 { font-size: 1.4em; font-weight: 600; margin: 2px 0 4px; display: flex; align-items: center; gap: 10px; }
.crumbs { font-size: 0.85em; }
.headings { display: flex; font-weight: 600; margin: 8px 0 4px; }
.h-release { width: ${RELEASE_W + TRUNK}px; flex: none; }
.graph-scroll { overflow-x: auto; padding-bottom: 8px; }
.graph { position: relative; width: max-content; }
.edges { display: block; }
.edges path { fill: none; stroke: var(--vscode-descriptionForeground); stroke-opacity: 0.55; stroke-width: 1.5; }
.release-card { position: absolute; left: 0; top: ${TOP}px; width: ${RELEASE_W}px; box-sizing: border-box; padding: 14px 16px; border-radius: 14px;
  border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); box-shadow: 0 1px 4px rgba(0,0,0,0.15); }
.release-trigger { font-weight: 600; font-size: 1.05em; }
.release-by { margin: 6px 0 2px; gap: 6px; font-size: 0.9em; max-width: 100%; }
.release-sep { border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); margin: 12px -16px 10px; }
.release-label { font-size: 0.85em; margin-bottom: 6px; }
.artifact { margin-bottom: 10px; font-size: 0.9em; display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.artifact > div { display: flex; align-items: center; gap: 6px; min-width: 0; }
.artifact-alias { font-weight: 600; }
.stage { position: absolute; width: ${CARD_W}px; height: ${CARD_H}px; box-sizing: border-box; padding: 8px 26px 8px 22px;
  border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-top: 4px solid var(--tone); border-radius: var(--ado-card-radius);
  background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); box-shadow: 0 1px 3px rgba(0,0,0,0.12); display: flex; flex-direction: column; gap: 1px; }
.stage.empty { border-top-color: var(--ado-neutral); align-items: center; justify-content: center; }
.stage-name { font-weight: 600; }
.stage-status { display: flex; align-items: center; gap: 6px; font-size: 0.9em; min-width: 0; }
.stage-status .icon { color: var(--tone); }
.stage-line { font-size: 0.82em; }
.stage-actions { margin-top: auto; display: flex; gap: 4px; flex-wrap: nowrap; overflow: hidden; }
.stage-actions.post { justify-content: flex-end; margin-right: -16px; }
.stage-actions button { flex: none; white-space: nowrap; }
button.small { padding: 1px 7px; font-size: 0.82em; gap: 4px; }
button.small .icon { width: 12px; height: 12px; }
button.link { background: none; border: none; color: var(--vscode-textLink-foreground); padding: 1px 4px; }
.gate { position: absolute; top: ${GATE_Y - GATE_R - 4}px; width: ${GATE_R * 2}px; height: ${GATE_R * 2}px; box-sizing: border-box; border-radius: 50%; padding: 0;
  display: flex; align-items: center; justify-content: center; border: 1.5px solid var(--tone); color: var(--tone);
  background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); }
.gate.pre { left: -${GATE_R + 1}px; } .gate.post { right: -${GATE_R + 1}px; }
.gate.filled { background: var(--tone); color: #fff; }
.gate.mine { cursor: pointer; } .gate.mine:hover { outline: 2px solid var(--vscode-focusBorder); }
.gate .icon { width: 15px; height: 15px; }
.spin { animation: spin 1.4s linear infinite; } @keyframes spin { to { transform: rotate(360deg); } }
.tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); margin: 6px 0 12px; }
.tab { background: none; border: none; border-bottom: 2px solid transparent; border-radius: 0; padding: 6px 12px; color: var(--vscode-descriptionForeground); }
.tab:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground); }
.tab.active { color: var(--vscode-foreground); border-bottom-color: var(--vscode-focusBorder); font-weight: 600; }
table.vars { border-collapse: collapse; width: 100%; } .vars td { padding: 4px 8px; border-top: 1px solid var(--vscode-widget-border, transparent); vertical-align: top; }
.var-name { width: 35%; font-family: var(--vscode-editor-font-family); word-break: break-all; } .var-value { word-break: break-all; }
.history .event { align-items: flex-start; gap: 10px; padding: 6px 0; } .history .dot { margin-top: 6px; }
.event-body { min-width: 0; } .event-detail { font-style: italic; } .event-when, .small-note { font-size: 0.85em; }
${POSITION_CSS}
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
const state = vscode.getState() || { tab: 'pipeline' };
function applyTab() {
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.tab === state.tab;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.tab-page').forEach((p) => { p.hidden = p.dataset.page !== state.tab; });
}
applyTab();
document.addEventListener('click', (ev) => {
  const tab = ev.target.closest('[data-tab]');
  if (tab) { state.tab = tab.dataset.tab; vscode.setState(state); applyTab(); return; }
  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) { return; }
  ev.preventDefault();
  const d = el.dataset;
  const num = (v) => (v === undefined ? undefined : Number(v));
  vscode.postMessage({ type: d.action, env: num(d.env), phase: d.phase, approval: num(d.approval), index: num(d.index) });
});
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || m.type !== 'render' || typeof m.html !== 'string') { return; }
  const scroller = document.getElementById('graph-scroll');
  const left = scroller ? scroller.scrollLeft : 0;
  document.getElementById('root').innerHTML = m.html;
  applyTab();
  const next = document.getElementById('graph-scroll');
  if (next) { next.scrollLeft = left; }
});
`;
