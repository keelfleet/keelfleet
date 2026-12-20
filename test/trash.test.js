const test = require('node:test');
const assert = require('node:assert');
const T = require('../lib/trash');
const PERSIST = require('../lib/persist');

test('the trash keeps a week of deletes, at most MAX_ITEMS, newest last', () => {
  const now = 100 * 864e5;
  let trash = [{ id: 'old', at: now - T.KEEP_MS - 1 }, { id: 'recent', at: now - 1000 }];
  trash = T.add(trash, { id: 'new', at: now }, now);
  assert.deepEqual(trash.map((x) => x.id), ['recent', 'new']);
  let many = [];
  for (let i = 0; i < T.MAX_ITEMS + 5; i++) many = T.add(many, { id: `x${i}`, at: now }, now);
  assert.equal(many.length, T.MAX_ITEMS);
  assert.equal(many[many.length - 1].id, `x${T.MAX_ITEMS + 4}`);
});

test('the browser sees what was deleted and until when, never the data', () => {
  const s = T.summary({ id: 'z', kind: 'task', at: 5, label: 'Fix login', projectId: 'p', data: { secret: 1 } });
  assert.deepEqual(s, { id: 'z', kind: 'task', at: 5, label: 'Fix login', projectId: 'p', until: 5 + T.KEEP_MS });
});

test('a restored task that was in progress comes back to "to do", still assigned; finished ones as they were', () => {
  const doing = T.restoredTask({ id: 't', status: 'review', stage: 'reviewer', reviewerId: 'r', agentId: 'a', route: ['reviewer'] });
  assert.equal(doing.status, 'todo'); assert.equal(doing.agentId, 'a'); assert.equal(doing.stage, null); assert.equal(doing.reviewerId, null);
  assert.equal(T.restoredTask({ status: 'done', doneAt: 3 }).status, 'done');
  assert.equal(T.restoredTask({ status: 'cancelled' }).status, 'cancelled');
});

test('restored agents are stopped', () => {
  const a = T.restoredAgent({ id: 'a', status: 'running', queued: true, lastError: 'x', hasRun: true });
  assert.deepEqual([a.status, a.queued, a.lastError, a.hasRun], ['stopped', false, undefined, true]);
});

test('checkState accepts Keelfleet state (or an export) and refuses anything else', () => {
  assert.equal(PERSIST.checkState({ projects: [], agents: [], tasks: [] }), null);
  assert.equal(PERSIST.checkState({ projects: [{ id: 'p', name: 'x', path: '/x' }], agents: [], tasks: [], keelfleetExport: 1 }), null);
  assert.match(PERSIST.checkState(null), /not Keelfleet state/);
  assert.match(PERSIST.checkState([]), /not Keelfleet state/);
  assert.match(PERSIST.checkState({ projects: {} }), /not Keelfleet state/);
  assert.match(PERSIST.checkState({ projects: [], agents: [], tasks: [{}] }), /task without an id/);
  assert.match(PERSIST.checkState({ projects: [{ id: 'p' }], agents: [], tasks: [] }), /project without a name or folder/);
  assert.match(PERSIST.checkState({ projects: [], agents: [{ id: 'a', name: 'x', projectId: 'gone' }], tasks: [] }), /agent .* belongs to no project/);
});
