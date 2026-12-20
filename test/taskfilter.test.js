const test = require('node:test');
const assert = require('node:assert');
const F = require('../lib/taskfilter');

const agents = { a1: { id: 'a1', name: 'Builder' }, a2: { id: 'a2', name: 'Tech lead' } };
const tasks = [
  { id: 'aa11', title: 'Add CSV export', detail: 'Excel friendly', status: 'done', agentId: 'a1', priority: 'high', doneAt: 50, comments: [{ by: 'QA', text: 'PASS: npm test' }] },
  { id: 'bb22', title: 'Fix login bug', status: 'doing', agentId: 'a2', priority: 'medium', summary: '' },
  { id: 'cc33', title: 'Write docs', status: 'todo', agentId: null, priority: 'low' },
  { id: 'dd44', title: 'Old idea', status: 'cancelled', agentId: 'a1', cancelledAt: 70 },
  { id: 'ee55', title: 'Ship export to S3', status: 'done', agentId: 'a2', summary: 'Uploads the CSV nightly', doneAt: 90 },
];
const ids = (f) => F.filterTasks(tasks, { ...F.EMPTY, ...f }, agents).map((t) => t.id);

test('no filter returns every task, in order', () => {
  assert.equal(F.isActive(F.EMPTY), false);
  assert.equal(F.isActive({ q: '   ' }), false);
  assert.deepEqual(ids({}), ['aa11', 'bb22', 'cc33', 'dd44', 'ee55']);
});

test('search: every word must appear in the title, description, summary, comments, id or assignee; case ignored', () => {
  assert.deepEqual(ids({ q: 'export' }), ['aa11', 'ee55']);
  assert.deepEqual(ids({ q: 'CSV nightly' }), ['ee55'], 'words can come from different fields');
  assert.deepEqual(ids({ q: 'excel' }), ['aa11'], 'description');
  assert.deepEqual(ids({ q: 'pass' }), ['aa11'], 'comments');
  assert.deepEqual(ids({ q: 'bb2' }), ['bb22'], 'id');
  assert.deepEqual(ids({ q: 'tech lead' }), ['bb22', 'ee55'], 'assignee name');
  assert.deepEqual(ids({ q: 'nothing-like-this' }), []);
});

test('filters: who (or unassigned), priority (missing = medium), status (or every open task)', () => {
  assert.deepEqual(ids({ who: 'a1' }), ['aa11', 'dd44']);
  assert.deepEqual(ids({ who: 'none' }), ['cc33']);
  assert.deepEqual(ids({ priority: 'medium' }), ['bb22', 'dd44', 'ee55']);
  assert.deepEqual(ids({ status: 'open' }), ['bb22', 'cc33']);
  assert.deepEqual(ids({ status: 'cancelled' }), ['dd44']);
  assert.deepEqual(ids({ status: 'done', who: 'a2', q: 's3' }), ['ee55'], 'filters combine');
});

test('the Done column shows the most recently finished first, and the rest on request', () => {
  const many = Array.from({ length: 15 }, (_, i) => ({ id: `t${i}`, status: 'done', doneAt: i }));
  const d = F.doneColumn(many);
  assert.equal(d.shown.length, F.DONE_LIMIT); assert.equal(d.hidden, 3);
  assert.equal(d.shown[0].id, 't14', 'newest first');
  const all = F.doneColumn(many, { showAll: true });
  assert.equal(all.shown.length, 15); assert.equal(all.hidden, 0);
  assert.deepEqual(F.doneColumn(tasks.filter((t) => ['done', 'cancelled'].includes(t.status))).shown.map((t) => t.id), ['ee55', 'dd44', 'aa11'], 'cancelled tasks sort by when they were cancelled');
});

test('summary reads naturally', () => {
  assert.equal(F.summary(1, 1), '1 of 1 task matches');
  assert.equal(F.summary(3, 40), '3 of 40 tasks match');
});
