// The Crew view's model (lib/crew.js): links only for real, live problems, derived from state.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../lib/crew');

const NOW = 10_000_000;
const min = (m) => NOW - m * 60000;
const mk = (id, name, roleKey, level, extra = {}) => ({ id, name, roleKey, level, createdAt: 1, live: true, ...extra });
const TEAM = [
  mk('cap', 'Captain', 'manager', 'manager'),
  mk('lead', 'Tech Lead', 'lead', 'lead'),
  mk('rev', 'Reviewer', 'reviewer', 'lead'),
  mk('bld', 'Builder', 'developer', 'member', { working: true }),
  mk('des', 'Designer', 'general', 'member'),
  mk('jr', 'Intern', 'junior', 'junior'),
];
const linkOf = (r, from) => r.links.filter((l) => l.from === from).map((l) => `${l.kind}:${l.to}`);

test('no problems, no lines; rows by rank with You on top', () => {
  const r = C.computeCrew({ agents: TEAM, now: NOW });
  assert.deepEqual(r.links, []);
  assert.deepEqual(r.rows.map((x) => [x.key, x.ids]), [['you', ['you']], ['command', ['cap']], ['leads', ['lead', 'rev']], ['crew', ['bld', 'des', 'jr']]]);
  assert.equal(r.nodes.bld.state, 'working');
  assert.equal(r.nodes.you.text, 'Nothing needs you');
});

test('permission requests point at whoever holds them up: you or the Captain', () => {
  const r = C.computeCrew({ agents: TEAM, now: NOW, prompts: [
    { id: 'p1', agentId: 'bld', status: 'open', routedTo: 'captain', question: 'Run: npm i', at: min(6) },
    { id: 'p2', agentId: 'des', status: 'open', routedTo: 'human', question: 'Fetch x', at: min(2) },
    { id: 'p3', agentId: 'jr', status: 'answered', routedTo: 'human', question: 'old', at: min(9) },
  ] });
  assert.deepEqual(linkOf(r, 'bld'), ['wait:cap']);
  assert.deepEqual(linkOf(r, 'des'), ['wait:you']);
  assert.deepEqual(linkOf(r, 'jr'), [], 'an answered request draws nothing');
  assert.equal(r.nodes.bld.text, 'Waiting on Captain · 6m');
  assert.equal(r.nodes.des.text, 'Waiting on you · 2m');
  assert.equal(r.nodes.cap.owes, 1);
  assert.equal(r.nodes.you.owes, 1);
  assert.equal(r.nodes.you.text, '1 waiting on you');
  assert.equal(r.queue[0].agentId, 'bld');
  assert.equal(r.queue[0].late, true, 'over 5 minutes is late');
});

test('review stages: on you, the Captain, a lead, or the assigned reviewer; checks draw nothing', () => {
  const t = (id, agentId, stage, extra = {}) => ({ id, agentId, title: id, status: 'review', stage, stageAt: min(3), ...extra });
  const r = C.computeCrew({ agents: TEAM, now: NOW, tasks: [t('a', 'bld', 'reviewer', { reviewerId: 'rev' }), t('b', 'des', 'lead'), t('c', 'jr', 'human'), t('d', 'lead', 'manager'), t('e', 'rev', 'checks')] });
  assert.deepEqual(linkOf(r, 'bld'), ['wait:rev']);
  assert.deepEqual(linkOf(r, 'des'), ['wait:lead']);
  assert.deepEqual(linkOf(r, 'jr'), ['wait:you']);
  assert.deepEqual(linkOf(r, 'lead'), ['wait:cap']);
  assert.deepEqual(linkOf(r, 'rev'), []);
  assert.equal(r.nodes.bld.state, 'review');
  assert.equal(r.nodes.bld.text, 'Waiting on Reviewer · 3m');
  assert.equal(r.nodes.rev.state, 'review');
});

test('blocked tasks are red, pointing at the teammate named in the reason, else who blocked it, else you', () => {
  const b = (id, agentId, blockedReason, extra = {}) => ({ id, agentId, title: id, status: 'blocked', blockedReason, ...extra });
  const r = C.computeCrew({ agents: TEAM, now: NOW, tasks: [
    b('t1', 'des', 'needs the API from builder first'),
    b('t2', 'jr', 'blocked by Tech Lead'),
    b('t3', 'bld', 'waiting for credentials'),
    b('t4', 'rev', 'Reviewer is blocked on himself; ask Captain', { blockedBy: 'You' }),
  ] });
  assert.deepEqual(linkOf(r, 'des'), ['bad:bld']);
  assert.deepEqual(linkOf(r, 'jr'), ['bad:lead']);
  assert.deepEqual(linkOf(r, 'bld'), ['bad:you']);
  assert.deepEqual(linkOf(r, 'rev'), ['bad:cap'], 'its own name never counts');
  assert.equal(r.nodes.des.state, 'blocked');
  assert.equal(r.nodes.des.text, 'Blocked by Builder');
  assert.equal(C.blockerOf({ agentId: 'x', blockedReason: 'Builders guild' }, TEAM), 'you', 'whole names only');
});

