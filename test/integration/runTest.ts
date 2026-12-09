/**
 * Launches VS Code with the extension against a throwaway git repository whose
 * remote points at a fictitious Azure DevOps organization. No request reaches
 * Azure DevOps: the profile is fresh, so there is no session or token and the
 * extension stops at the "signed out" state.
 *
 * Uses the VS Code at VSCODE_EXECUTABLE if set, otherwise downloads one.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  const root = path.resolve(__dirname, '../../..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-workbench-smoke-'));
  const workspace = path.join(tmp, 'workspace');
  const userData = path.join(tmp, 'user-data');
  fs.mkdirSync(workspace);
  fs.writeFileSync(path.join(workspace, 'README.md'), '# smoke\n');
  execFileSync('git', ['init', '-q'], { cwd: workspace });
  execFileSync('git', ['remote', 'add', 'origin', 'https://dev.azure.com/contoso-smoke/Smoke%20Project/_git/smoke-repo'], {
    cwd: workspace,
  });

  try {
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXECUTABLE || undefined,
      extensionDevelopmentPath: root,
      extensionTestsPath: path.join(__dirname, 'suite', 'index.js'),
      launchArgs: [workspace, '--disable-extensions', '--disable-workspace-trust', '--user-data-dir', userData, '--new-window'],
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch((err) => {
  console.error('Smoke test failed:', err);
  process.exit(1);
});
