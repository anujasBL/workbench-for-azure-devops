/**
 * Takes the screenshots for the README and the Marketplace page.
 *
 *   npm run screenshots            all scenes, into media/screenshots/
 *   npm run screenshots -- side-bar
 *
 * Builds the extension with the API client and sign-in replaced by sample data
 * (fakeClient.ts, fakeAuth.ts), starts a clean VS Code with it, drives the
 * window over the DevTools protocol and saves what it shows. No request is
 * sent to Azure DevOps, and no profile, extension or setting of yours is used.
 *
 * Uses the VS Code at VSCODE_EXECUTABLE if set, otherwise downloads one into
 * .vscode-test/, like the smoke test.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import * as esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const PORT = 9339;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * views: which of the six views are open; the others are collapsed.
 * expand: tree rows to expand, in order, by their label.
 * commands: run once the side bar is ready, to open something next to it.
 * clicks: where to click in the editor area afterwards, as [x, y] from its corner.
 */
const panel = (height, command, clicks = []) => ({
  // Tall, so the panel has no scroll bar; the picture is cropped to panelHeight.
  width: 1330,
  height: 1500,
  panelHeight: height,
  commands: [['workbench.action.closeSidebar'], command],
  clicks,
});
const SCENES = {
  'side-bar': {
    width: 1280,
    height: 1180,
    sideBarWidth: 420,
    commands: [['adoWorkbench.pr.open', 214]],
    views: ['Pull Requests', 'Pipelines', 'Releases', 'Work Items', 'Sprint', 'Wiki'],
    expand: ['Fabrikam Web', 'Onboarding'],
  },
  'pull-request': panel(676, ['adoWorkbench.pr.open', 214]),
  'pull-request-files': panel(860, ['adoWorkbench.pr.open', 214], [[135, 142]]),
  'pipeline-run': panel(640, ['adoWorkbench.pipelines.openRun', 881]),
  release: panel(540, ['adoWorkbench.releases.open', { kind: 'release', release: { id: 12, name: 'Release-12' } }]),
  'work-item': panel(842, ['adoWorkbench.workItems.open', 4498]),
};

// ------------------------------------------------------------------- build

async function buildExtension(dir) {
  const swap = {
    name: 'sample-data',
    setup(build) {
      build.onResolve({ filter: /(^|\/)(api\/client|auth\/authManager)$/ }, (args) => {
        const importer = path.relative(path.join(root, 'src'), args.importer).replace(/\\/g, '/');
        if (args.path.endsWith('api/client') && importer === 'connection.ts') {
          return { path: path.join(here, 'fakeClient.ts') };
        }
        if (args.path.endsWith('auth/authManager') && importer === 'extension.ts') {
          return { path: path.join(here, 'fakeAuth.ts') };
        }
        return undefined;
      });
    },
  };
  await esbuild.build({
    entryPoints: [path.join(here, 'extension.ts')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node20',
    outfile: path.join(dir, 'extension.js'),
    external: ['vscode'],
    plugins: [swap],
    logLevel: 'warning',
  });
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  pkg.main = './extension.js';
  pkg.activationEvents = ['onStartupFinished'];
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2));
  fs.cpSync(path.join(root, 'media'), path.join(dir, 'media'), { recursive: true, filter: (f) => !f.includes('screenshots') });
}