test('questions, merges, errors and limits point at you; idle teammates fill the Captain\'s queue', () => {
  const agents = TEAM.map((a) => (a.id === 'jr' ? { ...a, status: 'error', lastError: 'not installed' } : a.id === 'lead' ? { ...a, limitHit: 'Usage limit' } : a));
  const r = C.computeCrew({ agents, now: NOW, questions: [{ id: 'q', agentId: 'des', status: 'open', text: 'Which font?', at: min(1) }], merges: [{ id: 'm', agentId: 'bld', status: 'open', title: 'Checkout', at: min(4) }] });
  assert.deepEqual(linkOf(r, 'des'), ['wait:you']);
  assert.deepEqual(linkOf(r, 'bld'), ['wait:you']);
  assert.deepEqual(linkOf(r, 'jr'), ['bad:you']);
  assert.deepEqual(linkOf(r, 'lead'), ['wait:you']);
  assert.equal(r.nodes.you.owes, 4);
  assert.deepEqual(C.computeCrew({ agents: TEAM, now: NOW }).queue, [], 'nothing is open, so nobody waits for work (H12)');
  const plain = C.computeCrew({ agents: TEAM, now: NOW, tasks: [{ id: 'w', title: 'Waiting', status: 'todo' }] });
  assert.deepEqual(plain.queue.map((q) => q.agentId), ['lead', 'des', 'jr'], 'live teammates who could take it (rank order); never the reviewer');
  assert.equal(plain.queue[0].text, 'Tech Lead has no task');
});

test('a link never points at someone who is gone, or at itself', () => {
  const r = C.computeCrew({ agents: TEAM, now: NOW, tasks: [{ id: 'x', agentId: 'bld', status: 'review', stage: 'reviewer', reviewerId: 'gone' }], prompts: [{ id: 'p', agentId: 'cap', status: 'open', routedTo: 'captain', question: 'q' }] });
  assert.deepEqual(r.links.filter((l) => l.from === 'bld'), []);
  assert.deepEqual(linkOf(r, 'cap'), ['wait:you'], 'the Captain\'s own request waits on you');
});

test('ago is short', () => {
  assert.equal(C.ago(30000), 'now');
  assert.equal(C.ago(6 * 60000), '6m');
  assert.equal(C.ago(3 * 3600000), '3h');
  assert.equal(C.ago(50 * 3600000), '2d');
});

test('edges: down a row ends above the target, up a row ends below it, the same row arcs over', () => {
  const UI = require('../lib/crewui');
  const top = { x: 0, y: 0, w: 200, h: 80 }; const below = { x: 300, y: 200, w: 200, h: 80 }; const beside = { x: 400, y: 0, w: 200, h: 80 };
  assert.match(UI.edgePath(top, below).d, /^M100 80 C.* 400 194$/);
  assert.match(UI.edgePath(below, top).d, /^M400 200 C.* 100 86$/);
  const arc = UI.edgePath(top, beside);
  assert.match(arc.d, /^M100 0 C100 -\d+(\.\d)? 500 -\d+(\.\d)? 500 -6$/);
  assert.ok(arc.mid.y < 0, 'the arc rises above the row');
  // Drawn with SVG and text nodes only.
  assert.doesNotMatch(require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'crewui.js'), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML/);
});

test('card status: one line (the task when stuck, with a chip saying on whom), the task named when blocked', () => {
  const U = require('../lib/crewui');
  assert.deepEqual(U.statusOf({ state: 'blocked', text: 'Blocked by Builder · 3m', task: 'Checkout form' }), { line: 'Checkout form', chip: { kind: 'bad', text: 'Blocked by Builder · 3m' } });
  assert.deepEqual(U.statusOf({ state: 'waiting', text: 'Waiting on you · 1m', task: null }), { line: 'Waiting', chip: { kind: 'wait', text: 'Waiting on you · 1m' } });
  assert.deepEqual(U.statusOf({ state: 'review', text: 'In review', task: 'Export' }), { line: 'In review · Export', chip: null });
  assert.deepEqual(U.statusOf({ state: 'idle', text: 'Paused', task: 'Export' }), { line: 'Paused · Export', chip: null });
  assert.deepEqual(U.statusOf({ state: 'working', text: 'Working on Export', task: 'Export' }), { line: 'Working on Export', chip: null });
  const c = C.computeCrew({ agents: [{ id: 'b', name: 'B', level: 'member', live: true }], tasks: [{ id: 't', agentId: 'b', status: 'blocked', title: 'Checkout form', blockedBy: 'You' }], prompts: [], questions: [], merges: [], now: 1 });
  assert.equal(c.nodes.b.task, 'Checkout form', 'a blocked card names its task');
});
