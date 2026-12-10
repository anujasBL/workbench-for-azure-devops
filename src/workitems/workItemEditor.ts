import * as vscode from 'vscode';
import { WorkItem } from '../api/types';
import { AdoConnection, ConnectionManager } from '../connection';
import { showError } from '../util/errors';
import { log } from '../util/log';
import { WorkItemActions } from './workItemActions';
import {
  addLinkOps,
  ClassificationEntry,
  creatableTypes,
  flattenClassification,
  groupIterations,
  hasLink,
  hasRichFormatting,
  joinTags,
  LINK_ORDER,
  LINK_TYPES,
  LinkKind,
  looksLikeAccountName,
  newWorkItemOps,
  parentLink,
  parseTags,
  peopleFromTeams,
  Person,
  removeLinkOps,
  sameTags,
  setFieldOps,
  suggestedChildType,
  tagProblem,
  titleProblem,
  TITLE_MAX,
  workItemApiUrl,
  workItemLinks,
} from './workItemEditModel';
import { field, textToCommentHtml, workItemIcon } from './workItemModel';
import { pickWorkItem } from './workItemSearch';

export interface CreateOptions {
  /** Create a child of this item: it gets the parent link, area and iteration. */
  parentId?: number;
  /** Offer to put the new item in this sprint (field format, "Project\Sprint 1"). */
  iterationPath?: string;
  iterationName?: string;
}

/** Team members change rarely; this saves a round of requests per edit. */
const PEOPLE_TTL_MS = 10 * 60_000;

function excludedStates(): readonly string[] {
  return vscode.workspace.getConfiguration('adoWorkbench.workItems').get<string[]>('excludedStates') ?? [];
}

function label(item: WorkItem): string {
  return `${field(item, 'System.WorkItemType')} ${item.id}`;
}

