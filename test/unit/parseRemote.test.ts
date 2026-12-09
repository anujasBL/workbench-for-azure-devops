import * as assert from 'assert';
import { parseAdoRemote } from '../../src/remote/parseRemote';

function expectRemote(url: string, organization: string, project: string, repository: string): void {
  const r = parseAdoRemote(url);
  assert.ok(r, `expected ${url} to parse`);
  assert.strictEqual(r.organization, organization, 'organization');
  assert.strictEqual(r.project, project, 'project');
  assert.strictEqual(r.repository, repository, 'repository');
}

describe('parseAdoRemote', () => {
  describe('dev.azure.com HTTPS', () => {
    it('parses the standard form', () => {
      expectRemote('https://dev.azure.com/contoso/Fabrikam/_git/web', 'contoso', 'Fabrikam', 'web');
    });

    it('parses with a user name before the host', () => {
      expectRemote('https://contoso@dev.azure.com/contoso/Fabrikam/_git/web', 'contoso', 'Fabrikam', 'web');
    });

    it('parses with user and password before the host', () => {
      expectRemote('https://me:secret@dev.azure.com/contoso/Fabrikam/_git/web', 'contoso', 'Fabrikam', 'web');
    });

    it('decodes spaces and other escaped characters', () => {
      expectRemote('https://dev.azure.com/contoso/My%20Project/_git/My%20Repo', 'contoso', 'My Project', 'My Repo');
    });

    it('uses the repository name as project when the project segment is omitted', () => {
      expectRemote('https://dev.azure.com/contoso/_git/Fabrikam', 'contoso', 'Fabrikam', 'Fabrikam');
    });

    it('ignores the _optimized and _full segments', () => {
      expectRemote('https://dev.azure.com/contoso/Fabrikam/_git/_optimized/web', 'contoso', 'Fabrikam', 'web');
      expectRemote('https://dev.azure.com/contoso/Fabrikam/_git/_full/web', 'contoso', 'Fabrikam', 'web');
    });

    it('tolerates a trailing slash and surrounding whitespace', () => {
      expectRemote('  https://dev.azure.com/contoso/Fabrikam/_git/web/\n', 'contoso', 'Fabrikam', 'web');
    });

    it('is case-insensitive on the host and _git marker but keeps name casing', () => {
      expectRemote('https://DEV.AZURE.COM/Contoso/Fabrikam/_GIT/Web', 'Contoso', 'Fabrikam', 'Web');
    });

    it('builds the org REST URL and repository web URL', () => {
      const r = parseAdoRemote('https://dev.azure.com/contoso/My%20Project/_git/web');
      assert.ok(r);
      assert.strictEqual(r.orgUrl, 'https://dev.azure.com/contoso');
      assert.strictEqual(r.webUrl, 'https://dev.azure.com/contoso/My%20Project/_git/web');
    });
  });

  describe('visualstudio.com HTTPS', () => {
    it('parses the standard form', () => {
      expectRemote('https://contoso.visualstudio.com/Fabrikam/_git/web', 'contoso', 'Fabrikam', 'web');
    });

    it('parses DefaultCollection URLs', () => {
      expectRemote('https://contoso.visualstudio.com/DefaultCollection/Fabrikam/_git/web', 'contoso', 'Fabrikam', 'web');
      expectRemote('https://contoso.visualstudio.com/defaultcollection/_git/Fabrikam', 'contoso', 'Fabrikam', 'Fabrikam');
    });

    it('parses the project-less form', () => {
      expectRemote('https://contoso.visualstudio.com/_git/Fabrikam', 'contoso', 'Fabrikam', 'Fabrikam');
    });

    it('parses with a user name and the _optimized segment', () => {
      expectRemote('https://contoso@contoso.visualstudio.com/Fabrikam/_git/_optimized/web', 'contoso', 'Fabrikam', 'web');
    });

    it('always uses dev.azure.com for the REST base URL', () => {
      const r = parseAdoRemote('https://contoso.visualstudio.com/Fabrikam/_git/web');
      assert.strictEqual(r?.orgUrl, 'https://dev.azure.com/contoso');
    });
  });

  describe('SSH', () => {
    it('parses the scp-like dev.azure.com form', () => {
      expectRemote('git@ssh.dev.azure.com:v3/contoso/Fabrikam/web', 'contoso', 'Fabrikam', 'web');
    });

    it('parses the ssh:// dev.azure.com form with and without a port', () => {
      expectRemote('ssh://git@ssh.dev.azure.com/v3/contoso/Fabrikam/web', 'contoso', 'Fabrikam', 'web');
      expectRemote('ssh://git@ssh.dev.azure.com:22/v3/contoso/Fabrikam/web', 'contoso', 'Fabrikam', 'web');
    });

    it('decodes escaped names', () => {
      expectRemote('git@ssh.dev.azure.com:v3/contoso/My%20Project/My%20Repo', 'contoso', 'My Project', 'My Repo');
    });

    it('parses the vs-ssh.visualstudio.com forms', () => {
      expectRemote('contoso@vs-ssh.visualstudio.com:v3/contoso/Fabrikam/web', 'contoso', 'Fabrikam', 'web');
      expectRemote('ssh://contoso@vs-ssh.visualstudio.com:22/v3/contoso/Fabrikam/web', 'contoso', 'Fabrikam', 'web');
    });

    it('parses the very old {org}.visualstudio.com _ssh form', () => {
      expectRemote('ssh://contoso@contoso.visualstudio.com:22/DefaultCollection/Fabrikam/_ssh/web', 'contoso', 'Fabrikam', 'web');
      expectRemote('ssh://contoso@contoso.visualstudio.com:22/Fabrikam/_ssh/web', 'contoso', 'Fabrikam', 'web');
    });

    it('rejects v3 paths with the wrong number of segments', () => {
      assert.strictEqual(parseAdoRemote('git@ssh.dev.azure.com:v3/contoso/Fabrikam'), undefined);
      assert.strictEqual(parseAdoRemote('git@ssh.dev.azure.com:v3/contoso/Fabrikam/web/extra'), undefined);
      assert.strictEqual(parseAdoRemote('git@ssh.dev.azure.com:v2/contoso/Fabrikam/web'), undefined);
    });
  });

  describe('non-Azure DevOps and malformed remotes', () => {
    const rejected = [
      '',
      '   ',
      'https://github.com/contoso/web.git',
      'git@github.com:contoso/web.git',
      'https://gitlab.com/contoso/Fabrikam/_git/web',
      'https://dev.azure.com/contoso',
      'https://dev.azure.com/contoso/Fabrikam',
      'https://dev.azure.com/contoso/Fabrikam/_git',
      'https://dev.azure.com/contoso/Fabrikam/_git/web/extra',
      'https://dev.azure.com/contoso/Fabrikam/_build',
      'https://foo.bar.visualstudio.com/Fabrikam/_git/web',
      'https://dev.azure.com/contoso/Fabrikam/_git/%E0%A4%A',
      'ftp://dev.azure.com/contoso/Fabrikam/_git/web',
      'file:///C:/repos/web',
      'C:\\repos\\web',
      '/home/me/repos/web',
      'not a url',
    ];
    for (const url of rejected) {
      it(`rejects ${JSON.stringify(url)}`, () => {
        assert.strictEqual(parseAdoRemote(url), undefined);
      });
    }

    it('handles undefined and null', () => {
      assert.strictEqual(parseAdoRemote(undefined), undefined);
      assert.strictEqual(parseAdoRemote(null), undefined);
    });
  });
});
