// The rules for sharing a goal between builders (lib/slices.js, docs/parallel-work.md). Plain functions. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const SL = require('../lib/slices');
const FLOW = require('../lib/flow');
const REVIEW = require('../lib/review');
const RISK = require('../lib/risk');
const C = require('../lib/cards');
const PLAN = require('../lib/teamplan');
const { computeCrew } = require('../lib/crew');

const team = [{ id: 'c', name: 'Captain', level: 'manager', roleKey: 'manager', isolate: true }, { id: 'l', name: 'Architect', level: 'lead', roleKey: 'lead', isolate: true }, { id: 'r', name: 'Critic', level: 'lead', roleKey: 'reviewer', isolate: true }, { id: 'b', name: 'Builder', level: 'member', roleKey: 'developer', isolate: true }, { id: 'q', name: 'QA', level: 'member', roleKey: 'qa', isolate: true }];
const by = (id) => team.find((a) => a.id === id);
const api = { id: '1', projectId: 'p', title: 'API', agentId: 'b', status: 'doing', owns: ['src/api/', 'src/db.js'], parentId: 't' }; const web = { id: '2', projectId: 'p', title: 'Web', agentId: 'l', status: 'doing', owns: ['public/'], parentId: 't' };

test('G1: what a slice owns: folders and files inside the project, nothing wider', () => {
  assert.deepEqual(SL.parseOwns('src/api/, ./src/db.js, public, src/ui/*.js').owns, ['src/api/', 'src/db.js', 'public/', 'src/ui/']);
  for (const bad of ['', '/etc', '~/x', '../other', 'src/../../x', '.', '*', 'C:/x']) assert.ok(SL.parseOwns(bad).error, bad);
});
test('G1: two open slices that claim the same files clash; finished ones and neighbours with a similar name do not', () => {
  assert.deepEqual(SL.overlap(['src/'], ['src/api/x.js']), ['src/api/x.js']); assert.deepEqual(SL.overlap(['src/app/'], ['src/app.js', 'src/apple/']), []); assert.deepEqual(SL.overlap(['SRC/a.js'], ['src/a.js']).length, 1);
  const other = { ...web, owns: ['src/db.js', 'public/'] }; assert.deepEqual(SL.clashes(api, [api, other]).map((c) => [c.task.id, c.files]), [['2', ['src/db.js']]]);
  assert.deepEqual(SL.clashes(api, [{ ...other, status: 'done' }]), []); assert.deepEqual(SL.clashes(api, [{ ...other, projectId: 'x' }]), []);
  assert.deepEqual(SL.strays(api, ['src/api/a.js', 'public/i.html', 'README.md'], [web]).map((x) => [x.file, x.owner && x.owner.id]), [['public/i.html', '2'], ['README.md', null]]);
  const v = C.cardView({ ...api, clashes: [{ agent: 'Architect', files: ['src/db.js'] }] }); assert.deepEqual(v.owns, api.owns); assert.equal(v.clash, 'Also claimed by Architect (src/db.js)');
});
test('G2: a lead may build a slice; the Critic and QA never do, so they stay independent', () => {
  assert.equal(SL.takeError(web, by('l'), true), null); assert.equal(SL.takeError(web, by('b'), true), null);
  for (const id of ['r', 'q', 'c']) assert.ok(SL.takeError(web, by(id), true), id); assert.ok(SL.takeError(web, by('b'), false), 'no branches here'); assert.equal(SL.takeError({ title: 'plain' }, by('q'), true), null);
});
test('G2: whoever built a slice can neither review nor approve the whole', () => {
  const whole = { id: 'i', agentId: 'c', status: 'review', stage: 'reviewer', reviewerId: 'l', builtBy: ['b', 'l'], integration: true };
  for (const act of ['approve', 'reject']) assert.equal(REVIEW.reviewError(whole, by('l'), act).status, 403, act);
  assert.equal(REVIEW.reviewError({ ...whole, reviewerId: 'r' }, by('r'), 'approve'), null);
  assert.equal(RISK.routeFor('medium', by('c'), team).reviewerId, 'l'); assert.equal(RISK.routeFor('medium', by('c'), team, ['b', 'l']).reviewerId, 'r');
  assert.deepEqual(RISK.routeFor('medium', by('c'), team.filter((a) => a.id !== 'r'), ['b', 'l']).stages, ['human'], 'nobody independent: you');
  assert.deepEqual(RISK.extraReviewers({ agentId: 'c', builtBy: ['q'] }, 'high', team).map((x) => x.id), ['r']);
  const slice = { ...api, status: 'review', stage: 'integrate' }; assert.equal(REVIEW.reviewError(slice, by('l'), 'approve').status, 409); assert.equal(REVIEW.reviewError(slice, by('c'), 'reject'), null); assert.equal(REVIEW.reviewError(slice, by('l'), 'reject').status, 409);
});
test('G5: only medium and large goals are split; three build at once unless you choose another number', () => {
  assert.equal(SL.splitError('medium'), null); assert.equal(SL.splitError('large'), null); assert.match(SL.splitError('small'), /small/); assert.match(SL.splitError(undefined), /--size/);
  assert.deepEqual([undefined, {}, { builders: 5 }, { builders: 0 }, { builders: '2' }, { builders: 99 }].map(SL.limitOf), [3, 3, 5, 3, 2, 3]);
  const of = (id) => by(id); const tasks = [api, web, { id: '3', agentId: 'q', status: 'doing' }, { id: '4', agentId: 'l', status: 'doing' }, { id: '5', agentId: 'c', status: 'doing', top: true }, { id: '6', agentId: 'b', status: 'todo' }, { id: '7', agentId: 'c', status: 'doing', integration: true }];
  assert.deepEqual(SL.building(tasks, of).map((t) => t.id), ['1', '2'], 'designing, testing and managing are not building');
});
test('G6: a finished slice does not hold up its builder; the next task can start', () => {
  const parked = { ...api, status: 'review', stage: 'integrate' }; assert.equal(FLOW.holding([parked], 'b'), null); assert.equal(FLOW.holding([{ ...api, status: 'review', stage: 'reviewer' }], 'b').id, '1');
  const n = computeCrew({ agents: team.map((a) => ({ ...a, live: true })), tasks: [parked] }).nodes.b; assert.equal(n.text, 'Slice finished, waits for the others'); assert.equal(n.task, null);
});
test('G6: a conflict goes back to the slice that changed files it does not own, else to the later one', () => {
  const a = { ...api, id: 'a' }; const b = { ...web, id: 'b' };
  assert.equal(SL.conflictOwner(b, ['src/db.js'], [{ task: a, files: ['src/db.js'] }]).back.id, 'b', 'b touched a file of a');
  const r = SL.conflictOwner(b, ['public/x.js'], [{ task: a, files: ['public/x.js'] }]); assert.equal(r.back.id, 'a'); assert.deepEqual(r.against.map((x) => x.id), ['b']);
  assert.equal(SL.conflictOwner(b, ['README.md'], [{ task: a, files: ['README.md'] }]).back.id, 'b'); assert.equal(SL.conflictOwner(b, ['x'], []).back.id, 'b');
});
test('G3, H12: idle means there is work it could take; the Critic and QA are left alone, and so is anyone paused, busy or finished', () => {
  assert.deepEqual(SL.idleTeam(team, [api]).map((a) => a.id), ['l']); assert.deepEqual(SL.idleTeam(team, [{ ...api, status: 'review', stage: 'integrate' }]), [], 'all built: nobody waits');
  assert.deepEqual(SL.idleTeam(team, [{ ...api, status: 'review', stage: 'integrate' }, web]), [], 'the builder did its part, the rest is being built');
  assert.deepEqual(SL.idleTeam(team, [{ ...api, status: 'review', stage: 'integrate' }, web, { id: '9', projectId: 'p', title: 'Docs', status: 'todo', parentId: 't' }]).map((a) => a.id), ['b'], 'a task is waiting');
  assert.deepEqual(SL.idleTeam(team.map((a) => ({ ...a, paused: a.id === 'l' })), [api], { busy: (a) => a.id === 'b' }), []);
  assert.deepEqual(SL.freeTeam(team, [{ ...api, status: 'review', stage: 'integrate' }, web]).map((a) => a.id), ['b', 'q'], 'free to take more, before anybody new joins');
});
test('G4: the cost of one more teammate leaves the Captain out', () => {
  const role = [{ name: 'Builder 2', roleKey: 'developer' }]; assert.ok(PLAN.estimate(role, 'small', [], { captain: false }).cost[1] < PLAN.estimate(role, 'small', []).cost[1]);
});
