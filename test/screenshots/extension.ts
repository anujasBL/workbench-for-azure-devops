/**
 * Entry point of the screenshot build: the real extension, with the API client
 * and sign-in replaced (see capture.mjs). Once connected it shows the side bar,
 * waits for the file named by ADO_SCREENSHOT_COMMANDS to appear, and runs the
 * commands in it: a JSON list of [command, ...args].
 */
import * as fs from 'fs';
import * as vscode from 'vscode';
import { activate as activateExtension, deactivate, TestApi } from '../../src/extension';

export async function activate(context: vscode.ExtensionContext): Promise<TestApi> {
  const api = await activateExtension(context);
  void (async () => {
    const wait = async (ready: () => boolean) => {
      while (!ready()) {
        await new Promise((r) => setTimeout(r, 200));
      }
    };
    await wait(() => api.connections.state === 'ready');
    await vscode.commands.executeCommand('workbench.view.extension.adoWorkbench');
    const file = process.env.ADO_SCREENSHOT_COMMANDS;
    if (!file) {
      return;
    }
    await wait(() => fs.existsSync(file));
    const commands = JSON.parse(fs.readFileSync(file, 'utf8')) as Array<[string, ...unknown[]]>;
    for (const [command, ...args] of commands) {
      await vscode.commands.executeCommand(command, ...args);
    }
  })();
  return api;
}

export { deactivate };
