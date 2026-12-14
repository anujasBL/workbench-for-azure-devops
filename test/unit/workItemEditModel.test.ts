import * as assert from 'assert';
import { ClassificationNode, WorkItem, WorkItemTypeCategory } from '../../src/api/types';
import {
  addLinkOps,
  categoryOf,
  creatableTypes,
  flattenClassification,
  groupIterations,
  hasLink,
  hasRichFormatting,
  htmlToPlainText,
  joinTags,
  LINK_TYPES,
  linkedWorkItemId,
  looksLikeAccountName,
  newWorkItemOps,
  parentLink,
  parseTags,
  peopleFromTeams,
  relatedWorkGroups,
  removeLinkOps,
  sameTags,
  setFieldOps,
  suggestedChildType,
  tagProblem,
  titleProblem,
  workItemApiUrl,
  workItemLinks,
} from '../../src/workitems/workItemEditModel';

const ORG = 'https://dev.azure.com/contoso';

const CATEGORIES: WorkItemTypeCategory[] = [
  { name: 'Epic Category', referenceName: 'Microsoft.EpicCategory', defaultWorkItemType: { name: 'Epic' }, workItemTypes: [{ name: 'Epic' }] },
  { name: 'Feature Category', referenceName: 'Microsoft.FeatureCategory', defaultWorkItemType: { name: 'Feature' }, workItemTypes: [{ name: 'Feature' }] },
  {
    name: 'Requirement Category',
    referenceName: 'Microsoft.RequirementCategory',
    defaultWorkItemType: { name: 'User Story' },
    workItemTypes: [{ name: 'User Story' }],
  },
  { name: 'Task Category', referenceName: 'Microsoft.TaskCategory', defaultWorkItemType: { name: 'Task' }, workItemTypes: [{ name: 'Task' }] },
  { name: 'Bug Category', referenceName: 'Microsoft.BugCategory', defaultWorkItemType: { name: 'Bug' }, workItemTypes: [{ name: 'Bug' }] },
  {
    name: 'Hidden Types Category',
    referenceName: 'Microsoft.HiddenCategory',
    defaultWorkItemType: { name: 'Code Review Request' },
    workItemTypes: [{ name: 'Code Review Request' }, { name: 'Test Plan' }, { name: 'Shared Steps' }],
  },
];

function item(relations: Array<{ rel: string; url: string }>, rev = 7): WorkItem {
  return { id: 10, rev, fields: {}, relations };
}