function dateRange(e: ClassificationEntry): string | undefined {
  if (!e.startDate || !e.finishDate) {
    return undefined;
  }
  const fmt = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${fmt(e.startDate)} – ${fmt(e.finishDate)}`;
}

/**
 * Creating work items, editing their fields and linking them to each other.
 * Every edit re-reads the item and sends its revision with a "test" operation,
 * so a change made meanwhile by someone else is never overwritten.
 */
export class WorkItemEditor {
  private people?: { key: string; at: number; list: Person[] };

  constructor(
    private readonly connections: ConnectionManager,
    private readonly actions: WorkItemActions,
    private readonly open: (id: number) => Promise<unknown>,
  ) {}

  private conn(): AdoConnection | undefined {
    const conn = this.connections.connection;
    if (!conn) {
      void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
    }
    return conn;
  }

  // ------------------------------------------------------------------ create

  async create(opts: CreateOptions = {}): Promise<number | undefined> {
    const conn = this.conn();
    if (!conn) {
      return undefined;
    }
    try {
      const [types, categories, parent] = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Window, title: 'Loading work item types' },
        () =>
          Promise.all([
            conn.client.listWorkItemTypes(),
            conn.client.listWorkItemTypeCategories(),
            opts.parentId !== undefined ? conn.client.getWorkItem(opts.parentId) : Promise.resolve(undefined),
          ]),
      );
      const parentType = parent ? field(parent, 'System.WorkItemType') : undefined;
      const suggested = parentType ? suggestedChildType(parentType, categories) : undefined;
      const list = creatableTypes(types, categories);
      if (!list.length) {
        void vscode.window.showWarningMessage('This project has no work item types you can create.');
        return undefined;
      }
      const ordered = suggested ? [...list.filter((t) => t.name === suggested), ...list.filter((t) => t.name !== suggested)] : list;
      const where = parent ? ` under ${label(parent)}` : opts.iterationName ? ` in ${opts.iterationName}` : '';
      const typePick = await vscode.window.showQuickPick(
        ordered.map((t) => ({
          label: `$(${workItemIcon(t.name)}) ${t.name}`,
          description: t.name === suggested ? 'suggested' : undefined,
          type: t.name,
        })),
        { title: `New work item${where}`, placeHolder: 'Type of work item' },
      );
      if (!typePick) {
        return undefined;
      }
      const type = typePick.type;
      const title = await vscode.window.showInputBox({
        title: `New ${type}${where}`,
        prompt: parent ? `Parent: ${label(parent)} ${field(parent, 'System.Title')}` : undefined,
        placeHolder: 'Title',
        validateInput: titleProblem,
        ignoreFocusOut: true,
      });
      if (title === undefined) {
        return undefined;
      }

      const me = conn.user.uniqueName ?? conn.user.displayName;
      const parentAssignedToMe = (parent?.fields?.['System.AssignedTo'] as { id?: string } | undefined)?.id === conn.user.id;
      const parentIteration = parent ? field(parent, 'System.IterationPath') : '';
      type Option = vscode.QuickPickItem & { key: 'assign' | 'sprint' | 'open' };
      const options: Option[] = [
        { key: 'assign', label: '$(account) Assign to me', picked: !!opts.iterationPath || parentAssignedToMe },
        ...(opts.iterationPath && opts.iterationPath !== parentIteration
          ? [{ key: 'sprint' as const, label: `$(calendar) Add to ${opts.iterationName ?? opts.iterationPath}`, picked: true }]
          : []),
        { key: 'open', label: '$(go-to-file) Open it after creating', picked: true },
      ];
      const chosen = await vscode.window.showQuickPick(options, {
        title: `Create ${type}: ${title.trim()}`,
        placeHolder: [
          parent ? `Parent ${parent.id}` : undefined,
          parent && field(parent, 'System.AreaPath') ? `area ${field(parent, 'System.AreaPath')}` : undefined,
          'press Enter to create',
        ]
          .filter(Boolean)
          .join(' · '),
        canPickMany: true,
        ignoreFocusOut: true,
      });
      if (!chosen) {
        return undefined;
      }
      const has = (k: Option['key']) => chosen.some((o) => o.key === k);
      const ops = newWorkItemOps({
        title,
        parentUrl: parent ? workItemApiUrl(conn.remote.orgUrl, parent.id) : undefined,
        areaPath: parent ? field(parent, 'System.AreaPath') || undefined : undefined,
        iterationPath: has('sprint') ? opts.iterationPath : parentIteration || undefined,
        assignedTo: has('assign') ? me : undefined,
      });
      const created = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Creating ${type}` },
        () => conn.client.createWorkItem(type, ops),
      );
      vscode.window.setStatusBarMessage(`$(check) Created ${type} ${created.id}`, 5000);
      this.actions.notifyChanged(created.id);
      if (parent) {
        this.actions.notifyChanged(parent.id);
      }
      if (has('open')) {
        await this.open(created.id);
      }
      return created.id;
    } catch (e) {
      showError('Could not create the work item', e);
      return undefined;
    }
  }

  // ------------------------------------------------------------------ fields

  /** Edit Field…: one menu for every edit, for the Command Palette and the item view. */
  async editField(id: number): Promise<void> {
    const edits: Array<vscode.QuickPickItem & { command: string }> = [
      { label: '$(edit) Title', command: 'adoWorkbench.workItems.editTitle' },
      { label: '$(account) Assigned To', command: 'adoWorkbench.workItems.reassign' },
      { label: '$(arrow-swap) State', command: 'adoWorkbench.workItems.changeState' },
      { label: '$(list-ordered) Priority', command: 'adoWorkbench.workItems.setPriority' },
      { label: '$(clock) Remaining Work', command: 'adoWorkbench.workItems.setRemainingWork' },
      { label: '$(tag) Tags', command: 'adoWorkbench.workItems.editTags' },
      { label: '$(calendar) Iteration', command: 'adoWorkbench.workItems.setIteration' },
      { label: '$(symbol-namespace) Area', command: 'adoWorkbench.workItems.setArea' },
      { label: '$(note) Description', command: 'adoWorkbench.workItems.editDescription' },
    ];
    const pick = await vscode.window.showQuickPick(edits, { title: `Edit work item ${id}` });
    if (pick) {
      await vscode.commands.executeCommand(pick.command, id);
    }
  }

  private async patchField(conn: AdoConnection, item: WorkItem, name: string, value: unknown, done: string): Promise<void> {
    const ops = setFieldOps(item.rev, name, value, item.fields?.[name] !== undefined);
    if (!ops.some((o) => o.op !== 'test')) {
      return; // nothing to change
    }
    await conn.client.updateWorkItem(item.id, ops);
    vscode.window.setStatusBarMessage(`$(check) ${done}`, 4000);
    this.actions.notifyChanged(item.id);
  }

  async editTitle(id: number): Promise<void> {
    const conn = this.conn();
    if (!conn) {
      return;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const current = field(item, 'System.Title');
      const title = await vscode.window.showInputBox({
        title: `Title of ${label(item)}`,
        value: current,
        prompt: `At most ${TITLE_MAX} characters`,
        validateInput: titleProblem,
        ignoreFocusOut: true,
      });
      if (title === undefined || title.trim() === current) {
        return;
      }
      await this.patchField(conn, item, 'System.Title', title.trim(), `Renamed ${id}`);
    } catch (e) {
      showError(`Could not change the title of ${id}`, e);
    }
  }

  private async teamPeople(conn: AdoConnection): Promise<Person[]> {
    const key = `${conn.remote.orgUrl}/${conn.repo.project.id}`;
    if (this.people?.key === key && Date.now() - this.people.at < PEOPLE_TTL_MS) {
      return this.people.list;
    }
    const teams = (await conn.client.listTeams(true)).slice(0, 10);
    const members = (await Promise.all(teams.map((t) => conn.client.getTeamMembers(t.id).catch(() => [])))).flat();
    const list = peopleFromTeams(members);
    this.people = { key, at: Date.now(), list };
    return list;
  }

  /** Assigns the item to anyone in your teams, to an account typed by hand, or to nobody. */
  async reassign(id: number): Promise<void> {
    const conn = this.conn();
    if (!conn) {
      return;
    }
    try {
      const [item, people] = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Loading people' }, () =>
        Promise.all([
          conn.client.getWorkItem(id),
          this.teamPeople(conn).catch((e) => {
            log.warn(`Could not list team members: ${e instanceof Error ? e.message : String(e)}`);
            return [] as Person[];
          }),
        ]),
      );
      const current = item.fields?.['System.AssignedTo'] as { id?: string; displayName?: string } | undefined;
      type Pick = vscode.QuickPickItem & { value?: string; other?: boolean };
      const items: Pick[] = [];
      if (current?.id !== conn.user.id) {
        items.push({ label: '$(account) Assign to me', value: conn.user.uniqueName ?? conn.user.displayName });
      }
      if (current) {
        items.push({ label: '$(circle-slash) Unassigned', value: '' });
      }
      if (people.length) {
        items.push({ label: 'Your teams', kind: vscode.QuickPickItemKind.Separator });
        for (const p of people) {
          items.push({
            label: p.displayName,
            description: [p.uniqueName, p.id === current?.id ? '(assigned)' : ''].filter(Boolean).join(' '),
            value: p.id === current?.id ? undefined : p.uniqueName,
          });
        }
      }
      items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
      items.push({ label: '$(mail) Someone else…', description: 'Type their email', other: true });
      const pick = await vscode.window.showQuickPick(items, {
        title: `Assign ${label(item)}`,
        placeHolder: current?.displayName ? `Assigned to ${current.displayName}` : 'Unassigned',
        matchOnDescription: true,
      });
      if (!pick) {
        return;
      }
      let value = pick.value;
      if (pick.other) {
        value = await vscode.window.showInputBox({
          title: `Assign ${label(item)} to`,
          prompt: 'Their sign-in email (or DOMAIN\\user). They need access to this project.',
          validateInput: (v) => (looksLikeAccountName(v) ? undefined : 'Enter an email address'),
          ignoreFocusOut: true,
        });
        value = value?.trim();
      }
      if (value === undefined) {
        return;
      }
      await this.patchField(conn, item, 'System.AssignedTo', value, value ? `Assigned ${id} to ${pick.other ? value : pick.label.replace(/^\$\([^)]*\)\s*/, '')}` : `Unassigned ${id}`);
    } catch (e) {
      showError(`Could not assign work item ${id}`, e);
    }
  }

  /** Tags: tick existing ones, untick to remove, or type a new one. */
  async editTags(id: number): Promise<void> {
    const conn = this.conn();
    if (!conn) {
      return;
    }
    try {
      const [item, projectTags] = await Promise.all([
        conn.client.getWorkItem(id),
        conn.client.listTags().catch(() => []),
      ]);
      const current = parseTags(field(item, 'System.Tags'));
      const result = await pickTags(`Tags of ${label(item)}`, current, projectTags.map((t) => t.name));
      if (!result || sameTags(result, current)) {
        return;
      }
      await this.patchField(conn, item, 'System.Tags', joinTags(result), result.length ? `Tags of ${id}: ${joinTags(result)}` : `Removed tags from ${id}`);
    } catch (e) {
      showError(`Could not change the tags of ${id}`, e);
    }
  }

  async setIteration(id: number): Promise<void> {
    return this.setClassification(id, 'iterations');
  }

  async setArea(id: number): Promise<void> {
    return this.setClassification(id, 'areas');
  }

  private async setClassification(id: number, group: 'areas' | 'iterations'): Promise<void> {
    const conn = this.conn();
    if (!conn) {
      return;
    }
    const fieldName = group === 'areas' ? 'System.AreaPath' : 'System.IterationPath';
    const noun = group === 'areas' ? 'area' : 'iteration';
    try {
      const [item, root] = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: `Loading ${group}` }, () =>
        Promise.all([conn.client.getWorkItem(id), conn.client.getClassificationTree(group)]),
      );
      const current = field(item, fieldName);
      const entries = flattenClassification(root);
      type Pick = vscode.QuickPickItem & { path?: string };
      const toPick = (e: ClassificationEntry, asPath: boolean): Pick => ({
        label: `${e.path === current ? '$(check) ' : ''}${asPath ? e.path : e.name}`,
        description: asPath ? undefined : [dateRange(e), e.path].filter(Boolean).join(' · '),
        path: e.path,
      });
      let items: Pick[];
      if (group === 'iterations') {
        const g = groupIterations(entries, new Date());
        const section = (title: string, list: ClassificationEntry[], asPath = false): Pick[] =>
          list.length ? [{ label: title, kind: vscode.QuickPickItemKind.Separator }, ...list.map((e) => toPick(e, asPath))] : [];
        items = [
          ...section('Current', g.current),
          ...section('Upcoming', g.upcoming),
          ...section('Backlog and folders', g.undated, true),
          ...section('Past', g.past),
        ];
      } else {
        items = entries.map((e) => toPick(e, true));
      }
      const pick = await vscode.window.showQuickPick(items, {
        title: `Move ${label(item)} to ${group === 'areas' ? 'area' : 'iteration'}`,
        placeHolder: current ? `Now: ${current}` : undefined,
        matchOnDescription: true,
      });
      if (!pick?.path || pick.path === current) {
        return;
      }
      await this.patchField(conn, item, fieldName, pick.path, `${id} moved to ${pick.path}`);
    } catch (e) {
      showError(`Could not change the ${noun} of ${id}`, e);
    }
  }

  /**
   * Saves a plain text description (from the item view). Warns first when the
   * current description has formatting that plain text would drop.
   */
  async saveDescription(id: number, text: string): Promise<boolean> {
    const conn = this.conn();
    if (!conn) {
      return false;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const current = field(item, 'System.Description');
      if (hasRichFormatting(current)) {
        const replace = 'Replace';
        const answer = await vscode.window.showWarningMessage(
          `The description of ${label(item)} has formatting (such as links, lists, images or bold text). Saving from VS Code replaces it with plain text.`,
          { modal: true },
          replace,
        );
        if (answer !== replace) {
          return false;
        }
      }
      await this.patchField(conn, item, 'System.Description', text.trim() ? textToCommentHtml(text.trim()) : '', `Saved the description of ${id}`);
      return true;
    } catch (e) {
      showError(`Could not save the description of ${id}`, e);
      return false;
    }
  }

  // ------------------------------------------------------------------- links

  async addLink(id: number, kind?: LinkKind): Promise<void> {
    const conn = this.conn();
    if (!conn) {
      return;
    }
    try {
      if (!kind) {
        const pick = await vscode.window.showQuickPick(
          LINK_ORDER.map((k) => ({ label: LINK_TYPES[k].label, detail: LINK_TYPES[k].detail, linkKind: k })),
          { title: `Add a link to work item ${id}`, placeHolder: 'Link type' },
        );
        kind = pick?.linkKind;
      }
      if (!kind) {
        return;
      }
      const type = LINK_TYPES[kind];
      const targetId = await pickWorkItem(conn, {
        title: `${type.label} of work item ${id}`,
        excludeIds: [id],
        excludedStates,
        openInBrowser: (x) => this.actions.openInBrowser(x),
      });
      if (targetId === undefined) {
        return;
      }
      // "B is a child of A" is stored on B as its parent, which is where the one-parent rule applies.
      const [subjectId, objectId, rel] =
        kind === 'child' ? [targetId, id, LINK_TYPES.parent.rel] : [id, targetId, type.rel];
      const subject = await conn.client.getWorkItem(subjectId);
      if (hasLink(subject, rel, objectId)) {
        void vscode.window.showInformationMessage(`Work item ${id} already has that link to ${targetId}.`);
        return;
      }
      let replaceIndex: number | undefined;
      if (rel === LINK_TYPES.parent.rel) {
        const existing = parentLink(subject);
        if (existing) {
          const replace = 'Replace Parent';
          const answer = await vscode.window.showWarningMessage(
            `${label(subject)} already has parent ${existing.id}. An item has only one parent. Make ${objectId} its parent instead?`,
            { modal: true },
            replace,
          );
          if (answer !== replace) {
            return;
          }
          replaceIndex = existing.index;
        }
      }
      await conn.client.updateWorkItem(subjectId, addLinkOps(subject.rev, rel, workItemApiUrl(conn.remote.orgUrl, objectId), replaceIndex));
      vscode.window.setStatusBarMessage(`$(link) ${targetId} is now ${type.label.toLowerCase()} of ${id}`, 4000);
      this.actions.notifyChanged(id);
      this.actions.notifyChanged(targetId);
    } catch (e) {
      showError(`Could not link work item ${id}`, e);
    }
  }

  async removeLink(id: number): Promise<void> {
    const conn = this.conn();
    if (!conn) {
      return;
    }
    try {
      const item = await conn.client.getWorkItem(id);
      const links = workItemLinks(item);
      if (!links.length) {
        void vscode.window.showInformationMessage(`Work item ${id} has no links to other work items.`);
        return;
      }
      const targets = await conn.client.getWorkItems(links.map((l) => l.id)).catch(() => [] as WorkItem[]);
      const byId = new Map(targets.map((w) => [w.id, w]));
      const picks = await vscode.window.showQuickPick(
        links.map((l) => {
          const w = byId.get(l.id);
          return {
            label: `$(${workItemIcon(w ? field(w, 'System.WorkItemType') : '')}) ${l.id} ${w ? field(w, 'System.Title') : ''}`.trim(),
            description: [l.label, w ? field(w, 'System.State') : ''].filter(Boolean).join(' · '),
            link: l,
          };
        }),
        { title: `Remove links from work item ${id}`, canPickMany: true, matchOnDescription: true },
      );
      if (!picks?.length) {
        return;
      }
      const remove = 'Remove';
      const answer = await vscode.window.showWarningMessage(
        picks.length === 1
          ? `Remove the ${picks[0].link.label.toLowerCase()} link from ${id} to ${picks[0].link.id}?`
          : `Remove ${picks.length} links from work item ${id}?`,
        { modal: true, detail: 'The linked work items are not changed or deleted.' },
        remove,
      );
      if (answer !== remove) {
        return;
      }
      await conn.client.updateWorkItem(id, removeLinkOps(item.rev, picks.map((p) => p.link.index)));
      vscode.window.setStatusBarMessage(`$(check) Removed ${picks.length} link${picks.length > 1 ? 's' : ''} from ${id}`, 4000);
      this.actions.notifyChanged(id);
      picks.forEach((p) => this.actions.notifyChanged(p.link.id));
    } catch (e) {
      showError(`Could not remove links from work item ${id}`, e);
    }
  }
}

