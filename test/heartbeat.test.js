// Unit tests for what happens when a turn ends, and the team pulse (lib/heartbeat.js). Run: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const HB = require('../lib/heartbeat');

const captain = { id: 'c', name: 'Captain', level: 'manager', roleKey: 'manager' };
const builder = { id: 'b', name: 'Builder', level: 'member', roleKey: 'developer' };
const lead = { id: 'l', name: 'Architect', level: 'lead', roleKey: 'lead' };
const team = [captain, builder, lead];
const doing = { id: 't1', title: 'Export', agentId: 'b', status: 'doing', assignedAt: 5 };

test('E6: a teammate that stops with its task unfinished: the Captain hears it, with its last words', () => {
  const [n, ...rest] = HB.afterTurn({ agent: builder, team, tasks: [doing], said: 'Should I use\ntabs?' });
  assert.equal(rest.length, 0);
  assert.equal(n.to, 'captain'); assert.equal(n.taskId, 't1');
  assert.match(n.text, /Builder ended its turn without finishing task t1 "Export"\. Its last words: "Should I use tabs\?"/);
});

test('E6: nothing to tell when a request, a question or someone else\'s work explains the stop, or there is no task', () => {
  const none = (x) => assert.deepEqual(HB.afterTurn({ agent: builder, team, tasks: [doing], ...x }), []);
  none({ prompts: [{ agentId: 'b', status: 'open' }] });
  none({ questions: [{ agentId: 'b', status: 'open' }] });
  none({ tasks: [doing, { id: 't2', agentId: 'l', assignedById: 'b', status: 'doing' }] });
  none({ tasks: [{ ...doing, status: 'review', stage: 'reviewer', reviewerId: 'l', stageAt: 1 }] });
  none({ tasks: [] });
  none({ team: [builder] });
  assert.deepEqual(HB.afterTurn({ agent: captain, team, tasks: [{ ...doing, agentId: 'c', top: true }] }), [], 'the Captain waits for its team');
});

test('E6: a review that was there before the turn began is brought up again; a newer one is not', () => {
  const t = { id: 't3', title: 'Login', agentId: 'b', status: 'review', stage: 'reviewer', reviewerId: 'l', stageAt: 100 };
  const [n] = HB.afterTurn({ agent: lead, team, tasks: [t], startedAt: 200 });
  assert.equal(n.to, 'self'); assert.match(n.text, /still waits for your review: crew approve t3/);
  assert.deepEqual(HB.afterTurn({ agent: lead, team, tasks: [t], startedAt: 50 }), []);
  assert.deepEqual(HB.afterTurn({ agent: captain, team, tasks: [t], startedAt: 200 }), [], 'not the Captain\'s review');
  assert.equal(HB.afterTurn({ agent: captain, team, tasks: [{ ...t, stage: 'manager' }], startedAt: 200 }).length, 1);
});

test('E6: no timer messages an agent', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  for (const m of src.matchAll(/setInterval\(([\s\S]{0,1400}?)\},? ?[\w ]*\d*\)/g)) assert.ok(!/\b(tell|checkpoint|chatSend|wakeCaptain)\(/.test(m[1]), `a timer talks to an agent: ${m[1].slice(0, 120)}`);
  assert.ok(!/CHECKPOINT_MIN|startHeartbeat/.test(src));
});

test('E6, Q15: no timer in the server\'s other files messages an agent', () => {
  const lib = path.join(__dirname, '..', 'lib'); const files = fs.readdirSync(lib).filter((f) => /^server-.*\.js$/.test(f)); assert.ok(files.length > 20, `${files.length} files`); let timers = 0;
  for (const f of files) for (const m of fs.readFileSync(path.join(lib, f), 'utf8').matchAll(/setInterval\(([\s\S]{0,1400}?)\},? ?[\w ]*\d*\)/g)) { timers++; assert.ok(!/\b(tell|checkpoint|chatSend|wakeCaptain)\(/.test(m[1]), `a timer in ${f} talks to an agent: ${m[1].slice(0, 120)}`); }
  for (const f of files) assert.ok(!/CHECKPOINT_MIN|startHeartbeat/.test(fs.readFileSync(path.join(lib, f), 'utf8')), f);
});

test('pulse counts working, blocked (errors included), in review and idle', () => {
  const st = (state) => ({ statusLine: { state } });
  assert.deepEqual(HB.pulse([st('working'), st('working'), st('blocked'), st('error'), st('review'), st('idle'), st('stopped'), st('starting'), {}]), { working: 2, blocked: 2, review: 1, idle: 1 });
});
