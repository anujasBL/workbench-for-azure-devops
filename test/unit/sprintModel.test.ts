import * as assert from 'assert';
import { WorkItem } from '../../src/api/types';
import {
  chooseTeam,
  dateRange,
  groupByPerson,
  groupByState,
  idsFromRelations,
  onlyMine,
  parentsFromRelations,
  sprintTotals,
  toSprintItems,
  workingDaysLeft,
} from '../../src/sprint/sprintModel';

function wi(id: number, state: string, extra: Record<string, unknown> = {}): WorkItem {
  return { id, fields: { 'System.Title': `Item ${id}`, 'System.WorkItemType': 'Task', 'System.State': state, ...extra } };
}

const RELATIONS = [
  { rel: null, source: null, target: { id: 1 } },
  { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 1 }, target: { id: 2 } },
  { rel: 'System.LinkTypes.Hierarchy-Forward', source: { id: 1 }, target: { id: 3 } },
  { rel: null, source: null, target: { id: 4 } },
];

describe('sprintModel', () => {
  it('reads ids and parents from iteration work item links', () => {
    assert.deepStrictEqual(idsFromRelations(RELATIONS), [1, 2, 3, 4]);
    const parents = parentsFromRelations(RELATIONS);
    assert.strictEqual(parents.get(2), 1);
    assert.strictEqual(parents.get(3), 1);
    assert.ok(!parents.has(1));
  });

  it('turns work items into sprint items', () => {
    const [item] = toSprintItems(
      [
        wi(2, 'In Progress', {
          'System.AssignedTo': { id: 'me', displayName: 'Me Myself' },
          'Microsoft.VSTS.Scheduling.RemainingWork': 3.5,
          'Microsoft.VSTS.Common.Priority': '2',
        }),
      ],
      parentsFromRelations(RELATIONS),
    );
    assert.strictEqual(item.category, 'inProgress');
    assert.strictEqual(item.assignedTo, 'Me Myself');
    assert.strictEqual(item.assignedToId, 'me');
    assert.strictEqual(item.remaining, 3.5);
    assert.strictEqual(item.priority, 2);
    assert.strictEqual(item.parentId, 1);
  });

  it('groups by state category in board order, by priority then id', () => {
    const items = toSprintItems(
      [
        wi(5, 'Done'),
        wi(4, 'To Do', { 'Microsoft.VSTS.Common.Priority': 2 }),
        wi(3, 'New', { 'Microsoft.VSTS.Common.Priority': 1 }),
        wi(6, 'To Do'),
        wi(7, 'Active'),
        wi(8, 'Removed'),
      ],
      new Map(),
    );
    const groups = groupByState(items);
    assert.deepStrictEqual(
      groups.map((g) => [g.label, g.items.map((i) => i.id)]),
      [
        ['To do', [3, 4, 6]],
        ['In progress', [7]],
        ['Done', [5]],
      ],
    );
  });

  it('groups by person: me first, others by name, unassigned last, items by state then priority', () => {
    const items = toSprintItems(
      [
        wi(1, 'Done', { 'System.AssignedTo': { id: 'z', displayName: 'Zoe' } }),
        wi(2, 'Active', { 'System.AssignedTo': { id: 'me', displayName: 'Me Myself' } }),
        wi(3, 'New'),
        wi(4, 'New', { 'System.AssignedTo': { id: 'z', displayName: 'Zoe' }, 'Microsoft.VSTS.Common.Priority': 1 }),
        wi(5, 'New', { 'System.AssignedTo': { id: 'a', displayName: 'Amir' } }),
        wi(6, 'Removed', { 'System.AssignedTo': { id: 'a', displayName: 'Amir' } }),
        wi(7, 'New', { 'System.AssignedTo': { id: 'me', displayName: 'Me Myself' } }),
      ],
      new Map(),
    );
    const groups = groupByPerson(items, { id: 'me', displayName: 'Me Myself' });
    assert.deepStrictEqual(
      groups.map((g) => [g.label, g.person?.isMe, g.items.map((i) => i.id)]),
      [
        ['Me Myself', true, [7, 2]],
        ['Amir', false, [5]],
        ['Zoe', false, [4, 1]],
        ['Unassigned', false, [3]],
      ],
    );
    assert.deepStrictEqual(new Set(groups.map((g) => g.key)).size, groups.length, 'keys are unique');
  });

  it('filters to my items by id, or by name when there is no id', () => {
    const items = toSprintItems(
      [
        wi(1, 'New', { 'System.AssignedTo': { id: 'me', displayName: 'Me' } }),
        wi(2, 'New', { 'System.AssignedTo': { id: 'you', displayName: 'Me' } }),
        wi(3, 'New', { 'System.AssignedTo': 'Me' }),
        wi(4, 'New'),
      ],
      new Map(),
    );
    assert.deepStrictEqual(
      onlyMine(items, { id: 'me', displayName: 'Me' }).map((i) => i.id),
      [1, 3],
    );
  });

  it('totals items, done items and remaining work of unfinished items', () => {
    const items = toSprintItems(
      [
        wi(1, 'Done', { 'Microsoft.VSTS.Scheduling.RemainingWork': 4 }),
        wi(2, 'Active', { 'Microsoft.VSTS.Scheduling.RemainingWork': 2.5 }),
        wi(3, 'New', { 'Microsoft.VSTS.Scheduling.RemainingWork': 1 }),
        wi(4, 'Removed', { 'Microsoft.VSTS.Scheduling.RemainingWork': 9 }),
      ],
      new Map(),
    );
    assert.deepStrictEqual(sprintTotals(items), { total: 3, done: 1, remaining: 3.5 });
  });

  it('counts working days left including today', () => {
    const iteration = { id: 'i', name: 'S', attributes: { startDate: '2026-12-07T00:00:00Z', finishDate: '2026-12-18T00:00:00Z' } };
    // Wednesday 9 December 2026: Wed, Thu, Fri, then Mon to Fri.
    assert.strictEqual(workingDaysLeft(iteration, new Date(2026, 11, 9, 15)), 8);
    // Saturday 12 December: the next week only.
    assert.strictEqual(workingDaysLeft(iteration, new Date(2026, 11, 12)), 5);
    assert.strictEqual(workingDaysLeft(iteration, new Date(2026, 11, 18)), 1);
    assert.strictEqual(workingDaysLeft(iteration, new Date(2026, 11, 19)), 0);
    assert.strictEqual(workingDaysLeft({ id: 'i', name: 'S' }, new Date()), undefined);
  });

  it('formats the date range in UTC', () => {
    const text = dateRange({ id: 'i', name: 'S', attributes: { startDate: '2026-12-01T00:00:00Z', finishDate: '2026-12-14T00:00:00Z' } });
    assert.ok(text && text.includes('1') && text.includes('14'), text);
    assert.strictEqual(dateRange({ id: 'i', name: 'S', attributes: { startDate: null, finishDate: null } }), undefined);
  });

  it('chooses the remembered team, then the default team, then the first by name', () => {
    const teams = [
      { id: 'b', name: 'Beta' },
      { id: 'd', name: 'Fabrikam Team' },
      { id: 'a', name: 'Alpha' },
    ];
    assert.strictEqual(chooseTeam(teams, 'b', 'Fabrikam')?.id, 'b');
    assert.strictEqual(chooseTeam(teams, 'gone', 'fabrikam')?.id, 'd');
    assert.strictEqual(chooseTeam(teams.filter((t) => t.id !== 'd'), undefined, 'Fabrikam')?.id, 'a');
    assert.strictEqual(chooseTeam([], undefined, 'Fabrikam'), undefined);
  });
});
