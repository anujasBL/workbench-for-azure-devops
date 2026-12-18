import * as assert from 'assert';
import { WikiPage, WikiV2 } from '../../src/api/types';
import {
  childPagePath,
  findPage,
  pageName,
  pagePathToUriPath,
  pageWebUrl,
  sortedSubPages,
  sortWikis,
  uriPathToPagePath,
  validatePageName,
  wikiLocation,
} from '../../src/wiki/wikiModel';

const projectWiki: WikiV2 = { id: 'p', name: 'Fabrikam.wiki', type: 'projectWiki', versions: [{ version: 'wikiMaster' }] };
const codeWiki: WikiV2 = { id: 'c', name: 'Docs', type: 'codeWiki', mappedPath: '/docs', versions: [{ version: 'refs/heads/main' }] };

describe('wikiModel', () => {
  it('reads a project wiki without a branch and a code wiki from its first branch', () => {
    assert.deepStrictEqual(wikiLocation(projectWiki), { id: 'p' });
    assert.deepStrictEqual(wikiLocation(codeWiki), { id: 'c', branch: 'main' });
    assert.deepStrictEqual(wikiLocation({ ...codeWiki, versions: [{ version: 'release' }] }), { id: 'c', branch: 'release' });
  });

  it('lists the project wiki first, then code wikis by name', () => {
    const wikis = sortWikis([{ ...codeWiki, name: 'b' }, { ...codeWiki, name: 'A' }, projectWiki]);
    assert.deepStrictEqual(
      wikis.map((w) => w.name),
      ['Fabrikam.wiki', 'A', 'b'],
    );
  });

  it('builds page names and child paths', () => {
    assert.strictEqual(pageName('/Onboarding/Getting Started'), 'Getting Started');
    assert.strictEqual(childPagePath('/', 'Home'), '/Home');
    assert.strictEqual(childPagePath('/Onboarding', 'Tools'), '/Onboarding/Tools');
  });

  it('sorts sub-pages by wiki order, then name', () => {
    const root: WikiPage = {
      path: '/',
      subPages: [{ path: '/b' }, { path: '/z', order: 0 }, { path: '/a' }, { path: '/y', order: 1 }],
    };
    assert.deepStrictEqual(
      sortedSubPages(root).map((p) => p.path),
      ['/z', '/y', '/a', '/b'],
    );
    assert.deepStrictEqual(sortedSubPages(undefined), []);
  });

  it('finds a page by path in any case', () => {
    const root: WikiPage = { path: '/', subPages: [{ path: '/Onboarding', subPages: [{ path: '/Onboarding/Tools' }] }] };
    assert.strictEqual(findPage(root, '/onboarding/tools')?.path, '/Onboarding/Tools');
    assert.strictEqual(findPage(root, '/')?.path, '/');
    assert.strictEqual(findPage(root, '/Missing'), undefined);
  });

  it('rejects page names Azure DevOps cannot store', () => {
    assert.ok(validatePageName('', []));
    assert.ok(validatePageName(' Home', []));
    assert.ok(validatePageName('a/b', []));
    assert.ok(validatePageName('a\\b', []));
    assert.ok(validatePageName('C#', []));
    assert.ok(validatePageName('.hidden', []));
    assert.ok(validatePageName('home', ['Home']));
    assert.strictEqual(validatePageName('Getting Started', ['Home']), undefined);
  });

  it('maps page paths to editor paths and back', () => {
    assert.strictEqual(pagePathToUriPath('/Onboarding/Getting Started'), '/Onboarding/Getting Started.md');
    assert.strictEqual(uriPathToPagePath('/Onboarding/Getting Started.md'), '/Onboarding/Getting Started');
    assert.strictEqual(uriPathToPagePath('/Notes.md.md'), '/Notes.md');
    assert.strictEqual(uriPathToPagePath('/Onboarding'), undefined);
    assert.strictEqual(uriPathToPagePath('/.md'), undefined);
  });

  it('links to a page in the web UI', () => {
    const project = 'https://dev.azure.com/contoso/Fabrikam';
    assert.strictEqual(pageWebUrl(projectWiki, { path: '/A', remoteUrl: 'https://x/1/A' }, project), 'https://x/1/A');
    assert.strictEqual(
      pageWebUrl(projectWiki, { path: '/Getting Started' }, project),
      `${project}/_wiki/wikis/Fabrikam.wiki?pagePath=%2FGetting%20Started`,
    );
    assert.strictEqual(pageWebUrl({ ...projectWiki, remoteUrl: 'https://x/w' }, undefined, project), 'https://x/w');
  });
});
