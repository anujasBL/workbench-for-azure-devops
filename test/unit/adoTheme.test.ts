import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import {
  avatarIndex,
  AVATAR_COLORS,
  colorId,
  cssVarName,
  hoverDot,
  initials,
  PALETTE,
  PaletteKey,
  prTone,
  stateCategory,
  stateKey,
  threadStatusKey,
  voteKey,
  workItemTypeKey,
} from '../../src/util/adoTheme';

function repoRoot(): string {
  let dir = __dirname;
  while (!fs.existsSync(path.join(dir, 'package.json'))) {
    dir = path.dirname(dir);
  }
  return dir;
}

describe('adoTheme', () => {
  it('contributes every palette color in package.json with the same defaults', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot(), 'package.json'), 'utf8'));
    const contributed = new Map<string, { defaults: unknown }>(
      (pkg.contributes.colors as Array<{ id: string; defaults: unknown }>).map((c) => [c.id, c]),
    );
    for (const key of Object.keys(PALETTE) as PaletteKey[]) {
      const p = PALETTE[key];
      assert.ok(contributed.has(p.id), `${p.id} missing from package.json`);
      assert.deepStrictEqual(contributed.get(p.id)!.defaults, p.defaults, `${p.id} defaults differ`);
    }
    assert.strictEqual(contributed.size, Object.keys(PALETTE).length);
  });

  it('names theme colors and their CSS variables', () => {
    assert.strictEqual(colorId('succeeded'), 'adoWorkbench.status.succeeded');
    assert.strictEqual(cssVarName('inProgress'), '--vscode-adoWorkbench-state-inProgress');
    assert.strictEqual(hoverDot('failed'), '<span style="color:var(--vscode-adoWorkbench-status-failed);">●</span>');
  });

  it('maps work item types to Azure Boards colors', () => {
    assert.strictEqual(workItemTypeKey('Bug'), 'bug');
    assert.strictEqual(workItemTypeKey('User Story'), 'story');
    assert.strictEqual(workItemTypeKey('Product Backlog Item'), 'story');
    assert.strictEqual(workItemTypeKey('Impediment'), 'issue');
    assert.strictEqual(workItemTypeKey(' epic '), 'epic');
    assert.strictEqual(workItemTypeKey('Our Custom Type'), 'neutral');
  });

  it('maps states to categories, preferring the category from the API', () => {
    assert.strictEqual(stateCategory('New'), 'proposed');
    assert.strictEqual(stateCategory('To Do'), 'proposed');
    assert.strictEqual(stateCategory('Active'), 'inProgress');
    assert.strictEqual(stateCategory('Resolved'), 'resolved');
    assert.strictEqual(stateCategory('Done'), 'completed');
    assert.strictEqual(stateCategory('Removed'), 'removed');
    assert.strictEqual(stateCategory('Ready for QA'), 'inProgress');
    assert.strictEqual(stateCategory('Ready for QA', 'Completed'), 'completed');
    assert.strictEqual(stateKey('removed'), 'neutral');
    assert.strictEqual(stateKey('completed'), 'completed');
  });

  it('reads a pull request at a glance', () => {
    const base = { status: 'active', reviewers: [] as { vote: number }[] };
    assert.strictEqual(prTone(base), 'active');
    assert.strictEqual(prTone({ ...base, isDraft: true }), 'draft');
    assert.strictEqual(prTone({ ...base, mergeStatus: 'conflicts', reviewers: [{ vote: 10 }] }), 'conflicts');
    assert.strictEqual(prTone({ ...base, reviewers: [{ vote: 10 }, { vote: -10 }] }), 'rejected');
    assert.strictEqual(prTone({ ...base, reviewers: [{ vote: 10 }, { vote: -5 }] }), 'waiting');
    assert.strictEqual(prTone({ ...base, reviewers: [{ vote: 5 }, { vote: 0 }] }), 'approved');
    assert.strictEqual(prTone({ ...base, status: 'completed', isDraft: true }), 'completed');
    assert.strictEqual(prTone({ ...base, status: 'abandoned' }), 'abandoned');
  });

  it('colors votes and thread statuses', () => {
    assert.strictEqual(voteKey(10), 'succeeded');
    assert.strictEqual(voteKey(5), 'succeeded');
    assert.strictEqual(voteKey(-5), 'warning');
    assert.strictEqual(voteKey(-10), 'failed');
    assert.strictEqual(voteKey(0), 'neutral');
    assert.strictEqual(threadStatusKey('active'), 'running');
    assert.strictEqual(threadStatusKey('fixed'), 'succeeded');
    assert.strictEqual(threadStatusKey('wontFix'), 'neutral');
  });

  it('makes avatar initials and stable colors', () => {
    assert.strictEqual(initials('Ada Lovelace'), 'AL');
    assert.strictEqual(initials('Grace Brewster Murray Hopper'), 'GH');
    assert.strictEqual(initials('cher'), 'CH');
    assert.strictEqual(initials('[Fabrikam]\\Contributors'), 'CO');
    assert.strictEqual(initials('  '), '?');
    assert.strictEqual(avatarIndex('Ada Lovelace'), avatarIndex('ada lovelace'));
    const i = avatarIndex('Someone Else');
    assert.ok(i >= 0 && i < AVATAR_COLORS);
  });
});
