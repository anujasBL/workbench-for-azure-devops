import { createWriteStream, existsSync, promises as fsp } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import { Build, BuildArtifact, PipelineApproval, TimelineIssue, TimelineRecord } from '../api/types';
import { AdoConnection, ConnectionManager } from '../connection';
import { shortRef } from '../pr/prModel';
import { PaletteKey } from '../util/adoTheme';
import { showError } from '../util/errors';
import { escapeHtml, nonce } from '../util/html';
import { log } from '../util/log';
import { avatar, BASE_CSS, branchChip, ICONS, pill } from '../util/webviewStyle';
import { approvalTitle, decidePipelineApprovals, reassignPipelineApproval } from './approvals';
import { buildStatusKind, formatDuration, recordStatusKind, relativeTime, STATUS_ICON, StatusKind } from './pipelineModel';
import { PipelinesService } from './pipelinesService';
import {
  approvalOutcome,
  artifactFileName,
  artifactSize,
  formatBytes,
  RunStage,
  RunStageKind,
  runStageKind,
  runStages,
  stageRerunOptions,
  waitingOn,
} from './runModel';
import { waitingFor } from '../releases/releaseModel';

type Message =
  | { type: 'refresh' | 'browser' | 'runAgain' | 'retry' | 'cancel' | 'approveAll' }
  | { type: 'openLog'; record: string }
  | { type: 'openIssue'; record: string; index: number }
  | { type: 'approve' | 'reject' | 'reassign'; approval: string }
  | { type: 'rerunStage'; stage: string }
  | { type: 'download'; artifact: number };

interface RunData {
  build: Build;
  records: TimelineRecord[];
  stages: RunStage[];
  approvals: PipelineApproval[];
  /** Ids of approvals in this run that I can act on. */
  mine: Set<string>;
  artifacts: BuildArtifact[];
}

interface Entry {
  panel: vscode.WebviewPanel;
  data?: RunData;
  rendered: boolean;
  loading: boolean;
  again: boolean;
  loadedAt: number;
  timer?: NodeJS.Timeout;
}

/**
 * A pipeline run laid out like its summary page in Azure Pipelines: the run's
 * details, its stages with their jobs, approvals and checks, errors and
 * warnings, and artifacts. Approvals can be approved, rejected or reassigned,
 * stages re-run and artifacts downloaded from here.
 */
