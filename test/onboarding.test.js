// Unit tests for onboarding (lib/onboarding.js, served to the browser as /onboarding.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const O = require('../lib/onboarding');

test('the welcome shows on a first visit only: never after it was finished or skipped, or once projects exist', () => {
  assert.equal(O.shouldShow({ seen: false, projects: 0 }), true);
  assert.equal(O.shouldShow({ seen: true, projects: 0 }), false, 'finished or skipped before');
  assert.equal(O.shouldShow({ seen: false, projects: 2 }), false, 'already set up: not interrupted');
  assert.ok(O.CONCEPTS.length >= 4 && O.CONCEPTS.every((c) => c.title && c.text.length > 40), 'each concept has a title and an explanation');
  for (const word of ['team', 'role', 'task', 'Captain', 'Simple']) assert.ok(O.CONCEPTS.some((c) => (c.title + c.text).includes(word)), `explains ${word}`);
});

test('tour: next, back, finish; steps whose target is missing are skipped', () => {
  let t = O.startTour();
  assert.equal(t.steps.length, O.TOUR.length);
  assert.equal(O.current(t).target, '#sidebar'); assert.equal(O.progress(t), `1 of ${O.TOUR.length}`);
  assert.equal(O.current(O.back(t)).target, '#sidebar', 'back on the first step stays');
  t = O.next(O.next(t)); assert.equal(t.i, 2);
  t = O.back(t); assert.equal(t.i, 1);
  for (let i = 0; i < 50; i++) t = O.next(t);
  assert.equal(t.done, true); assert.equal(O.current(t), null); assert.equal(O.progress(t), '');
  assert.equal(O.next(t), t, 'a finished tour stays finished');
  const onlySome = O.startTour((s) => ['.s-team-wrap', '#btn-bell'].includes(s.target));
  assert.deepEqual(onlySome.steps.map((s) => s.target), ['.s-team-wrap', '#btn-bell']);
  assert.equal(O.startTour(() => false).done, true, 'nothing to show: done at once');
  assert.equal(O.stop(O.startTour()).done, true, 'ending early');
  for (const s of O.TOUR) assert.ok(s.target && s.title && s.text, 'every step has a target and words');
});

test('the sample project is consistent: a test suite, agents for every assignment, folders that exist', () => {
  const X = O.SAMPLE;
  assert.ok(X.files['package.json'] && JSON.parse(X.files['package.json']).scripts.test, 'it has a test command');
  assert.ok(Object.keys(X.files).some((f) => f.startsWith('test/')), 'and tests');
  const agents = new Set(X.agents.map((a) => a.key));
  assert.ok(X.agents.some((a) => a.roleKey === 'manager'), 'a Captain');
  for (const t of X.tasks) {
    if (t.agent) assert.ok(agents.has(t.agent), `${t.title}: assigned to a sample agent`);
    if (t.folder) assert.ok(X.folders.some((f) => f.key === t.folder && f.group === 'tasks'), `${t.title}: folder exists`);
    assert.ok(['high', 'medium', 'low'].includes(t.priority));
  }
  assert.ok(new Set(X.tasks.map((t) => t.priority)).size === 3, 'every priority shows up on the board');
});

test('the sample project\'s own tests pass', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawnSync } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-sample-'));
  for (const [rel, text] of Object.entries(O.SAMPLE.files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  const r = spawnSync(process.execPath, ['--test', 'test/'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
