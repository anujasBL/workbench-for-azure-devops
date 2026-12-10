import * as vscode from 'vscode';
import { AdoError } from '../api/errors';
import { WorkItem } from '../api/types';
import { AdoConnection, ConnectionManager } from '../connection';
import { log } from '../util/log';
import {
  assignedToMeWiql,
  field,
  idsFromWiql,
  orderSearchIds,
  parseWorkItemSearch,
  workItemIcon,
  workItemSearchWiql,
} from './workItemModel';

const MAX_RESULTS = 50;
const SUGGESTIONS = 20;
const DEBOUNCE_MS = 300;

interface WorkItemPick extends vscode.QuickPickItem {
  id?: number;
}

const openInBrowserButton: vscode.QuickInputButton = {
  iconPath: new vscode.ThemeIcon('link-external'),
  tooltip: 'Open in Browser',
};

function toPick(w: WorkItem, currentProject: string): WorkItemPick {
  const type = field(w, 'System.WorkItemType');
  const project = field(w, 'System.TeamProject');
  const assigned = field(w, 'System.AssignedTo');
  const parts = [type, field(w, 'System.State'), assigned || 'Unassigned'];
  if (project && project !== currentProject) {
    parts.push(project);
  }
  return {
    id: w.id,
    label: `$(${workItemIcon(type)}) ${w.id} ${field(w, 'System.Title')}`,
    description: parts.filter(Boolean).join(' · '),
    // The server has already matched the input; without this the quick pick
    // would hide titles whose words are in a different order than typed.
    alwaysShow: true,
    buttons: [openInBrowserButton],
  };
}

function messagePick(label: string): WorkItemPick {
  return { label, alwaysShow: true };
}

export interface WorkItemPickerOptions {
  title: string;
  placeholder?: string;
  /** Items that cannot be chosen, such as the item being linked from. */
  excludeIds?: readonly number[];
  excludedStates: () => readonly string[];
  openInBrowser: (id: number) => Promise<unknown>;
}

/**
 * A quick pick that searches work items by ID (123, #123, AB#123 or a work
 * item link) or by words from the title, and suggests your assigned items
 * before you type. Resolves with the chosen id, or undefined when dismissed.
 */
export function pickWorkItem(conn: AdoConnection, opts: WorkItemPickerOptions): Promise<number | undefined> {
  const project = conn.repo.project.name;
  const excluded = new Set(opts.excludeIds ?? []);
  const qp = vscode.window.createQuickPick<WorkItemPick>();
  qp.title = opts.title;
  qp.placeholder = opts.placeholder ?? 'Type a work item ID or words from its title';
  qp.matchOnDescription = true;

  let sequence = 0;
  let timer: NodeJS.Timeout | undefined;
  let suggestions: WorkItemPick[] | undefined;
  const picksOf = (items: WorkItem[]) => items.filter((w) => !excluded.has(w.id)).map((w) => toPick(w, project));

  const run = async (text: string) => {
    const mine = ++sequence;
    const search = parseWorkItemSearch(text);
    if (!search && suggestions) {
      qp.items = suggestions;
      return;
    }
    qp.busy = true;
    try {
      let picks: WorkItemPick[];
      if (search) {
        const result = await conn.client.queryByWiql(workItemSearchWiql(search), MAX_RESULTS);
        const ids = orderSearchIds(idsFromWiql(result), search.id).slice(0, MAX_RESULTS);
        picks = picksOf(ids.length ? await conn.client.getWorkItems(ids) : []);
        if (!picks.length) {
          picks = [
            messagePick(
              search.id !== undefined && !search.words.length
                ? `No work item ${search.id} that you can see`
                : `No work items in ${project} with a title containing ${search.words.map((w) => `"${w}"`).join(' and ')}`,
            ),
          ];
        }
      } else {
        const result = await conn.client.queryByWiql(assignedToMeWiql(opts.excludedStates()), SUGGESTIONS);
        const ids = idsFromWiql(result).slice(0, SUGGESTIONS);
        const mineItems = picksOf(ids.length ? await conn.client.getWorkItems(ids) : []);
        suggestions = mineItems.length ? [{ label: 'Assigned to me', kind: vscode.QuickPickItemKind.Separator }, ...mineItems] : [];
        picks = suggestions;
      }
      if (mine === sequence) {
        qp.items = picks;
      }
    } catch (e) {
      if (mine === sequence) {
        log.warn(`Work item search failed: ${e instanceof Error ? e.message : String(e)}`);
        const reason = e instanceof AdoError ? e.userMessage : e instanceof Error ? e.message : String(e);
        qp.items = [messagePick(`$(error) Couldn't search work items. ${reason}`)];
      }
    } finally {
      if (mine === sequence) {
        qp.busy = false;
      }
    }
  };

  return new Promise<number | undefined>((resolve) => {
    let chosen: number | undefined;
    const disposables: vscode.Disposable[] = [
      qp.onDidChangeValue((value) => {
        if (timer) {
          clearTimeout(timer);
        }
        timer = setTimeout(() => void run(value), DEBOUNCE_MS);
      }),
      qp.onDidAccept(() => {
        const picked = qp.selectedItems[0];
        if (picked?.id !== undefined) {
          chosen = picked.id;
          qp.hide();
        }
      }),
      qp.onDidTriggerItemButton((e) => {
        if (e.item.id !== undefined) {
          void opts.openInBrowser(e.item.id);
        }
      }),
      qp.onDidHide(() => {
        if (timer) {
          clearTimeout(timer);
        }
        sequence++;
        disposables.forEach((d) => d.dispose());
        qp.dispose();
        resolve(chosen);
      }),
    ];
    qp.show();
    void run('');
  });
}

/** Search Work Items: find an item by ID or title and open it. Read-only. */
export async function searchWorkItems(
  connections: ConnectionManager,
  handlers: { open: (id: number) => Promise<unknown>; openInBrowser: (id: number) => Promise<unknown> },
  excludedStates: () => readonly string[],
): Promise<void> {
  const conn = connections.connection;
  if (!conn) {
    void vscode.window.showInformationMessage('Sign in to Azure DevOps first.');
    return;
  }
  const id = await pickWorkItem(conn, { title: 'Search Work Items', excludedStates, openInBrowser: handlers.openInBrowser });
  if (id !== undefined) {
    await handlers.open(id);
  }
}
