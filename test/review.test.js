// H4: approving and rejecting follow the same review-stage rules (lib/review.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { reviewError } = require('../lib/review');

const names = { r1: 'QA', l1: 'Architect' };
const nameOf = (id) => names[id] || null;
const manager = { id: 'm1', level: 'manager', roleKey: 'manager' };
const lead = { id: 'l1', level: 'lead', roleKey: 'lead' };
const reviewer = { id: 'r1', level: 'lead', roleKey: 'reviewer' };
const task = (stage, extra = {}) => ({ agentId: 'd1', status: 'review', stage, ...extra });
const check = (t, who, action) => { const e = reviewError(t, who, action, nameOf); return e ? e.status : 200; };

test('approve and reject give the same answer at every stage', () => {
  const stages = ['checks', 'lead', 'reviewer', 'manager', 'human'];
  for (const stage of stages) for (const who of [manager, lead, reviewer]) for (const rid of [undefined, 'r1', 'gone']) {
    const t = task(stage, { reviewerId: rid });
    const a = reviewError(t, who, 'approve', nameOf); const r = reviewError(t, who, 'reject', nameOf);
    assert.equal(a && a.status, r && r.status, `${stage} ${who.roleKey} reviewer=${rid}`);
  }
});

test('the stage matrix', () => {
  const rows = [
    // stage, reviewerId, [manager, lead, reviewer]
    ['checks', null, [409, 409, 409]],
    ['human', null, [403, 403, 403]],
    ['manager', null, [200, 403, 403]],
    ['lead', null, [200, 200, 403]],
    ['reviewer', 'r1', [200, 403, 200]],
    ['reviewer', 'gone', [200, 200, 200]], // the assigned reviewer no longer exists
    ['reviewer', null, [200, 200, 200]],
  ];
  for (const [stage, rid, want] of rows) for (const action of ['approve', 'reject']) {
    assert.deepEqual([manager, lead, reviewer].map((w) => check(task(stage, { reviewerId: rid }), w, action)), want, `${action} at ${stage} (${rid})`);
  }
});

test('own task, and tasks not in review, are refused for both', () => {
  for (const action of ['approve', 'reject']) {
    assert.deepEqual(reviewError(task('lead', { agentId: 'l1' }), lead, action), { status: 403, error: 'You cannot review your own task.' });
    assert.equal(reviewError({ agentId: 'd1', status: 'doing' }, manager, action).status, 409);
  }
  assert.match(reviewError(task('reviewer', { reviewerId: 'r1' }), lead, 'reject', nameOf).error, /waiting for QA's review/);
  assert.match(reviewError(task('human'), manager, 'reject').error, /waiting for the human's approval/);
});

test('M13: with no choice, mergeTarget merges into the start branch only when it is checked out', () => {
  const { mergeTarget } = require('../lib/review');
  assert.deepEqual(mergeTarget({ base: 'main', current: 'main' }), { target: 'main', checkedOut: true });
  const r = mergeTarget({ base: 'main', current: 'feature', name: 'Ada' });
  assert.equal(r.canInto, 'feature'); assert.match(r.error, /Ada's work started from main, but the main project folder has feature checked out/);
  assert.deepEqual(mergeTarget({ base: 'HEAD', current: 'dev' }), { target: 'dev', checkedOut: true }, 'no recorded base: the checked-out branch');
  assert.deepEqual(mergeTarget({ current: 'dev' }), { target: 'dev', checkedOut: true });
  assert.match(mergeTarget({ base: 'main', current: 'HEAD' }).error, /detached HEAD/);
});

test('choosing the merge target: any local branch, checked out or not; never an unknown branch or the agent\'s own', () => {
  const { mergeTarget } = require('../lib/review');
  const branches = ['main', 'feature', 'release', 'keelfleet/ada'];
  assert.deepEqual(mergeTarget({ base: 'main', current: 'feature', into: 'feature', branches }), { target: 'feature', checkedOut: true });
  assert.deepEqual(mergeTarget({ base: 'main', current: 'feature', into: 'main', branches }), { target: 'main', checkedOut: false }, 'merged without switching the folder');
  assert.deepEqual(mergeTarget({ base: 'main', current: 'HEAD', into: 'release', branches }), { target: 'release', checkedOut: false }, 'a detached folder is fine when a branch is chosen');
  assert.match(mergeTarget({ current: 'main', into: 'nope', branches }).error, /no branch called nope/);
  assert.match(mergeTarget({ current: 'main', into: 'keelfleet/ada', branches, own: 'keelfleet/ada', name: 'Ada' }).error, /Ada's own branch/);
});
