import * as vscode from 'vscode';
import { redactKnown } from './redact';

/**
 * The single output channel for the extension. Every message goes through
 * redaction, and the auth layer registers raw secrets here so that even an
 * accidental mention of one is scrubbed before it reaches the channel.
 */
class Logger {
  private channel: vscode.LogOutputChannel | undefined;
  private readonly secrets = new Set<string>();

  init(context: vscode.ExtensionContext): void {
    this.channel = vscode.window.createOutputChannel('Workbench for Azure DevOps', { log: true });
    context.subscriptions.push(this.channel);
  }

  registerSecret(secret: string | undefined): void {
    if (secret) {
      this.secrets.add(secret);
    }
  }

  forgetSecret(secret: string | undefined): void {
    if (secret) {
      this.secrets.delete(secret);
    }
  }

  private clean(message: string): string {
    return redactKnown(message, [...this.secrets]);
  }

  debug(message: string): void {
    this.channel?.debug(this.clean(message));
  }

  info(message: string): void {
    this.channel?.info(this.clean(message));
  }

  warn(message: string): void {
    this.channel?.warn(this.clean(message));
  }

  error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? `${err.name}: ${err.message}` : err !== undefined ? String(err) : '';
    this.channel?.error(this.clean(detail ? `${message}: ${detail}` : message));
  }

  show(): void {
    this.channel?.show(true);
  }
}

export const log = new Logger();
