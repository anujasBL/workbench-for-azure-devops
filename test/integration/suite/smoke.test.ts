import * as assert from 'assert';
import * as vscode from 'vscode';
import type { TestApi } from '../../../src/extension';

async function waitFor<T>(fn: () => T | undefined, what: string, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) {
      return v;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

const EXTENSION_ID = 'semindra-labs.ado-workbench';

describe('Workbench for Azure DevOps smoke test', () => {
  let api: TestApi;

  before(async () => {
    const ext = vscode.extensions.getExtension<TestApi>(EXTENSION_ID);
    assert.ok(ext, 'extension is installed');
    api = await ext.activate();
  });

  it('detects the Azure DevOps remote and waits for sign-in', async () => {
    const state = await waitFor(
      () => (['signedOut', 'ready', 'error'].includes(api.connections.state) ? api.connections.state : undefined),
      'the connection to settle',
      45_000,
    ).catch((e: Error) => {
      throw new Error(
        `${e.message}; state=${api.connections.state}, candidates=${api.connections.candidates().length}, lastError=${api.connections.lastError}`,
      );
    });
    assert.strictEqual(state, 'signedOut');
    assert.strictEqual(api.connections.pendingOrganization(), 'contoso-smoke');
    const [candidate] = api.connections.candidates();
    assert.strictEqual(candidate.remote.project, 'Smoke Project');
    assert.strictEqual(candidate.remote.repository, 'smoke-repo');
    assert.strictEqual(candidate.remoteName, 'origin');
  });

  it('registers every contributed command', async () => {
    const pkg = vscode.extensions.getExtension(EXTENSION_ID)!.packageJSON as {
      contributes: { commands: Array<{ command: string }> };
    };
    const registered = new Set(await vscode.commands.getCommands(true));
    const missing = pkg.contributes.commands.map((c) => c.command).filter((c) => !registered.has(c));
    assert.deepStrictEqual(missing, []);
  });

  // Wiki pages rely on these built-in commands to open read-only until Edit is clicked.
  it('can lock and unlock an editor for the session', async () => {
    const folder = vscode.workspace.workspaceFolders![0].uri;
    const uri = vscode.Uri.joinPath(folder, 'readonly-check.md');
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode('# Page\n'));
    const editor = await vscode.window.showTextDocument(uri);

    // The type command is what the keyboard sends; extension API edits are not blocked by read-only.
    const typeX = async () => {
      editor.selection = new vscode.Selection(0, 0, 0, 0);
      await vscode.commands.executeCommand('type', { text: 'x' });
    };

    await vscode.commands.executeCommand('workbench.action.files.setActiveEditorReadonlyInSession');
    await typeX();
    assert.strictEqual(editor.document.getText(), '# Page\n', 'typing in a read-only editor changes nothing');

    await vscode.commands.executeCommand('workbench.action.files.setActiveEditorWriteableInSession');
    await typeX();
    assert.strictEqual(editor.document.getText(), 'x# Page\n', 'typing in an unlocked editor works');

    await vscode.commands.executeCommand('workbench.action.files.revert');
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await vscode.workspace.fs.delete(uri);
  });
});