/** A multi-select tag picker that also lets you type a new tag. */
function pickTags(title: string, current: readonly string[], known: readonly string[]): Promise<string[] | undefined> {
  type TagPick = vscode.QuickPickItem & { tag: string; isNew?: boolean };
  const qp = vscode.window.createQuickPick<TagPick>();
  qp.title = title;
  qp.placeholder = 'Tick tags to keep or add, untick to remove. Type to find or create a tag.';
  qp.canSelectMany = true;
  const lower = (s: string) => s.toLowerCase();
  const base: TagPick[] = [];
  const seen = new Set<string>();
  for (const t of [...current, ...[...known].sort((a, b) => a.localeCompare(b))]) {
    if (!seen.has(lower(t))) {
      seen.add(lower(t));
      base.push({ label: t, tag: t });
    }
  }
  const selected = new Set(current.map(lower));
  const render = (newItem?: TagPick) => {
    const items = newItem ? [newItem, ...base] : [...base];
    qp.items = items;
    qp.selectedItems = items.filter((i) => !i.isNew && selected.has(lower(i.tag)));
  };
  render();
  return new Promise((resolve) => {
    let result: string[] | undefined;
    let updating = false;
    const disposables = [
      qp.onDidChangeValue((v) => {
        const t = v.trim();
        updating = true;
        render(t && !tagProblem(t) && !seen.has(lower(t)) ? { label: `$(add) New tag: ${t}`, tag: t, isNew: true, alwaysShow: true } : undefined);
        updating = false;
      }),
      qp.onDidChangeSelection((sel) => {
        if (updating) {
          return;
        }
        const added = sel.find((i) => i.isNew);
        for (const i of base) {
          if (sel.includes(i)) {
            selected.add(lower(i.tag));
          } else {
            selected.delete(lower(i.tag));
          }
        }
        if (added) {
          seen.add(lower(added.tag));
          base.unshift({ label: added.tag, tag: added.tag });
          selected.add(lower(added.tag));
          updating = true;
          qp.value = '';
          render();
          updating = false;
        }
      }),
      qp.onDidAccept(() => {
        result = base.filter((i) => selected.has(lower(i.tag))).map((i) => i.tag);
        // Enter right after typing a new tag adds it, as if it had been ticked.
        const typed = qp.value.trim();
        if (typed && !tagProblem(typed) && !seen.has(lower(typed))) {
          result.push(typed);
        }
        qp.hide();
      }),
      qp.onDidHide(() => {
        disposables.forEach((d) => d.dispose());
        qp.dispose();
        resolve(result);
      }),
    ];
    qp.show();
  });
}