function createWorkspace(dir) {
  fs.mkdirSync(path.join(dir, 'src', 'payments'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Fabrikam Web\n');
  fs.writeFileSync(path.join(dir, 'src', 'payments', 'PaymentClient.ts'), 'export class PaymentClient {}\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Avery Chen', '-c', 'user.email=avery@fabrikam.example', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q', '-b', 'feature/payment-retry');
  git('add', '-A');
  git('commit', '-q', '-m', 'Start');
  git('remote', 'add', 'origin', 'https://dev.azure.com/contoso/Fabrikam/_git/fabrikam-web');
}

const SETTINGS = {
  'workbench.colorTheme': 'Default Dark Modern',
  'workbench.startupEditor': 'none',
  'workbench.tips.enabled': false,
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'workbench.layoutControl.enabled': false,
  'window.commandCenter': false,
  'window.title': 'fabrikam-web',
  'window.restoreWindows': 'none',
  'chat.disableAIFeatures': true,
  'telemetry.telemetryLevel': 'off',
  'update.mode': 'none',
  'extensions.ignoreRecommendations': true,
  'git.autofetch': false,
  'security.workspace.trust.enabled': false,
  'adoWorkbench.notifications.pipelineRuns': 'off',
  'adoWorkbench.notifications.reviewRequests': false,
  'adoWorkbench.notifications.votes': false,
  'adoWorkbench.notifications.releaseApprovals': false,
};

// ---------------------------------------------------------------- DevTools

/** A minimal DevTools protocol client over the WebSocket built into Node. */
async function connect() {
  let target;
  for (let i = 0; i < 120 && !target; i++) {
    await sleep(500);
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json(), () => []);
    target = list.find((t) => t.type === 'page' && t.url.includes('workbench'));
  }
  if (!target) {
    throw new Error('VS Code did not open a window.');
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('Could not connect to the VS Code window.'));
  });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (fn, ...args) => {
    const r = await send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  };
  const mouse = async (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const click = async (p) => {
    await mouse('mousePressed', p.x, p.y);
    await mouse('mouseReleased', p.x, p.y);
  };
  return { send, evaluate, mouse, click, close: () => ws.close() };
}

async function until(what, fn, timeoutMs = 60_000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) {
      return value;
    }
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${what}.`);
    }
    await sleep(250);
  }
}

// Runs in the window. The middle of an element, if it is on screen.
const PANE_HEADERS = () =>
  [...document.querySelectorAll('.part.sidebar .pane-header')].map((h) => {
    const r = h.getBoundingClientRect();
    return { title: h.querySelector('.title')?.textContent?.trim() ?? '', expanded: h.getAttribute('aria-expanded') === 'true', x: r.x + 60, y: r.y + r.height / 2 };
  });
const ROWS = () =>
  [...document.querySelectorAll('.part.sidebar .monaco-list-row')].map((row) => {
    const t = row.querySelector('.monaco-tl-twistie')?.getBoundingClientRect();
    return { label: row.querySelector('.label-name')?.textContent ?? row.textContent.trim(), expanded: row.getAttribute('aria-expanded'), x: t ? t.x + t.width / 2 : 0, y: t ? t.y + t.height / 2 : 0 };
  });

/** Waits until no view has shown its progress bar for two seconds. */
async function settled(window) {
  let quietSince = Date.now();
  await until('the views to load', async () => {
    const busy = await window.evaluate(
      () => document.querySelectorAll('.part.sidebar .monaco-progress-container.active').length > 0 || /Activating Extensions/.test(document.querySelector('.part.statusbar')?.textContent ?? ''),
    );
    if (busy) {
      quietSince = Date.now();
    }
    return Date.now() - quietSince > 2000;
  });
}

/** Sets the side bar's width, the open views and the expanded rows. */
async function arrangeSideBar(window, scene) {
  const headers = () => window.evaluate(PANE_HEADERS);
  // Drag the side bar to its width.
  const edge = await window.evaluate(() => {
    const r = document.querySelector('.part.sidebar').getBoundingClientRect();
    return { left: r.left, x: r.right, y: r.top + r.height / 2 };
  });
  await window.mouse('mouseMoved', edge.x, edge.y);
  await window.mouse('mousePressed', edge.x, edge.y);
  await window.mouse('mouseMoved', edge.left + scene.sideBarWidth, edge.y);
  await window.mouse('mouseReleased', edge.left + scene.sideBarWidth, edge.y);

  // By position, not title: titles change while loading ("Sprint" becomes "Sprint: Sprint 12").
  for (let i = 0; i < (await headers()).length; i++) {
    const h = (await headers())[i];
    const title = h.title;
    if (h && h.expanded !== scene.views.some((v) => title.toLowerCase().startsWith(v.toLowerCase()))) {
      await window.click(h);
      await sleep(400);
    }
  }
  await settled(window);
  for (const label of scene.expand) {
    const row = await until(`"${label}"`, async () => (await window.evaluate(ROWS)).find((r) => r.label === label), 15_000);
    if (row.expanded === 'false') {
      await window.click(row);
      await settled(window);
    }
  }
}

async function capture(window, name, scene, outDir, startCommands) {
  await window.send('Emulation.setDeviceMetricsOverride', { width: scene.width, height: scene.height, deviceScaleFactor: 1, mobile: false });
  await until('the Azure DevOps views', async () => (await window.evaluate(PANE_HEADERS)).length >= 6);
  if (scene.views) {
    await arrangeSideBar(window, scene);
  } else {
    await settled(window);
  }
  startCommands();
  await until('the editor to open', async () => !scene.commands.length || (await window.evaluate(() => document.querySelectorAll('.part.editor .tab').length)) > 0);
  await window.mouse('mouseMoved', scene.width - 5, scene.height - 5);
  await settled(window);
  await sleep(3000); // the editor's webview cannot be inspected from here
  for (const [x, y] of scene.clicks ?? []) {
    const corner = await window.evaluate(() => {
      const r = document.querySelector('.part.editor .editor-container').getBoundingClientRect();
      return { x: r.x, y: r.y };
    });
    await window.click({ x: corner.x + x, y: corner.y + y });
    await sleep(1500);
  }
  const clip = scene.panelHeight
    ? await window.evaluate((height) => {
        const r = document.querySelector('.part.editor .editor-container').getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height, scale: 1 };
      }, scene.panelHeight)
    : undefined;
  const { data } = await window.send('Page.captureScreenshot', { format: 'png', clip });
  const file = path.join(outDir, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  console.log(`${path.relative(root, file)} (${Math.round(fs.statSync(file).size / 1024)} KB)`);
}

// --------------------------------------------------------------------- run

async function run(name, scene, code, outDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ado-workbench-shots-'));
  const extensionsDir = path.join(tmp, 'extensions');
  const extensionDir = path.join(extensionsDir, 'semindra-labs.ado-workbench-0.0.0');
  const workspace = path.join(tmp, 'fabrikam-web');
  const userData = path.join(tmp, 'user-data');
  fs.mkdirSync(extensionDir, { recursive: true });
  fs.mkdirSync(path.join(userData, 'User'), { recursive: true });
  fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify(SETTINGS, null, 2));
  createWorkspace(workspace);
  await buildExtension(extensionDir);

  const commandsFile = path.join(tmp, 'commands.json');
  const env = { ...process.env, ADO_SCREENSHOT_COMMANDS: commandsFile };
  delete env.ELECTRON_RUN_AS_NODE; // set when this runs from a VS Code terminal or extension
  const child = spawn(
    code,
    [workspace, '--new-window', `--user-data-dir=${userData}`, `--extensions-dir=${extensionsDir}`, '--skip-welcome', '--skip-release-notes', '--disable-workspace-trust', '--disable-updates', '--use-inmemory-secretstorage', `--remote-debugging-port=${PORT}`],
    { env, stdio: 'ignore' },
  );
  let window;
  try {
    window = await connect();
    await capture(window, name, scene, outDir, () => fs.writeFileSync(commandsFile, JSON.stringify(scene.commands)));
  } finally {
    await Promise.race([window?.send('Browser.close').catch(() => undefined), sleep(3000)]);
    window?.close();
    await Promise.race([new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r))), sleep(5000)]);
    child.kill();
    await sleep(1000);
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e) {
      console.warn(`Could not delete ${tmp}: ${e.message}`);
    }
  }
}

const wanted = process.argv.slice(2);
const outDir = process.env.SCREENSHOT_DIR ? path.resolve(process.env.SCREENSHOT_DIR) : path.join(root, 'media', 'screenshots');
fs.mkdirSync(outDir, { recursive: true });
const code = process.env.VSCODE_EXECUTABLE || (await downloadAndUnzipVSCode({ cachePath: path.join(root, '.vscode-test') }));
for (const [name, scene] of Object.entries(SCENES)) {
  if (!wanted.length || wanted.includes(name)) {
    await run(name, scene, code, outDir);
  }
}
