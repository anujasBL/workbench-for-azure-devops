import * as vscode from 'vscode';
import { isAdoError } from '../api/errors';
import { log } from './log';

/** Logs an error and shows it to the user, with a sign-in action for auth failures. */
export function showError(action: string, e: unknown): void {
  log.error(action, e);
  if (isAdoError(e)) {
    if (e.kind === 'cancelled') {
      return;
    }
    if (e.kind === 'auth') {
      void vscode.window.showErrorMessage(`${action}. ${e.userMessage}`, 'Sign In').then((choice) => {
        if (choice) {
          void vscode.commands.executeCommand('adoWorkbench.signIn');
        }
      });
      return;
    }
    void vscode.window.showErrorMessage(`${action}. ${e.userMessage}`);
    return;
  }
  void vscode.window.showErrorMessage(`${action}. ${e instanceof Error ? e.message : String(e)}`);
}
