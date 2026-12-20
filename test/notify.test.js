const test = require('node:test');
const assert = require('node:assert');
const N = require('../lib/notify');

const P = { projectId: 'p1', projectName: 'Shop' };
const q = { kind: 'question', id: 'q1', ...P, x: { agentName: 'Builder', text: 'Which port should the API use?' } };
const pr = { kind: 'prompt', id: 'pr1', ...P, x: { agentName: 'QA', kind: 'prompt', question: 'Allow npm install?' } };
const login = { kind: 'prompt', id: 'pr2', ...P, x: { agentName: 'QA', kind: 'login', question: 'Sign in to Claude' } };
const review = { kind: 'review', id: 't1', ...P, x: { title: 'Add CSV export', summary: 'Added export and tests' } };
const merge = { kind: 'merge', id: 'm1', ...P, x: { requestedBy: 'Captain', agentName: 'Builder', title: 'Add CSV export' } };
const err = { kind: 'error', id: 'a1', ...P, x: { name: 'Gem', lastError: 'Gemini CLI is not installed' } };
const lesson = { kind: 'lesson', id: 'l1', ...P, x: { text: 'Use pnpm' } };
const limit = { kind: 'limit', id: 'lima1', ...P, x: { name: 'Builder' } };

test('nothing that is already there when the page opens notifies', () => {
  const r = N.diff(null, [q, pr]);
  assert.deepEqual(r.fresh, []);
  assert.ok(r.seen.has('question:q1'));
});

test('new blocked work and approvals notify; lessons and usage warnings don\'t; seen items never notify twice', () => {
  const first = N.diff(null, [q]).seen;
  const r = N.diff(first, [q, pr, review, lesson, limit]);
  assert.deepEqual(r.fresh.map((i) => i.id), ['pr1', 't1']);
  assert.deepEqual(N.diff(r.seen, [q, pr, review, lesson, limit]).fresh, []);
  // gone and back again counts as new
  const without = N.diff(r.seen, [q]).seen;
  assert.deepEqual(N.diff(without, [q, pr]).fresh.map((i) => i.id), ['pr1']);
});

test('each kind says who needs what, with the project', () => {
  const [m] = N.messages([q]);
  assert.deepEqual(m, { title: 'Builder has a question', body: 'Shop: Which port should the API use?', tag: 'keelfleet-question:q1', projectId: 'p1' });
  assert.equal(N.describe(pr).title, 'QA asks for permission');
  assert.equal(N.describe(login).title, 'QA needs you to sign in');
  assert.equal(N.describe(review).title, '"Add CSV export" is ready for your review');
  assert.equal(N.describe(merge).title, 'Captain asks to merge Builder\'s work');
  assert.equal(N.describe(err).title, 'Gem couldn\'t start');
  assert.equal(N.describe(err).body, 'Gemini CLI is not installed');
  assert.ok(N.describe({ kind: 'question', x: { agentName: 'A', text: 'x'.repeat(500) } }).body.length <= 160, 'long text is cut');
});

test('a burst becomes one summary notification', () => {
  const other = { ...q, id: 'q9', projectId: 'p2', projectName: 'Blog' };
  const many = N.messages([q, pr, review, merge, other]);
  assert.equal(many.length, 1);
  assert.equal(many[0].title, '5 things need you');
  assert.equal(many[0].body, 'In Shop, Blog. Open Keelfleet to see them.');
  assert.equal(N.messages([q, pr, review]).length, 3);
});