export class RunPanelManager implements vscode.Disposable {
  private readonly entries = new Map<number, Entry>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly connections: ConnectionManager,
    private readonly service: PipelinesService,
  ) {
    this.disposables.push(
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

  async open(buildId: number, title?: string): Promise<void> {
    const existing = this.entries.get(buildId);
    if (existing) {
      existing.panel.reveal();
      await this.load(buildId);
      return;
    }
    const panel = vscode.window.createWebviewPanel('adoWorkbench.run', title ?? `Run ${buildId}`, vscode.ViewColumn.Active, {
      enableScripts: true,
      enableCommandUris: false,
      localResourceRoots: [],
    });
    const entry: Entry = { panel, rendered: false, loading: false, again: false, loadedAt: 0 };
    this.entries.set(buildId, entry);
    panel.onDidDispose(() => {
      clearTimeout(entry.timer);
      if (this.entries.get(buildId) === entry) {
        this.entries.delete(buildId);
      }
    });
    panel.onDidChangeViewState(() => {
      if (!panel.visible) {
        entry.rendered = false;
        clearTimeout(entry.timer);
      } else if (Date.now() - entry.loadedAt > 5000) {
        void this.load(buildId);
      } else if (entry.data) {
        this.show(entry, render(entry.data));
        this.schedule(buildId, entry);
      }
    });
    panel.webview.onDidReceiveMessage(async (m: Message) => {
      try {
        await this.onMessage(buildId, m);
      } catch (e) {
        showError('The action failed', e);
      }
    });
    panel.webview.html = shell('<p class="muted">Loading run…</p>');
    await this.load(buildId);
  }

  /** Reloads every open run (after an action elsewhere). */
  refreshAll(): void {
    this.entries.forEach((_, id) => void this.load(id));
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
      const data = await loadRun(conn, id);
      if (this.entries.get(id) !== entry) {
        return;
      }
      entry.data = data;
      entry.loadedAt = Date.now();
      entry.panel.title = `${data.build.definition.name} #${data.build.buildNumber}`;
      this.show(entry, render(data));
    } catch (e) {
      if (this.entries.get(id) === entry) {
        if (entry.data) {
          log.warn(`Could not refresh run ${id}: ${e instanceof Error ? e.message : String(e)}`);
        } else {
          entry.panel.webview.html = shell(`<p class="error">Could not load run ${id}.</p>`);
          entry.rendered = true;
          showError(`Could not load run ${id}`, e);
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

  private show(entry: Entry, body: string): void {
    if (entry.rendered && entry.panel.visible) {
      void entry.panel.webview.postMessage({ type: 'render', html: body });
    } else {
      entry.panel.webview.html = shell(body);
      entry.rendered = entry.panel.visible;
    }
  }

  /** Polls while the run is shown and not finished: quickly, as the Pipelines view does for running runs. */
  private schedule(id: number, entry: Entry): void {
    clearTimeout(entry.timer);
    const build = entry.data?.build;
    if (!build || build.status === 'completed' || !entry.panel.visible || this.entries.get(id) !== entry) {
      return;
    }
    const config = vscode.workspace.getConfiguration('adoWorkbench.pipelines');
    const waiting = entry.data?.approvals.some((a) => a.status === 'pending');
    const seconds = waiting
      ? Math.max(30, config.get<number>('idlePollIntervalSeconds') ?? 120)
      : Math.max(5, config.get<number>('pollIntervalSeconds') ?? 15);
    entry.timer = setTimeout(() => (vscode.window.state.focused ? void this.load(id) : this.schedule(id, entry)), seconds * 1000);
  }

  private async afterAction(id: number): Promise<void> {
    this.service.invalidate(id);
    await this.load(id);
    void this.service.refresh();
  }

  private async onMessage(id: number, m: Message): Promise<void> {
    const entry = this.entries.get(id);
    const data = entry?.data;
    const conn = this.connections.connection;
    if (!entry || !conn) {
      return;
    }
    if (m.type === 'refresh') {
      return this.load(id);
    }
    if (!data) {
      return;
    }
    const node = { kind: 'run' as const, build: data.build };
    const record = (rid: unknown) => data.records.find((r) => r.id === rid);
    const approval = (aid: unknown) => data.approvals.find((a) => a.id === aid);
    const stageOf = (aid: string) => data.stages.find((s) => s.approvalIds.includes(aid))?.record.name;
    switch (m.type) {
      case 'browser':
      case 'runAgain':
      case 'retry':
      case 'cancel': {
        const command = m.type === 'browser' ? 'openInBrowser' : m.type;
        await vscode.commands.executeCommand(`adoWorkbench.pipelines.${command}`, node);
        if (m.type !== 'browser') {
          await this.afterAction(id);
        }
        return;
      }
      case 'openLog': {
        const r = record(m.record);
        if (r) {
          await vscode.commands.executeCommand('adoWorkbench.pipelines.openLog', data.build, r);
        }
        return;
      }
      case 'openIssue': {
        const r = record(m.record);
        const issue = r?.issues?.[m.index];
        if (r && issue) {
          await vscode.commands.executeCommand('adoWorkbench.pipelines.openIssue', data.build, r, issue);
        }
        return;
      }
      case 'approve':
      case 'reject': {
        const a = approval(m.approval);
        if (a && (await decidePipelineApprovals(conn, [a], m.type === 'approve' ? 'approved' : 'rejected', approvalTitle(a, stageOf(a.id))))) {
          await this.afterAction(id);
        }
        return;
      }
      case 'reassign': {
        const a = approval(m.approval);
        if (a && (await reassignPipelineApproval(conn, a, approvalTitle(a, stageOf(a.id))))) {
          await this.afterAction(id);
        }
        return;
      }
      case 'approveAll': {
        const mine = data.approvals.filter((a) => a.status === 'pending' && data.mine.has(a.id));
        let chosen = mine;
        if (mine.length > 1) {
          const picks = await vscode.window.showQuickPick(
            mine.map((a) => ({ label: stageOf(a.id) ?? 'Stage', description: waitingOn(a).join(', '), picked: true, approval: a })),
            { title: `Approve stages of #${data.build.buildNumber}`, canPickMany: true, placeHolder: 'Tick the approvals to approve' },
          );
          if (!picks?.length) {
            return;
          }
          chosen = picks.map((p) => p.approval);
        }
        const what = chosen.length === 1 ? approvalTitle(chosen[0], stageOf(chosen[0].id)) : `${chosen.length} stages of #${data.build.buildNumber}`;
        if (await decidePipelineApprovals(conn, chosen, 'approved', what)) {
          await this.afterAction(id);
        }
        return;
      }
      case 'rerunStage': {
        const stage = data.stages.find((s) => s.record.id === m.stage);
        if (stage && (await rerunStage(conn, data.build, stage))) {
          await this.afterAction(id);
        }
        return;
      }
      case 'download': {
        const artifact = data.artifacts.find((a) => a.id === m.artifact);
        if (artifact) {
          await downloadArtifact(conn, artifact);
        }
        return;
      }
    }
  }
}

async function loadRun(conn: AdoConnection, id: number): Promise<RunData> {
  const [build, records] = await Promise.all([conn.client.getBuild(id), conn.client.getTimeline(id).catch(() => [] as TimelineRecord[])]);
  const stages = runStages(records);
  const approvalIds = stages.flatMap((s) => s.approvalIds);
  const [approvals, artifacts] = await Promise.all([
    conn.client.getPipelineApprovals(approvalIds).catch((e) => {
      log.warn(`Could not load the approvals of run ${id}: ${e instanceof Error ? e.message : String(e)}`);
      return [] as PipelineApproval[];
    }),
    conn.client.listArtifacts(id).catch(() => [] as BuildArtifact[]),
  ]);
  let mine = new Set<string>();
  if (approvals.some((a) => a.status === 'pending')) {
    const myPending = await conn.client.listMyPipelineApprovals(conn.user.id).catch(() => [] as PipelineApproval[]);
    mine = new Set(myPending.map((a) => a.id));
  }
  return { build, records, stages, approvals, mine, artifacts };
}

async function rerunStage(conn: AdoConnection, build: Build, stage: RunStage): Promise<boolean> {
  const options = stageRerunOptions(stage);
  if (!stage.refName || (!options.failedJobs && !options.allJobs)) {
    return false;
  }
  const choices = [
    ...(options.failedJobs ? [{ label: '$(debug-rerun) Rerun failed jobs', detail: 'Runs the jobs that failed or were canceled again.', all: false }] : []),
    { label: '$(refresh) Rerun all jobs', detail: 'Runs every job of the stage again.', all: true },
  ];
  const pick =
    choices.length === 1
      ? choices[0]
      : await vscode.window.showQuickPick(choices, { title: `Rerun ${stage.record.name} of #${build.buildNumber}` });
  if (!pick) {
    return false;
  }
  const ok = await vscode.window.showWarningMessage(
    `${pick.all ? 'Rerun all jobs of' : 'Rerun the failed jobs of'} ${stage.record.name}?`,
    { modal: true, detail: `${build.definition.name} #${build.buildNumber}. Stages that depend on it run again afterwards.` },
    'Rerun',
  );
  if (ok !== 'Rerun') {
    return false;
  }
  try {
    await conn.client.retryStage(build.id, stage.refName, pick.all);
    vscode.window.setStatusBarMessage(`$(sync) Re-running ${stage.record.name} of #${build.buildNumber}`, 5000);
    return true;
  } catch (e) {
    showError(`Could not rerun ${stage.record.name}`, e);
    return false;
  }
}

/** Saves an artifact as a zip, streaming it to disk with progress; the token never leaves Azure DevOps hosts. */
async function downloadArtifact(conn: AdoConnection, artifact: BuildArtifact): Promise<void> {
  const url = artifact.resource?.downloadUrl;
  if (!url || !/^https:\/\//i.test(url)) {
    const where = artifact.resource?.data;
    void vscode.window.showInformationMessage(
      where ? `${artifact.name} is on a file share and can't be downloaded here: ${where}` : `${artifact.name} can't be downloaded here.`,
    );
    return;
  }
  const downloads = join(homedir(), 'Downloads');
  const target = await vscode.window.showSaveDialog({
    title: `Download ${artifact.name}`,
    defaultUri: vscode.Uri.file(join(existsSync(downloads) ? downloads : homedir(), artifactFileName(artifact.name))),
    filters: { 'Zip archive': ['zip'] },
  });
  if (!target) {
    return;
  }
  const path = target.fsPath;
  try {
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: `Downloading ${artifact.name}`, cancellable: true },
      async (progress, token) => {
        const abort = new AbortController();
        const sub = token.onCancellationRequested(() => abort.abort());
        try {
          const res = await conn.client.downloadFile(url, abort.signal);
          const total = Number(res.headers.get('content-length')) || artifactSize(artifact);
          const out = createWriteStream(path);
          let received = 0;
          let reported = 0;
          try {
            if (res.body) {
              for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
                if (!out.write(chunk)) {
                  await new Promise<void>((resolve) => out.once('drain', () => resolve()));
                }
                received += chunk.length;
                if (total) {
                  const pct = Math.min(100, (received / total) * 100);
                  progress.report({ increment: pct - reported, message: `${formatBytes(received)} of ${formatBytes(total)}` });
                  reported = pct;
                } else {
                  progress.report({ message: formatBytes(received) });
                }
              }
            }
          } finally {
            await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
          }
        } finally {
          sub.dispose();
        }
      },
    );
  } catch (e) {
    await fsp.rm(path, { force: true }).catch(() => undefined);
    if (e instanceof Error && (e.name === 'AbortError' || /cancel|abort/i.test(e.message))) {
      return;
    }
    showError(`Could not download ${artifact.name}`, e);
    return;
  }
  const reveal = await vscode.window.showInformationMessage(`Downloaded ${artifact.name}.`, 'Reveal in File Explorer');
  if (reveal) {
    await vscode.commands.executeCommand('revealFileInOS', target);
  }
}

// ------------------------------------------------------------------ render

const STAGE_TONE: Record<RunStageKind, PaletteKey> = {
  succeeded: 'succeeded',
  partial: 'warning',
  failed: 'failed',
  canceled: 'neutral',
  skipped: 'neutral',
  running: 'running',
  queued: 'neutral',
  waiting: 'attention',
};

function statusIcon(kind: RunStageKind): string {
  switch (kind) {
    case 'succeeded':
      return ICONS.passCircle;
    case 'partial':
      return ICONS.warningCircle;
    case 'failed':
      return ICONS.errorCircle;
    case 'canceled':
      return ICONS.reset;
    case 'skipped':
      return ICONS.circle;
    case 'running':
      return ICONS.refresh.replace('class="icon"', 'class="icon spin"');
    case 'waiting':
    case 'queued':
      return ICONS.clock;
  }
}

function stageLabel(kind: RunStageKind): string {
  return kind === 'waiting' ? 'Waiting' : kind === 'queued' ? 'Not started' : STATUS_ICON[kind as StatusKind].label;
}

const MAX_JOBS = 8;

function approvalBlock(a: PipelineApproval, mine: boolean): string {
  if (a.status !== 'pending') {
    const outcome = approvalOutcome(a);
    const tone: PaletteKey = a.status === 'approved' ? 'succeeded' : a.status === 'rejected' ? 'failed' : 'neutral';
    return `<div class="gate tone-${tone}" title="${escapeHtml(outcome || a.status)}">${ICONS.person}<span class="ellipsis">Approval ${escapeHtml(a.status)}</span></div>`;
  }
  const who = waitingOn(a);
  const lines = [who.length ? `On ${who.join(', ')}` : 'Approval needed', waitingFor(a.createdOn)].filter(Boolean).join(' · ');
  const title = [a.instructions ? `Instructions: ${a.instructions}` : '', a.minRequiredApprovers ? `Needs ${a.minRequiredApprovers} approver(s)` : '']
    .filter(Boolean)
    .join('\n');
  return `<div class="gate pending tone-attention"${title ? ` title="${escapeHtml(title)}"` : ''}>
      <div class="gate-head">${ICONS.person}<span class="ellipsis">Approval needed</span></div>
      <div class="muted small-text ellipsis" title="${escapeHtml(lines)}">${escapeHtml(lines)}</div>
      ${
        mine
          ? `<div class="row"><button class="small primary" data-action="approve" data-approval="${escapeHtml(a.id)}">${ICONS.check}Approve</button><button class="small" data-action="reject" data-approval="${escapeHtml(a.id)}">${ICONS.close}Reject</button><button class="small link" data-action="reassign" data-approval="${escapeHtml(a.id)}" title="Reassign to someone in your teams">Reassign</button></div>`
          : ''
      }
    </div>`;
}

function stageCard(data: RunData, stage: RunStage): string {
  const kind = runStageKind(stage, data.approvals);
  const tone = STAGE_TONE[kind];
  const duration = formatDuration(stage.record.startTime, stage.record.finishTime);
  const approvals = data.approvals.filter((a) => stage.approvalIds.includes(a.id));
  const checks = stage.checks.map((c) => {
    const ck = c.state === 'inProgress' ? 'running' : recordStatusKind(c);
    return `<div class="check tone-${STATUS_ICON[ck].color}" title="${escapeHtml(c.name)}">${statusIcon(ck)}<span class="ellipsis">${escapeHtml(c.name)}</span></div>`;
  });
  const jobs = stage.jobs.slice(0, MAX_JOBS).map((j) => {
    const jk = recordStatusKind(j);
    const d = formatDuration(j.startTime, j.finishTime);
    return `<button class="job tone-${STATUS_ICON[jk].color}" data-action="openLog" data-record="${escapeHtml(j.id)}" title="${escapeHtml(`${j.name}: ${STATUS_ICON[jk].label}. Open its log.`)}">${statusIcon(jk)}<span class="ellipsis">${escapeHtml(j.name)}</span><span class="muted">${escapeHtml(d)}</span></button>`;
  });
  const more = stage.jobs.length > MAX_JOBS ? `<div class="muted small-text">+${stage.jobs.length - MAX_JOBS} more jobs</div>` : '';
  const rerun = stageRerunOptions(stage);
  return `<div class="stage tone-${tone}">
    <div class="stage-name ellipsis" title="${escapeHtml(stage.record.name)}">${escapeHtml(stage.record.name)}</div>
    <div class="stage-status">${statusIcon(kind)}<span>${escapeHtml(stageLabel(kind))}</span>${duration ? `<span class="muted">${escapeHtml(duration)}</span>` : ''}</div>
    ${approvals.map((a) => approvalBlock(a, data.mine.has(a.id))).join('')}
    ${checks.join('')}
    <div class="jobs">${jobs.join('') || (stage.record.result === 'skipped' ? '' : '<div class="muted small-text">No jobs yet</div>')}${more}</div>
    ${
      rerun.allJobs || rerun.failedJobs
        ? `<div class="row stage-foot"><button class="small" data-action="rerunStage" data-stage="${escapeHtml(stage.record.id)}">${ICONS.refresh}Rerun stage</button></div>`
        : ''
    }
  </div>`;
}

function issuesSection(data: RunData): string {
  const items: Array<{ record: TimelineRecord; issue: TimelineIssue; index: number }> = [];
  for (const r of data.records) {
    (r.issues ?? []).forEach((issue, index) => {
      if ((issue.type === 'error' || issue.type === 'warning') && r.type === 'Task') {
        items.push({ record: r, issue, index });
      }
    });
  }
  if (items.length === 0) {
    return '';
  }
  const errors = items.filter((i) => i.issue.type === 'error').length;
  const rows = items
    .sort((a, b) => (a.issue.type === b.issue.type ? 0 : a.issue.type === 'error' ? -1 : 1))
    .slice(0, 50)
    .map(
      ({ record, issue, index }) =>
        `<li><button class="issue tone-${issue.type === 'error' ? 'failed' : 'warning'}" data-action="openIssue" data-record="${escapeHtml(record.id)}" data-index="${index}">${
          issue.type === 'error' ? ICONS.errorCircle : ICONS.warningCircle
        }<span class="ellipsis" title="${escapeHtml(issue.message)}">${escapeHtml(issue.message.split('\n')[0])}</span><span class="muted ellipsis">${escapeHtml(record.name)}</span></button></li>`,
    );
  return `<section class="card"><h2>Errors and warnings <span class="badge">${items.length}</span>${
    errors ? `<span class="muted count">${errors} error${errors > 1 ? 's' : ''}</span>` : ''
  }</h2><ul class="plain">${rows.join('')}</ul>${items.length > 50 ? '<p class="muted">Showing the first 50.</p>' : ''}</section>`;
}

function artifactsSection(data: RunData): string {
  if (data.artifacts.length === 0) {
    return data.build.status === 'completed' ? '<section class="card"><h2>Artifacts</h2><p class="muted">This run published no artifacts.</p></section>' : '';
  }
  const rows = data.artifacts.map((a) => {
    const size = formatBytes(artifactSize(a));
    const kind = a.resource?.type === 'PipelineArtifact' ? 'Pipeline artifact' : a.resource?.type === 'Container' ? 'Build artifact' : (a.resource?.type ?? '');
    const downloadable = /^https:\/\//i.test(a.resource?.downloadUrl ?? '');
    return `<li>${ICONS.box}<span class="ellipsis artifact-name">${escapeHtml(a.name)}</span><span class="muted">${escapeHtml(
      [kind, size].filter(Boolean).join(' · '),
    )}</span>${downloadable ? `<button class="small" data-action="download" data-artifact="${a.id}">Download</button>` : ''}</li>`;
  });
  return `<section class="card"><h2>Artifacts <span class="badge">${data.artifacts.length}</span></h2><ul class="plain artifacts">${rows.join('')}</ul></section>`;
}

export function render(data: RunData): string {
  const { build } = data;
  const kind = buildStatusKind(build);
  const waiting = data.approvals.some((a) => a.status === 'pending');
  const status = waiting && build.status !== 'completed' ? pill('Waiting for approval', 'attention') : pill(STATUS_ICON[kind].label, STATUS_ICON[kind].color);
  const mine = data.approvals.filter((a) => a.status === 'pending' && data.mine.has(a.id));
  const canRetry = build.status === 'completed' && (build.result === 'failed' || build.result === 'partiallySucceeded' || build.result === 'canceled');
  const running = build.status !== 'completed';
  const who = build.requestedFor?.displayName;
  const meta = [
    branchChip(shortRef(build.sourceBranch)),
    build.sourceVersion ? `<span class="chip">${ICONS.file}${escapeHtml(build.sourceVersion.slice(0, 8))}</span>` : '',
    who ? `<span class="person">${avatar(who, { small: true })}${escapeHtml(who)}${build.reason ? `<span class="muted">· ${escapeHtml(reasonLabel(build.reason))}</span>` : ''}</span>` : '',
    `<span class="muted">${escapeHtml(
      [build.startTime ? `Started ${relativeTime(build.startTime)}` : `Queued ${relativeTime(build.queueTime)}`, formatDuration(build.startTime, build.finishTime)]
        .filter(Boolean)
        .join(' · '),
    )}</span>`,
  ].filter(Boolean);

  const stages = data.stages.length
    ? `<div class="stages">${data.stages.map((s) => stageCard(data, s)).join('<div class="arrow" aria-hidden="true"></div>')}</div>`
    : `<p class="muted">${kind === 'queued' ? 'Waiting for an agent…' : 'No stages or jobs.'}</p>`;

  return `
    <header class="page-header">
      <div class="muted crumbs">${escapeHtml(build.definition.name)}</div>
      <h1>#${escapeHtml(build.buildNumber)} ${status}</h1>
      <div class="meta">${meta.join('')}</div>
    </header>
    <div class="toolbar">
      ${mine.length ? `<button class="primary" data-action="approveAll">${ICONS.person}${mine.length > 1 ? `Approve multiple (${mine.length})` : 'Approve'}</button>` : ''}
      <button data-action="runAgain" title="Queue a new run of this pipeline on the same branch">${ICONS.play}Run again</button>
      ${canRetry ? `<button data-action="retry" title="Run the failed jobs of this run again">${ICONS.refresh}Rerun failed jobs</button>` : ''}
      ${running ? `<button data-action="cancel">${ICONS.stop}Cancel</button>` : ''}
      <span class="sep"></span>
      <button data-action="refresh" title="Refresh">${ICONS.refresh}Refresh</button>
      <button data-action="browser">${ICONS.external}Open in Browser</button>
    </div>
    <h2 class="section-title">Stages</h2>
    ${stages}
    ${issuesSection(data)}
    ${artifactsSection(data)}`;
}

function reasonLabel(reason: string): string {
  const labels: Record<string, string> = {
    manual: 'manually triggered',
    individualCI: 'CI trigger',
    batchedCI: 'CI trigger',
    pullRequest: 'pull request',
    schedule: 'scheduled',
    resourceTrigger: 'resource trigger',
  };
  return labels[reason] ?? reason;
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
.page-header h1 { font-size: 1.4em; font-weight: 600; margin: 2px 0 6px; display: flex; align-items: center; gap: 10px; }
.crumbs { font-size: 0.85em; }
.meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.meta .person { gap: 6px; }
.section-title { margin: 14px 0 8px; }
.stages { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 12px 0; margin-bottom: 16px; }
.arrow { width: 28px; align-self: center; height: 1.5px; background: var(--vscode-descriptionForeground); opacity: 0.55; margin-top: -40px; }
.stage { width: 250px; box-sizing: border-box; padding: 8px 12px 10px; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-top: 4px solid var(--tone);
  border-radius: var(--ado-card-radius); background: var(--vscode-editorWidget-background, var(--vscode-editor-background)); box-shadow: 0 1px 3px rgba(0,0,0,0.12); display: flex; flex-direction: column; gap: 4px; }
.stage-name { font-weight: 600; }
.stage-status { display: flex; align-items: center; gap: 6px; font-size: 0.9em; }
.stage-status > .icon { color: var(--tone); }
.gate { border: 1px solid color-mix(in srgb, var(--tone) 50%, transparent); background: color-mix(in srgb, var(--tone) 10%, transparent); border-radius: var(--ado-radius); padding: 4px 8px; font-size: 0.88em; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.gate:not(.pending) { flex-direction: row; align-items: center; gap: 6px; }
.gate .icon { color: var(--tone); }
.gate-head { display: flex; align-items: center; gap: 6px; font-weight: 600; }
.check { display: flex; align-items: center; gap: 6px; font-size: 0.85em; min-width: 0; } .check .icon { color: var(--tone); }
.jobs { display: flex; flex-direction: column; gap: 1px; }
button.job, button.issue { background: none; border: none; color: inherit; padding: 2px 4px; margin: 0 -4px; width: calc(100% + 8px); justify-content: flex-start; gap: 6px; font-size: 0.88em; border-radius: var(--ado-radius); min-width: 0; text-align: left; }
button.job:hover, button.issue:hover { background: var(--vscode-list-hoverBackground); }
button.job .icon, button.issue .icon { color: var(--tone); }
button.job .muted { margin-left: auto; flex: none; }
button.issue .muted { margin-left: auto; max-width: 30%; }
.small-text { font-size: 0.82em; }
.row { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }
.stage-foot { margin-top: 6px; }
button.small { padding: 1px 7px; font-size: 0.82em; gap: 4px; } button.small .icon { width: 12px; height: 12px; }
button.link { background: none; border: none; color: var(--vscode-textLink-foreground); padding: 1px 4px; }
.artifacts li { gap: 8px; } .artifact-name { font-weight: 600; } .artifacts .muted { margin-left: auto; } .artifacts button { flex: none; }
.spin { animation: spin 1.4s linear infinite; } @keyframes spin { to { transform: rotate(360deg); } }
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) { return; }
  ev.preventDefault();
  const d = el.dataset;
  vscode.postMessage({
    type: d.action, record: d.record, approval: d.approval, stage: d.stage,
    index: d.index === undefined ? undefined : Number(d.index),
    artifact: d.artifact === undefined ? undefined : Number(d.artifact),
  });
});
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || m.type !== 'render' || typeof m.html !== 'string') { return; }
  const y = window.scrollY;
  document.getElementById('root').innerHTML = m.html;
  window.scrollTo(0, y);
});
`;

export type { RunData };
