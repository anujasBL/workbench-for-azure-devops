import * as vscode from 'vscode';
import { AdoError } from '../api/errors';
import { WorkItem } from '../api/types';
import { ConnectionManager } from '../connection';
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

/**
 * Search Work Items: type an ID (123, #123, AB#123 or a work item link) or
 * words from the title. Before you type, your assigned items are suggested.
 * Read-only: choosing an item opens it.
 */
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
  const project = conn.repo.project.name;
  const qp = vscode.window.createQuickPick<WorkItemPick>();
  qp.title = 'Search Work Items';
  qp.placeholder = 'Type a work item ID or words from its title';
  qp.matchOnDescription = true;

  let sequence = 0;
  let timer: NodeJS.Timeout | undefined;
  let suggestions: WorkItemPick[] | undefined;

  const run = async (text: string) => {
    const mine = ++sequence;
    const search = parseWorkItemSearch(text);
    if (!search) {
      if (suggestions) {
        qp.items = suggestions;
        return;
      }
    }
    qp.busy = true;
    try {
      let picks: WorkItemPick[];
      if (search) {
        const result = await conn.client.queryByWiql(workItemSearchWiql(search), MAX_RESULTS);
        const ids = orderSearchIds(idsFromWiql(result), search.id).slice(0, MAX_RESULTS);
        const items = ids.length ? await conn.client.getWorkItems(ids) : [];
        picks = items.map((w) => toPick(w, project));
        if (!picks.length) {
          picks = [messagePick(search.id !== undefined && !search.words.length
            ? `No work item ${search.id} that you can see`
            : `No work items in ${project} with a title containing ${search.words.map((w) => `"${w}"`).join(' and ')}`)];
        }
      } else {
        const result = await conn.client.queryByWiql(assignedToMeWiql(excludedStates()), SUGGESTIONS);
        const ids = idsFromWiql(result).slice(0, SUGGESTIONS);
        const items = ids.length ? await conn.client.getWorkItems(ids) : [];
        suggestions = items.length
          ? [{ label: 'Assigned to me', kind: vscode.QuickPickItemKind.Separator }, ...items.map((w) => toPick(w, project))]
          : [];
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
        qp.hide();
        void handlers.open(picked.id);
      }
    }),
    qp.onDidTriggerItemButton((e) => {
      if (e.item.id !== undefined) {
        void handlers.openInBrowser(e.item.id);
      }
    }),
    qp.onDidHide(() => {
      if (timer) {
        clearTimeout(timer);
      }
      sequence++;
      disposables.forEach((d) => d.dispose());
      qp.dispose();
    }),
  ];
  qp.show();
  await run('');
}
