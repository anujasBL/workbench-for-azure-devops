import * as vscode from 'vscode';
import { isAdoError } from '../api/errors';
import { TeamSettingsIteration, WebApiTeam, WorkItem } from '../api/types';
import { ConnectionManager } from '../connection';
import { colorId, hoverDot, stateKey, workItemTypeKey } from '../util/adoTheme';
import { log } from '../util/log';
import { workItemIcon } from '../workitems/workItemModel';
import {
  chooseTeam,
  dateRange,
  groupByPerson,
  groupByState,
  hours,
  idsFromRelations,
  onlyMine,
  parentsFromRelations,
  SPRINT_FIELDS,
  SprintGroup,
  SprintItem,
  sprintTotals,
  toSprintItems,
  workingDaysLeft,
} from './sprintModel';

export type SprintTreeNode =
  | { kind: 'group'; group: SprintGroup }
  /** Same shape as Work Items view items, so the work item commands accept it. */
  | { kind: 'item'; item: WorkItem; sprint: SprintItem }
  | { kind: 'message'; text: string; icon?: string; command?: vscode.Command };

export interface SprintData {
  team: WebApiTeam;
  iteration?: TeamSettingsIteration;
  items: SprintItem[];
  loadedAt: number;
}

const MAX_ITEMS = 1000;

