// Unit tests for the Simple view task cards (lib/cards.js, served to the browser as /cards.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/cards');

const agents = {
  b: { id: 'b', name: 'Builder', statusLine: { state: 'working' } },
  q: { id: 'q', name: 'QA', statusLine: { state: 'blocked' } },
};
const task = (extra = {}) => ({ id: 't1', title: 'Add CSV export', detail: 'Long description', status: 'todo', agentId: null, priority: 'medium', comments: [], createdAt: 1, ...extra });

test('a card shows only title, assignee, status and priority', () => {
  const v = C.cardView(task(), agents);
  assert.equal(v.title, 'Add CSV export');
  assert.equal(v.assignee, 'Unassigned', 'unassigned by default');
  assert.equal(v.assigned, false);
  assert.equal(v.status, 'To do');
  assert.equal(v.priorityLabel, 'Medium');
  assert.equal(v.label, 'Add CSV export. Unassigned. To do. Medium priority.');
  assert.ok(!Object.values(v).includes('Long description'), 'the description stays in the dialog');
  assert.equal(v.hasDescription, true);
  assert.equal(C.cardView(task({ comments: [{ by: 'QA', text: 'PASS' }] })).comments, 1, 'comments are only counted on the card');
});

test('status: to do, in progress, blocked, in review, done', () => {
  const st = (t) => C.cardView(task(t), agents).status;
  assert.equal(st({ status: 'todo' }), 'To do');
  assert.equal(st({ status: 'doing', agentId: 'b' }), 'In progress');
  assert.equal(st({ status: 'blocked', agentId: 'b' }), 'Blocked');
  assert.equal(st({ status: 'doing', agentId: 'q' }), 'Blocked', 'an agent blocked on a prompt or question blocks its task');
  assert.equal(st({ status: 'review', stage: 'reviewer', agentId: 'b' }), 'In review');
  assert.equal(st({ status: 'review', stage: 'human', agentId: 'b' }), 'Waiting for you', 'A22');
  assert.equal(st({ status: 'review', stage: 'merge', top: true, agentId: 'b' }), 'Waiting for you', 'A22: not done until it is merged');
  assert.equal(st({ status: 'doing', top: true, agentId: 'q' }), 'Managing', "A7: the Captain's own question doesn't block the top-level task");
  assert.equal(st({ status: 'done', agentId: 'b' }), 'Done');
  const c = C.cardView(task({ status: 'cancelled' }));
  assert.deepEqual([c.column, c.status, c.cancelled], ['done', 'Cancelled', true]);
});

test('assignee and priority defaults; an empty title still renders', () => {
  assert.equal(C.cardView(task({ agentId: 'b', status: 'doing' }), agents).assignee, 'Builder');
  assert.equal(C.cardView(task({ agentId: 'gone' }), agents).assignee, 'Unassigned', 'a deleted teammate shows as unassigned');
  assert.equal(C.cardView(task({ priority: undefined })).priority, 'medium');
  assert.equal(C.cardView(task({ priority: 'urgent' })).priority, 'medium');
  assert.equal(C.cardView(task({ priority: 'high' })).priorityLabel, 'High');
  assert.equal(C.cardView(task({ title: '  ' })).title, 'Untitled task');
});

test('the board groups cards into the five columns, highest priority first, then newest', () => {
  const tasks = [
    task({ id: 'a', priority: 'low', createdAt: 5 }),
    task({ id: 'b', priority: 'high', createdAt: 1 }),
    task({ id: 'c', priority: 'medium', createdAt: 3 }),
    task({ id: 'd', priority: 'medium', createdAt: 4 }),
    task({ id: 'e', status: 'doing', agentId: 'b' }),
    task({ id: 'f', status: 'review', agentId: 'b' }),
    task({ id: 'g', status: 'done' }),
  ];
  const b = C.board(tasks, agents);
  assert.deepEqual(Object.keys(b), ['todo', 'progress', 'blocked', 'review', 'done']);
  assert.deepEqual(b.todo.map((v) => v.id), ['b', 'd', 'c', 'a']);
  assert.deepEqual([b.progress.length, b.blocked.length, b.review.length, b.done.length], [1, 0, 1, 1]);
  assert.deepEqual(C.COLUMNS.map((c) => c.label), ['To do', 'In progress', 'Blocked', 'In review', 'Done']);
});

test('dropping a card: on a column changes status, on a teammate assigns it', () => {
  const v = C.cardView(task({ status: 'doing', agentId: 'b' }), agents);
  assert.deepEqual(C.dropOnColumn(v, 'review'), { status: 'review' });
  assert.deepEqual(C.dropOnColumn(v, 'progress'), null, 'same column: nothing to save');
  assert.deepEqual(C.dropOnColumn(v, 'blocked'), { status: 'blocked' });
  assert.deepEqual(C.dropOnColumn(v, 'todo'), { status: 'todo' });
  assert.deepEqual(C.dropOnColumn(v, 'done'), { status: 'done' });
  assert.equal(C.dropOnColumn(v, 'nowhere'), null);
  assert.deepEqual(C.dropOnAgent(task({ agentId: 'b' }), 'q'), { agentId: 'q' });
  assert.equal(C.dropOnAgent(task({ agentId: 'b' }), 'b'), null);
  assert.deepEqual(C.dropOnAgent(task({ agentId: 'b' }), null), { agentId: null }, 'unassign');
  assert.equal(C.dropOnAgent(task(), null), null);
});

test('M1: the Developer board has a column for every status; cancelled only when there is one', () => {
  const tasks = [
    { id: 'a', status: 'todo', createdAt: 1 }, { id: 'b', status: 'blocked', createdAt: 2 }, { id: 'c', status: 'blocked', createdAt: 3 },
    { id: 'd', status: 'doing', createdAt: 1 }, { id: 'e', status: 'review', createdAt: 1 }, { id: 'f', status: 'done', createdAt: 1 },
  ];
  let cols = C.devColumns(tasks);
  assert.deepEqual(cols.map((c) => c.status), ['todo', 'doing', 'blocked', 'review', 'done']);
  assert.deepEqual(cols.find((c) => c.status === 'blocked').tasks.map((t) => t.id), ['c', 'b'], 'newest first');
  assert.equal(cols.reduce((n, c) => n + c.tasks.length, 0), tasks.length, 'every task is on the board');
  cols = C.devColumns([...tasks, { id: 'g', status: 'cancelled', createdAt: 1 }]);
  assert.equal(cols.at(-1).status, 'cancelled'); assert.equal(cols.at(-1).tasks.length, 1);
});
