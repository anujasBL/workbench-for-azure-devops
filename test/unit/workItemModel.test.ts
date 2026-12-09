import * as assert from 'assert';
import { WorkItem } from '../../src/api/types';
import {
  assignedToMeWiql,
  branchArtifactUrl,
  branchNameFromTemplate,
  commitArtifactUrl,
  fieldText,
  hasArtifactLink,
  idsFromWiql,
  isValidBranchName,
  pullRequestArtifactUrl,
  slugify,
  summarizeLinks,
  textToCommentHtml,
  workItemIcon,
} from '../../src/workitems/workItemModel';

describe('workItemModel', () => {
  describe('assignedToMeWiql', () => {
    it('filters to the current user and project and excludes states, escaping quotes', () => {
      assert.strictEqual(
        assignedToMeWiql(['Closed', "Won't Fix", ' ']),
        "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.TeamProject] = @project AND [System.State] NOT IN ('Closed', 'Won''t Fix') ORDER BY [System.ChangedDate] DESC",
      );
    });

    it('omits the state clause when nothing is excluded', () => {
      assert.ok(!assignedToMeWiql([]).includes('NOT IN'));
    });
  });

  describe('idsFromWiql', () => {
    it('reads flat results in order', () => {
      assert.deepStrictEqual(idsFromWiql({ queryType: 'flat', workItems: [{ id: 3 }, { id: 1 }, { id: 3 }] }), [3, 1]);
    });

    it('reads tree and one-hop results from link sources and targets', () => {
      assert.deepStrictEqual(
        idsFromWiql({
          queryType: 'tree',
          workItemRelations: [
            { rel: null, source: null, target: { id: 10 } },
            { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 10 }, target: { id: 11 } },
            { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 10 }, target: { id: 12 } },
          ],
        }),
        [10, 11, 12],
      );
    });

    it('handles empty results', () => {
      assert.deepStrictEqual(idsFromWiql({}), []);
    });
  });

  it('formats field values, including identities', () => {
    assert.strictEqual(fieldText('Active'), 'Active');
    assert.strictEqual(fieldText(2), '2');
    assert.strictEqual(fieldText({ displayName: 'Ada Lovelace', uniqueName: 'ada@contoso.com' }), 'Ada Lovelace');
    assert.strictEqual(fieldText(undefined), '');
    assert.strictEqual(fieldText(null), '');
  });

  describe('branch names', () => {
    it('slugifies titles', () => {
      assert.strictEqual(slugify('Fix: crash when saving "Résumé" files!!'), 'fix-crash-when-saving-resume-files');
      assert.strictEqual(slugify('   '), '');
      assert.strictEqual(slugify('a'.repeat(60) + ' b', 50), 'a'.repeat(50));
      assert.strictEqual(slugify('word '.repeat(20), 12), 'word-word-wo');
      assert.ok(!slugify('ab-cd-ef', 3).endsWith('-'));
    });

    it('expands the template', () => {
      assert.strictEqual(
        branchNameFromTemplate('feature/${id}-${title}', { id: 42, title: 'Add login page', type: 'User Story' }),
        'feature/42-add-login-page',
      );
      assert.strictEqual(
        branchNameFromTemplate('${type}/${id}', { id: 7, title: 'x', type: 'Bug' }),
        'bug/7',
      );
    });

    it('tidies empty pieces', () => {
      assert.strictEqual(branchNameFromTemplate('feature/${id}-${title}', { id: 9, title: '!!!', type: 'Task' }), 'feature/9');
      assert.strictEqual(branchNameFromTemplate('${title}/${id}', { id: 9, title: '', type: 'Task' }), '9');
      assert.strictEqual(branchNameFromTemplate('', { id: 1, title: 'Hi', type: 'Task' }), 'feature/1-hi');
    });

    it('validates branch names', () => {
      for (const ok of ['feature/1-x', 'users/ada/fix', 'main', 'v1.2']) {
        assert.ok(isValidBranchName(ok), ok);
      }
      for (const bad of ['', 'a b', 'a..b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', '/a', 'a/', '-a', 'a.', 'a/.b', 'a.lock', 'a//b', '@', 'a@{b']) {
        assert.ok(!isValidBranchName(bad), bad);
      }
    });
  });

  describe('artifact links', () => {
    it('builds vstfs URIs', () => {
      assert.strictEqual(commitArtifactUrl('p', 'r', 'abc'), 'vstfs:///Git/Commit/p%2Fr%2Fabc');
      assert.strictEqual(pullRequestArtifactUrl('p', 'r', 12), 'vstfs:///Git/PullRequestId/p%2Fr%2F12');
      assert.strictEqual(branchArtifactUrl('p', 'r', 'refs/heads/feature/x'), 'vstfs:///Git/Ref/p%2Fr%2FGBfeature%2Fx');
    });

    const item: WorkItem = {
      id: 1,
      fields: {},
      relations: [
        { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/P%2FR%2FABC', attributes: { name: 'Fixed in Commit' } },
        { rel: 'ArtifactLink', url: 'vstfs:///Git/PullRequestId/p%2Fr%2F5' },
        { rel: 'ArtifactLink', url: 'vstfs:///Git/Ref/p%2Fr%2FGBmain' },
        { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/c/_apis/wit/workItems/99' },
        { rel: 'System.LinkTypes.Hierarchy-Forward', url: 'https://dev.azure.com/c/_apis/wit/workItems/100' },
        { rel: 'System.LinkTypes.Related', url: 'https://dev.azure.com/c/_apis/wit/workItems/101' },
      ],
    };

    it('detects existing links case-insensitively', () => {
      assert.ok(hasArtifactLink(item, commitArtifactUrl('p', 'r', 'abc')));
      assert.ok(!hasArtifactLink(item, commitArtifactUrl('p', 'r', 'def')));
    });

    it('summarizes links', () => {
      assert.deepStrictEqual(summarizeLinks(item), { pullRequests: 1, commits: 1, branches: 1, parent: 99, children: 1, related: 1 });
    });
  });

  it('escapes comment text into HTML', () => {
    assert.strictEqual(textToCommentHtml('a <b>\n\nc & "d"'), '<div>a &lt;b&gt;</div><div>&nbsp;</div><div>c &amp; &quot;d&quot;</div>');
  });

  it('picks icons by type', () => {
    assert.strictEqual(workItemIcon('Bug'), 'adoWorkbench-bug');
    assert.strictEqual(workItemIcon('Task'), 'adoWorkbench-task');
    assert.strictEqual(workItemIcon('Product Backlog Item'), 'adoWorkbench-story');
    assert.strictEqual(workItemIcon('Custom Thing'), 'adoWorkbench-work-item');
  });
});