/** The team's current sprint, grouped like the columns of a taskboard. */
export class SprintTreeProvider implements vscode.TreeDataProvider<SprintTreeNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<SprintTreeNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly dataEmitter = new vscode.EventEmitter<SprintData | undefined>();
  /** Fires after each load, with undefined when there is nothing to show. */
  readonly onDidLoad = this.dataEmitter.event;
  private readonly disposables: vscode.Disposable[] = [];
  private loading: Promise<SprintData | undefined> | undefined;
  private _data: SprintData | undefined;
  private _onlyMine: boolean;
  private _groupBy: 'state' | 'person';

  constructor(
    private readonly connections: ConnectionManager,
    private readonly state: vscode.Memento,
  ) {
    this._onlyMine = state.get<boolean>('adoWorkbench.sprint.onlyMine') ?? false;
    void vscode.commands.executeCommand('setContext', 'adoWorkbench.sprint.onlyMine', this._onlyMine);
    this._groupBy = state.get<'state' | 'person'>('adoWorkbench.sprint.groupBy') === 'person' ? 'person' : 'state';
    void vscode.commands.executeCommand('setContext', 'adoWorkbench.sprint.groupBy', this._groupBy);
    this.disposables.push(this.emitter, this.dataEmitter, connections.onDidChange(() => this.refresh()));
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
  }

  get data(): SprintData | undefined {
    return this._data;
  }

  get showingOnlyMine(): boolean {
    return this._onlyMine;
  }

  async setOnlyMine(value: boolean): Promise<void> {
    this._onlyMine = value;
    await this.state.update('adoWorkbench.sprint.onlyMine', value);
    void vscode.commands.executeCommand('setContext', 'adoWorkbench.sprint.onlyMine', value);
    this.dataEmitter.fire(this._data);
    this.emitter.fire(undefined);
  }

  async setGroupBy(value: 'state' | 'person'): Promise<void> {
    this._groupBy = value;
    await this.state.update('adoWorkbench.sprint.groupBy', value);
    void vscode.commands.executeCommand('setContext', 'adoWorkbench.sprint.groupBy', value);
    this.emitter.fire(undefined);
  }

  refresh(): void {
    this.loading = undefined;
    this.emitter.fire(undefined);
  }

  teamKey(): string | undefined {
    const conn = this.connections.connection;
    return conn ? `adoWorkbench.sprint.team:${conn.remote.organization}/${conn.repo.project.id}`.toLowerCase() : undefined;
  }

  getTreeItem(node: SprintTreeNode): vscode.TreeItem {
    switch (node.kind) {
      case 'group': {
        const g = node.group;
        const item = new vscode.TreeItem(
          g.person?.isMe ? `${g.label} (me)` : g.label,
          g.category === 'completed' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded,
        );
        item.id = `group:${g.key}`;
        if (g.category) {
          const remaining = g.items.reduce((sum, i) => sum + (i.remaining ?? 0), 0);
          item.description = `${g.items.length}${remaining && g.category !== 'completed' ? ` · ${hours(remaining)}` : ''}`;
          item.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor(colorId(stateKey(g.category))));
        } else {
          // Per person: open items and hours left, as a quick look at who has what.
          const open = g.items.filter((i) => i.category !== 'completed');
          const remaining = open.reduce((sum, i) => sum + (i.remaining ?? 0), 0);
          item.description = [`${open.length} open`, remaining ? hours(remaining) : undefined, `${g.items.length - open.length} done`]
            .filter(Boolean)
            .join(' · ');
          item.iconPath = new vscode.ThemeIcon(g.person?.id || g.person?.name ? 'adoWorkbench-person' : 'circle-slash');
        }
        return item;
      }
      case 'item':
        return this.itemNode(node.sprint);
      case 'message': {
        const item = new vscode.TreeItem(node.text);
        item.iconPath = node.icon ? new vscode.ThemeIcon(node.icon) : undefined;
        item.command = node.command;
        return item;
      }
    }
  }

  private itemNode(s: SprintItem): vscode.TreeItem {
    const item = new vscode.TreeItem(`${s.id} ${s.title}`, vscode.TreeItemCollapsibleState.None);
    item.id = `sprint:${s.id}`;
    const parts = [s.state];
    if (!this._onlyMine && this._groupBy === 'state') {
      parts.push(s.assignedTo ?? 'Unassigned');
    }
    if (s.remaining !== undefined && s.category !== 'completed') {
      parts.push(hours(s.remaining));
    }
    item.description = parts.join(' · ');
    const typeKey = workItemTypeKey(s.type);
    item.iconPath = new vscode.ThemeIcon(workItemIcon(s.type), new vscode.ThemeColor(colorId(typeKey)));

    const md = new vscode.MarkdownString(undefined, true);
    md.supportHtml = true;
    md.appendMarkdown(`${hoverDot(typeKey)} **`).appendText(`${s.type} ${s.id}`).appendMarkdown('** ').appendText(s.title);
    md.appendMarkdown(`\n\n${hoverDot(stateKey(s.category))} `).appendText(s.state);
    md.appendMarkdown('\n\n').appendText(`Assigned to: ${s.assignedTo ?? 'nobody'}`);
    if (s.remaining !== undefined) {
      md.appendMarkdown('\n\n').appendText(`Remaining work: ${hours(s.remaining)}`);
    }
    if (s.priority !== undefined) {
      md.appendMarkdown('\n\n').appendText(`Priority: ${s.priority}`);
    }
    const parent = s.parentId ? this._data?.items.find((i) => i.id === s.parentId) : undefined;
    if (parent) {
      md.appendMarkdown('\n\n').appendText(`Parent: ${parent.type} ${parent.id} ${parent.title}`);
    }
    item.tooltip = md;
    item.contextValue = 'sprintItem';
    item.command = { command: 'adoWorkbench.workItems.open', title: 'Open Work Item', arguments: [s.id] };
    return item;
  }

  async getChildren(node?: SprintTreeNode): Promise<SprintTreeNode[]> {
    if (node?.kind === 'group') {
      return node.group.items.map((s) => ({ kind: 'item', item: s.item, sprint: s }));
    }
    if (node) {
      return [];
    }
    const conn = this.connections.connection;
    if (!conn) {
      return [];
    }
    let data: SprintData | undefined;
    try {
      this.loading ??= this.load();
      data = await this.loading;
    } catch (e) {
      this.loading = undefined;
      this._data = undefined;
      this.dataEmitter.fire(undefined);
      log.error('Could not load the current sprint', e);
      const forbidden = isAdoError(e) && (e.kind === 'forbidden' || e.kind === 'auth');
      return [
        {
          kind: 'message',
          icon: 'error',
          text: forbidden
            ? 'No access to teams or sprints. A token needs Project and Team (read) and Work Items (read).'
            : `Could not load the sprint: ${isAdoError(e) ? e.userMessage : e instanceof Error ? e.message : String(e)}`,
        },
      ];
    }
    if (!data) {
      return [
        {
          kind: 'message',
          icon: 'info',
          text: 'You are not in a team of this project. Select a team.',
          command: { command: 'adoWorkbench.sprint.selectTeam', title: 'Select Team' },
        },
      ];
    }
    if (!data.iteration) {
      return [
        {
          kind: 'message',
          icon: 'info',
          text: `${data.team.name} has no sprint covering today.`,
          command: { command: 'adoWorkbench.sprint.selectTeam', title: 'Select Team' },
        },
      ];
    }
    const me = conn.user;
    const items = this._onlyMine ? onlyMine(data.items, me) : data.items;
    if (items.length === 0) {
      return [{ kind: 'message', icon: 'info', text: this._onlyMine ? 'Nothing in this sprint is assigned to you' : 'This sprint is empty' }];
    }
    const groups = this._groupBy === 'person' ? groupByPerson(items, me) : groupByState(items);
    return groups.map((group) => ({ kind: 'group', group }));
  }

  private async load(): Promise<SprintData | undefined> {
    const conn = this.connections.connection;
    if (!conn) {
      return undefined;
    }
    const key = this.teamKey();
    const remembered = key ? this.state.get<string>(key) : undefined;
    let teams = await conn.client.listTeams(true);
    if (remembered && !teams.some((t) => t.id === remembered)) {
      // A team picked from all teams, which the user is not a member of.
      teams = await conn.client.listTeams(false);
    }
    const team = chooseTeam(teams, remembered, conn.repo.project.name);
    if (!team) {
      this.publish(undefined);
      return undefined;
    }
    const iteration = await conn.client.getCurrentIteration(team.id);
    let items: SprintItem[] = [];
    if (iteration) {
      const relations = await conn.client.getIterationWorkItems(team.id, iteration.id);
      const ids = idsFromRelations(relations).slice(0, MAX_ITEMS);
      const workItems = ids.length ? await conn.client.getWorkItems(ids, SPRINT_FIELDS) : [];
      items = toSprintItems(workItems, parentsFromRelations(relations));
    }
    if (conn !== this.connections.connection) {
      return undefined; // connection changed while loading
    }
    const data: SprintData = { team, iteration, items, loadedAt: Date.now() };
    this.publish(data);
    return data;
  }

  private publish(data: SprintData | undefined): void {
    this._data = data;
    this.dataEmitter.fire(data);
  }

  /** One line for the top of the view: dates, days left and progress. */
  summary(): string | undefined {
    const d = this._data;
    if (!d?.iteration) {
      return undefined;
    }
    const conn = this.connections.connection;
    const items = this._onlyMine && conn ? onlyMine(d.items, conn.user) : d.items;
    const totals = sprintTotals(items);
    const days = workingDaysLeft(d.iteration, new Date());
    return [
      d.team.name,
      dateRange(d.iteration),
      days === undefined ? undefined : days === 0 ? 'last day passed' : `${days} working day${days === 1 ? '' : 's'} left`,
      `${totals.done}/${totals.total} done`,
      totals.remaining ? `${hours(totals.remaining)} remaining` : undefined,
      this._onlyMine ? 'only mine' : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
  }
}