describe('workItemEditModel', () => {
  describe('links', () => {
    it('builds and reads work item link URLs', () => {
      assert.strictEqual(workItemApiUrl(`${ORG}/`, 42), `${ORG}/_apis/wit/workItems/42`);
      assert.strictEqual(linkedWorkItemId(`${ORG}/_apis/wit/workItems/42`), 42);
      assert.strictEqual(linkedWorkItemId(`${ORG}/_apis/wit/workitems/42/`), 42);
      assert.strictEqual(linkedWorkItemId('vstfs:///Git/Commit/abc'), undefined);
    });

    it('lists links to work items only, with friendly names and their positions', () => {
      const w = item([
        { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/x' },
        { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${ORG}/_apis/wit/workItems/1` },
        { rel: 'System.LinkTypes.Related', url: `${ORG}/_apis/wit/workItems/2` },
        { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: `${ORG}/_apis/wit/workItems/3` },
      ]);
      assert.deepStrictEqual(
        workItemLinks(w).map((l) => [l.index, l.label, l.id]),
        [
          [1, 'Parent', 1],
          [2, 'Related', 2],
          [3, 'Microsoft.VSTS.Common.TestedBy-Forward', 3],
        ],
      );
      assert.strictEqual(parentLink(w)?.id, 1);
      assert.ok(hasLink(w, LINK_TYPES.related.rel, 2));
      assert.ok(!hasLink(w, LINK_TYPES.related.rel, 1));
      assert.strictEqual(parentLink(item([])), undefined);
    });

    it('adds a link guarded by the revision, replacing an old parent in the same patch', () => {
      assert.deepStrictEqual(addLinkOps(7, LINK_TYPES.related.rel, 'u'), [
        { op: 'test', path: '/rev', value: 7 },
        { op: 'add', path: '/relations/-', value: { rel: 'System.LinkTypes.Related', url: 'u' } },
      ]);
      assert.deepStrictEqual(addLinkOps(7, LINK_TYPES.parent.rel, 'u', 3).map((o) => o.op + ' ' + o.path), [
        'test /rev',
        'remove /relations/3',
        'add /relations/-',
      ]);
    });

    it('groups related work by link type in the Azure DevOps order, keeping items that could not be loaded', () => {
      const url = (id: number) => `${ORG}/_apis/wit/workItems/${id}`;
      const w = item([
        { rel: 'System.LinkTypes.Related', url: url(5) },
        { rel: 'Microsoft.VSTS.Common.TestedBy-Forward', url: url(9) },
        { rel: 'System.LinkTypes.Hierarchy-Forward', url: url(3) },
        { rel: 'ArtifactLink', url: 'vstfs:///Git/Commit/x' },
        { rel: 'System.LinkTypes.Hierarchy-Forward', url: url(4) },
        { rel: 'System.LinkTypes.Hierarchy-Forward', url: url(3) },
        { rel: 'System.LinkTypes.Hierarchy-Reverse', url: url(1) },
      ]);
      const loaded: WorkItem[] = [1, 3, 5, 9].map((id) => ({ id, rev: 1, fields: { 'System.Title': `Item ${id}` } }));
      assert.deepStrictEqual(
        relatedWorkGroups(w, loaded).map((g) => [g.label, g.items.map((i) => [i.id, i.item?.fields['System.Title'] ?? null])]),
        [
          ['Parent', [[1, 'Item 1']]],
          [
            'Child',
            [
              [3, 'Item 3'],
              [4, null],
            ],
          ],
          ['Related', [[5, 'Item 5']]],
          ['Microsoft.VSTS.Common.TestedBy-Forward', [[9, 'Item 9']]],
        ],
      );
      assert.deepStrictEqual(relatedWorkGroups(item([]), []), []);
    });

    it('removes links from the highest index down, since each removal shifts the rest', () => {
      assert.deepStrictEqual(
        removeLinkOps(4, [1, 5, 3, 5]).map((o) => o.path),
        ['/rev', '/relations/5', '/relations/3', '/relations/1'],
      );
    });
  });

  describe('types', () => {
    it('offers creatable types in backlog order without hidden or disabled ones', () => {
      const types = ['Task', 'Bug', 'Code Review Request', 'Issue', 'Epic', 'User Story', 'Feature', 'Test Plan', 'Old'].map((name) => ({
        name,
        isDisabled: name === 'Old',
      }));
      assert.deepStrictEqual(
        creatableTypes(types, CATEGORIES).map((t) => t.name),
        ['Epic', 'Feature', 'User Story', 'Task', 'Bug', 'Issue'],
      );
    });

    it('suggests the next backlog level down for a child', () => {
      assert.strictEqual(categoryOf('user story', CATEGORIES), 'Microsoft.RequirementCategory');
      assert.strictEqual(suggestedChildType('Epic', CATEGORIES), 'Feature');
      assert.strictEqual(suggestedChildType('Feature', CATEGORIES), 'User Story');
      assert.strictEqual(suggestedChildType('User Story', CATEGORIES), 'Task');
      assert.strictEqual(suggestedChildType('Bug', CATEGORIES), 'Task');
      assert.strictEqual(suggestedChildType('Task', CATEGORIES), undefined);
      assert.strictEqual(suggestedChildType('Issue', CATEGORIES), undefined);
    });
  });

  describe('areas and iterations', () => {
    const root: ClassificationNode = {
      name: 'Fabrikam',
      path: '\\Fabrikam\\Iteration',
      children: [
        { name: 'Sprint 1', attributes: { startDate: '2026-11-16T00:00:00Z', finishDate: '2026-11-27T00:00:00Z' } },
        { name: 'Sprint 2', attributes: { startDate: '2026-11-30T00:00:00Z', finishDate: '2026-12-11T00:00:00Z' } },
        {
          name: 'Release 2',
          children: [{ name: 'Sprint 3', attributes: { startDate: '2026-12-14T00:00:00Z', finishDate: '2026-12-25T00:00:00Z' } }],
        },
        { name: 'Sprint 0', attributes: { startDate: '2026-11-02T00:00:00Z', finishDate: '2026-11-13T00:00:00Z' } },
      ],
    };

    it('flattens the tree into field-format paths built from names', () => {
      assert.deepStrictEqual(
        flattenClassification(root).map((e) => [e.path, e.depth]),
        [
          ['Fabrikam', 0],
          ['Fabrikam\\Sprint 1', 1],
          ['Fabrikam\\Sprint 2', 1],
          ['Fabrikam\\Release 2', 1],
          ['Fabrikam\\Release 2\\Sprint 3', 2],
          ['Fabrikam\\Sprint 0', 1],
        ],
      );
    });

    it('puts the current sprint first, then upcoming, then past most recent first', () => {
      const g = groupIterations(flattenClassification(root), new Date('2026-12-11T15:00:00Z'));
      assert.deepStrictEqual(g.current.map((e) => e.name), ['Sprint 2'], 'the finish day still counts');
      assert.deepStrictEqual(g.upcoming.map((e) => e.name), ['Sprint 3']);
      assert.deepStrictEqual(g.past.map((e) => e.name), ['Sprint 1', 'Sprint 0']);
      assert.deepStrictEqual(g.undated.map((e) => e.name), ['Fabrikam', 'Release 2']);
    });
  });

  describe('fields', () => {
    it('checks titles', () => {
      assert.strictEqual(titleProblem('  Fix login '), undefined);
      assert.ok(titleProblem('   '));
      assert.ok(titleProblem('x'.repeat(256)));
    });

    it('reads, joins and compares tags', () => {
      assert.deepStrictEqual(parseTags(' api;  UI ; api; ;Backend'), ['api', 'UI', 'Backend']);
      assert.strictEqual(joinTags(['api', 'UI', 'API']), 'api; UI');
      assert.ok(sameTags(['UI', 'api'], ['API', 'ui']));
      assert.ok(!sameTags(['UI'], ['UI', 'api']));
      assert.strictEqual(tagProblem('release-1'), undefined);
      assert.ok(tagProblem('a;b'));
      assert.ok(tagProblem(' '));
    });

    it('sets a field, or removes it when cleared and set', () => {
      assert.deepStrictEqual(setFieldOps(3, 'System.Title', 'New', true), [
        { op: 'test', path: '/rev', value: 3 },
        { op: 'add', path: '/fields/System.Title', value: 'New' },
      ]);
      assert.deepStrictEqual(setFieldOps(3, 'System.AssignedTo', '', true), [
        { op: 'test', path: '/rev', value: 3 },
        { op: 'remove', path: '/fields/System.AssignedTo' },
      ]);
      assert.deepStrictEqual(setFieldOps(3, 'System.Tags', '', false), [{ op: 'test', path: '/rev', value: 3 }]);
    });

    it('builds the create patch with only the fields given', () => {
      assert.deepStrictEqual(newWorkItemOps({ title: ' Write tests ' }), [{ op: 'add', path: '/fields/System.Title', value: 'Write tests' }]);
      assert.deepStrictEqual(
        newWorkItemOps({
          title: 'Write tests',
          parentUrl: `${ORG}/_apis/wit/workItems/5`,
          areaPath: 'Fabrikam\\Web',
          iterationPath: 'Fabrikam\\Sprint 2',
          assignedTo: 'jamal@contoso.com',
        }).map((o) => o.path),
        ['/fields/System.Title', '/fields/System.AreaPath', '/fields/System.IterationPath', '/fields/System.AssignedTo', '/relations/-'],
      );
      const parent = newWorkItemOps({ title: 't', parentUrl: 'u' })[1] as { value: unknown };
      assert.deepStrictEqual(parent.value, { rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'u' });
    });
  });

  describe('description', () => {
    it('turns HTML into readable plain text', () => {
      assert.strictEqual(
        htmlToPlainText('<div>First &amp; second</div><div>Line<br>break</div><ul><li>one</li><li>two</li></ul><p>It&#39;s &lt;done&gt;&nbsp;</p>'),
        "First & second\nLine\nbreak\n\n• one\n• two\nIt's <done>",
      );
      assert.strictEqual(htmlToPlainText(''), '');
    });

    it('spots formatting that plain text would lose', () => {
      assert.ok(!hasRichFormatting('<div>Plain</div><div><br></div><p>text</p>'));
      assert.ok(hasRichFormatting('See <a href="x">this</a>'));
      assert.ok(hasRichFormatting('<ul><li>x</li></ul>'));
      assert.ok(hasRichFormatting('<b>bold</b>'));
      assert.ok(hasRichFormatting('<img src="x">'));
    });
  });

  describe('people', () => {
    it('lists team members once, without groups, by name', () => {
      const people = peopleFromTeams([
        { identity: { id: '2', displayName: 'Zoe', uniqueName: 'zoe@contoso.com' } },
        { identity: { id: '1', displayName: 'Amir', uniqueName: 'amir@contoso.com' } },
        { identity: { id: '2', displayName: 'Zoe', uniqueName: 'zoe@contoso.com' } },
        { identity: { id: '3', displayName: '[Fabrikam]\\Contributors', uniqueName: 'x', isContainer: true } },
        { identity: { id: '4', displayName: 'No account' } },
      ]);
      assert.deepStrictEqual(people.map((p) => p.uniqueName), ['amir@contoso.com', 'zoe@contoso.com']);
    });

    it('accepts an email or DOMAIN\\user typed by hand', () => {
      assert.ok(looksLikeAccountName('sam@fabrikam.com'));
      assert.ok(looksLikeAccountName('FABRIKAM\\sam'));
      assert.ok(!looksLikeAccountName('Sam Smith'));
    });
  });
});
