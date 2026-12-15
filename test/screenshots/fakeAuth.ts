/** Replaces src/auth/authManager in the screenshot build: always signed in, never touches a token. */
import * as vscode from 'vscode';
import type { SignInStatus } from '../../src/auth/authManager';

export class AuthManager implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  async getStatus(): Promise<SignInStatus> {
    return { method: 'microsoft', account: 'avery@fabrikam.example' };
  }

  providerFor(): undefined {
    return undefined;
  }

  async signIn(): Promise<void> {}
  async signOut(): Promise<void> {}
  async promptForPat(): Promise<boolean> {
    return false;
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
