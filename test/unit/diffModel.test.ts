import * as assert from 'assert';
import { diffHunks, diffLines, fileTree, sideBySide, splitLines, treeOrder } from '../../src/pr/diffModel';

const lines = (s: string) => s.split('');
const show = (a: string, b: string, max?: number) =>
  diffLines(lines(a), lines(b), max)
    .rows.map((r) => ({ context: ' ', add: '+', delete: '-' })[r.kind] + r.text)
    .join('');

describe('diffModel', () => {
  describe('splitLines', () => {
    it('drops line endings of every kind and the byte order mark', () => {
      assert.deepStrictEqual(splitLines('\uFEFFa\r\nb\nc\rd'), ['a', 'b', 'c', 'd']);
      assert.deepStrictEqual(splitLines('a\n'), ['a', '']);
      assert.deepStrictEqual(splitLines(''), []);
    });
  });

  describe('diffLines', () => {
    it('finds insertions, deletions and replacements, deletions first', () => {
      assert.strictEqual(show('abc', 'abxc'), ' a b+x c');
      assert.strictEqual(show('abc', 'ac'), ' a-b c');
      assert.strictEqual(show('abc', 'axc'), ' a-b+x c');
      assert.strictEqual(show('', 'ab'), '+a+b');
      assert.strictEqual(show('ab', ''), '-a-b');
      assert.strictEqual(show('ab', 'ab'), ' a b');
    });

    it('numbers the lines of each side and counts changes', () => {
      const d = diffLines(lines('abc'), lines('axyc'));
      assert.deepStrictEqual(d.rows.map((r) => [r.oldLine, r.newLine]), [[1, 1], [2, undefined], [undefined, 2], [undefined, 3], [3, 4]]);
      assert.deepStrictEqual([d.added, d.deleted], [2, 1]);
    });

    it('rebuilds both sides and is minimal, for many random inputs', () => {
      let seed = 7;
      const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
      const text = () => Array.from({ length: random(14) }, () => 'abc'[random(3)]);
      for (let i = 0; i < 2000; i++) {
        const a = text();
        const b = text();
        const { rows, added, deleted } = diffLines(a, b);
        assert.deepStrictEqual(rows.filter((r) => r.kind !== 'add').map((r) => r.text), a);
        assert.deepStrictEqual(rows.filter((r) => r.kind !== 'delete').map((r) => r.text), b);
        const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
        for (let x = 1; x <= a.length; x++) {
          for (let y = 1; y <= b.length; y++) {
            lcs[x][y] = a[x - 1] === b[y - 1] ? lcs[x - 1][y - 1] + 1 : Math.max(lcs[x - 1][y], lcs[x][y - 1]);
          }
        }
        assert.strictEqual(added + deleted, a.length + b.length - 2 * lcs[a.length][b.length], `${a.join('')} -> ${b.join('')}`);
      }
    });

    it('shows a region as replaced when it differs too much to compare', () => {
      assert.strictEqual(show('sabcz', 'sxbyz', 1), ' s-a-b-c+x+b+y z');
    });
  });

  describe('diffHunks', () => {
    const rows = diffLines(lines('abcdefghijklmnop'), lines('abXdefghijklmnYp')).rows;
    it('keeps lines around each change and separates distant changes', () => {
      assert.deepStrictEqual(diffHunks(rows, undefined, 1).map((h) => h.map((r) => r.text).join('')), ['bcXd', 'noYp']);
    });
    it('joins changes whose context touches', () => {
      assert.strictEqual(diffHunks(rows, undefined, 6).length, 1);
    });
    it('also shows lines that are asked for', () => {
      const hunks = diffHunks(rows, (r) => r.newLine === 8, 1);
      assert.deepStrictEqual(hunks.map((h) => h.map((r) => r.text).join('')), ['bcXd', 'ghi', 'noYp']);
    });
    it('is empty without changes', () => {
      assert.deepStrictEqual(diffHunks(diffLines(['a'], ['a']).rows), []);
    });
  });

  it('pairs deleted and added lines side by side', () => {
    const pairs = sideBySide(diffLines(lines('abcd'), lines('aXd')).rows);
    assert.deepStrictEqual(pairs.map((p) => `${p.left?.text ?? ''}|${p.right?.text ?? ''}`), ['a|a', 'b|X', 'c|', 'd|d']);
  });

  it('builds a folder tree, joining folders that only contain a folder', () => {
    const tree = fileTree(['/Data/Stores/Bank/B.cs', '/Data/Stores/Pay/P.cs', '/readme.md', '/Api/Controllers/C.cs'], (p) => p);
    assert.deepStrictEqual(tree.folders.map((f) => [f.name, f.path]), [['Api/Controllers', '/Api/Controllers'], ['Data/Stores', '/Data/Stores']]);
    assert.deepStrictEqual(tree.folders[1].folders.map((f) => f.name), ['Bank', 'Pay']);
    assert.deepStrictEqual(treeOrder(tree), ['/Api/Controllers/C.cs', '/Data/Stores/Bank/B.cs', '/Data/Stores/Pay/P.cs', '/readme.md']);
  });
});
