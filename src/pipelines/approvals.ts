import * as vscode from 'vscode';
import { PipelineApproval } from '../api/types';
import { AdoConnection } from '../connection';
import { showError } from '../util/errors';
import { log } from '../util/log';
import { peopleFromTeams } from '../workitems/workItemEditModel';
import { waitingOn } from './runModel';

/** What an approval is for, for prompts: "Deploy to Production of Fabrikam CI #20261208.2". */
export function approvalTitle(a: PipelineApproval, stage?: string): string {
  const run = a.pipeline?.owner?.name ? `${a.pipeline.name ?? 'run'} #${a.pipeline.owner.name}` : a.pipeline?.name;
  return [stage, run].filter(Boolean).join(' of ') || 'the approval';
}

/**
 * Approves or rejects one or more YAML pipeline approvals with one comment,
 * after confirming a rejection. Returns true when something changed.
 */
export async function decidePipelineApprovals(
  conn: AdoConnection,
  approvals: PipelineApproval[],
  status: 'approved' | 'rejected',
  what: string,
): Promise<boolean> {
  if (approvals.length === 0) {
    return false;
  }
  const verb = status === 'approved' ? 'Approve' : 'Reject';
  const instructions = [...new Set(approvals.map((a) => a.instructions?.trim()).filter(Boolean))].join('\n');
  const comment = await vscode.window.showInputBox({
    title: `${verb} ${what}`,
    prompt:
      (instructions ? `Instructions: ${instructions.replace(/\s+/g, ' ').slice(0, 200)}. ` : '') +
      (status === 'approved' ? 'Comment (optional). Press Enter to approve, Escape to cancel.' : 'Reason for rejecting (optional). Press Enter to continue.'),
  });
  if (comment === undefined) {
    return false;
  }
  if (status === 'rejected') {
    const ok = await vscode.window.showWarningMessage(
      `Reject ${what}?`,
      { modal: true, detail: 'The stage will not run, and the run fails.' },
      'Reject',
    );
    if (ok !== 'Reject') {
      return false;
    }
  }
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `${verb === 'Approve' ? 'Approving' : 'Rejecting'}…` }, () =>
      conn.client.updatePipelineApprovals(approvals.map((a) => ({ approvalId: a.id, status, comment: comment.trim() || undefined }))),
    );
    vscode.window.setStatusBarMessage(`$(check) ${status === 'approved' ? 'Approved' : 'Rejected'} ${what}`, 5000);
    return true;
  } catch (e) {
    showError(`Could not ${verb.toLowerCase()} ${what}`, e);
    return false;
  }
}

/** Hands an approval to someone in your teams. Returns true when it was reassigned. */
export async function reassignPipelineApproval(conn: AdoConnection, approval: PipelineApproval, what: string): Promise<boolean> {
  try {
    const people = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Loading people' }, async () => {
      const teams = (await conn.client.listTeams(true)).slice(0, 10);
      const members = (await Promise.all(teams.map((t) => conn.client.getTeamMembers(t.id).catch(() => [])))).flat();
      return peopleFromTeams(members).filter((p) => p.id !== conn.user.id);
    });
    if (people.length === 0) {
      void vscode.window.showInformationMessage('No one else was found in your teams to reassign the approval to.');
      return false;
    }
    const current = waitingOn(approval);
    const pick = await vscode.window.showQuickPick(
      people.map((p) => ({ label: p.displayName, description: p.uniqueName, person: p })),
      {
        title: `Reassign ${what}`,
        placeHolder: current.length ? `Now waiting on ${current.join(', ')}. Reassign to…` : 'Reassign to…',
        matchOnDescription: true,
      },
    );
    if (!pick) {
      return false;
    }
    const comment = await vscode.window.showInputBox({ title: `Reassign ${what} to ${pick.person.displayName}`, prompt: 'Comment (optional)' });
    if (comment === undefined) {
      return false;
    }
    // The step being handed on: mine, or the only pending one (a group I am in).
    const pending = (approval.steps ?? []).filter((s) => s.status === 'pending');
    const from = (pending.find((s) => s.assignedApprover?.id === conn.user.id) ?? (pending.length === 1 ? pending[0] : undefined))?.assignedApprover;
    await conn.client.updatePipelineApprovals([
      {
        approvalId: approval.id,
        reassignTo: { id: pick.person.id },
        comment: comment.trim() || undefined,
        assignedApprover: from ? { id: from.id } : undefined,
      },
    ]);
    vscode.window.setStatusBarMessage(`$(person) Reassigned ${what} to ${pick.person.displayName}`, 5000);
    return true;
  } catch (e) {
    log.warn(`Could not reassign approval: ${e instanceof Error ? e.message : String(e)}`);
    showError(`Could not reassign ${what}`, e);
    return false;
  }
}
