// End-to-end for the Crew view's data: the links come from a real server's state (test/harness.js).
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { startServer, makeRepo, until } = require('./harness');
const CREW = require('../lib/crew');

let K, PID;
const team = {};
test.before(async () => {
  K = await startServer();
  const p = await K.api('POST', '/api/projects', { path: makeRepo(), name: 'crew' });
  PID = p.body.id;
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Builder', 'developer', 'member'], ['Designer', 'general', 'member'], ['Reviewer', 'reviewer', 'lead']]) {
    team[name] = (await K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level, engine: 'fake' })).body;
  }
  await until(async () => (await K.state()).prompts.filter((x) => x.status === 'open').length >= 4, 20000, 'startup prompts');
});
test.after(() => K && K.stop());
const crew = async () => {
  const s = await K.state();
  return CREW.computeCrew({ agents: s.agents.filter((a) => a.projectId === PID), prompts: s.prompts, tasks: s.tasks.filter((t) => t.projectId === PID),
    questions: s.questions.filter((q) => q.projectId === PID), merges: s.merges, now: s.serverNow });
};
const linksOf = (c, id) => c.links.filter((l) => l.from === id).map((l) => `${l.kind}:${l.to === 'you' ? 'you' : Object.keys(team).find((n) => team[n].id === l.to)}`);

test('startup requests wait on you (the Captain answers only once it is ready)', async () => {
  const c = await crew();
  assert.ok(c.nodes.you.owes >= 1);
  assert.deepEqual(c.rows.map((r) => r.key), ['you', 'command', 'leads', 'crew']);
  assert.deepEqual(c.rows.find((r) => r.key === 'crew').ids, [team.Builder.id, team.Designer.id], 'rank order: developer before generalist');
  // You can answer any request, including those routed to the Captain.
  for (const p of (await K.state()).prompts.filter((x) => x.status === 'open')) await K.api('POST', `/api/prompts/${p.id}/answer`, { option: '1' });
  await until(async () => (await crew()).links.length === 0, 15000, 'every startup request answered');
});

test('a blocked task records who blocked it, draws a red line to the teammate named, and clears on unblock', async () => {
  const t = (await K.api('POST', '/api/tasks', { projectId: PID, title: 'Checkout form', agentId: team.Designer.id })).body;
  assert.equal((await K.api('PATCH', `/api/tasks/${t.id}`, { status: 'blocked', note: 'needs the API from Builder' })).status, 200);
  const saved = (await K.state()).tasks.find((x) => x.id === t.id);
  assert.equal(saved.blockedBy, 'You'); assert.ok(saved.blockedAt);
  let c = await crew();
  assert.deepEqual(linksOf(c, team.Designer.id), ['bad:Builder']);
  assert.match(c.nodes[team.Designer.id].text, /^Blocked by Builder/);
  assert.equal(c.nodes[team.Builder.id].owes, 1);
  assert.equal((await K.api('PATCH', `/api/tasks/${t.id}`, { status: 'doing' })).status, 200);
  const after = (await K.state()).tasks.find((x) => x.id === t.id);
  assert.equal(after.blockedBy, undefined); assert.equal(after.blockedReason, undefined);
  c = await crew();
  assert.deepEqual(linksOf(c, team.Designer.id), [], 'no problem, no line');
});

test('a question from crew ask waits on you; answering it removes the line', async () => {
  const r = await K.crew(team.Builder, { cmd: 'ask', text: 'Which provider?' });
  assert.equal(r.status, 200);
  let c = await crew();
  assert.deepEqual(linksOf(c, team.Builder.id), ['wait:you']);
  assert.match(c.nodes[team.Builder.id].text, /^Waiting on you/);
  const q = (await K.state()).questions.find((x) => x.status === 'open');
  assert.equal((await K.api('POST', `/api/questions/${q.id}/answer`, { text: 'Stripe' })).status, 200);
  c = await crew();
  assert.deepEqual(linksOf(c, team.Builder.id), []);
});

test('the browser gets the crew modules', async () => {
  for (const f of ['rank', 'crew', 'crewui']) {
    const r = await fetch(`${K.U}/${f}.js`);
    assert.equal(r.status, 200, f); assert.match(r.headers.get('content-type'), /javascript/);
  }
});

test('rank order everywhere: crew team lists managers, then leads and reviewers, then members, then juniors, never by name', async () => {
  // Added in an order that is neither rank nor alphabetical: a junior, then a lead, then another member.
  team.Aaron = (await K.api('POST', '/api/agents', { projectId: PID, name: 'Aaron', roleKey: 'junior', level: 'junior', engine: 'fake' })).body;
  team.Zed = (await K.api('POST', '/api/agents', { projectId: PID, name: 'Zed', roleKey: 'lead', level: 'lead', engine: 'fake' })).body;
  team.Ann = (await K.api('POST', '/api/agents', { projectId: PID, name: 'Ann', roleKey: 'developer', level: 'member', engine: 'fake' })).body;
  const r = await K.crew(team.Builder, { cmd: 'team' });
  assert.equal(r.status, 200);
  const names = String(r.body.message).split('\n').map((l) => (l.match(/^- ([^:(]+?)(?: \(you\))?:/) || [])[1]).filter(Boolean);
  // Lead before reviewer (role order), developers by when they were added, the generalist after them, the junior last.
  assert.deepEqual(names, ['Captain', 'Zed', 'Reviewer', 'Builder', 'Ann', 'Designer', 'Aaron']);
  const s = await K.state();
  const RANK = require('../lib/rank');
  assert.deepEqual(RANK.sort(s.agents.filter((a) => a.projectId === PID)).map((a) => a.name), names, 'the dashboard sorts the same way');
  const c = await crew();
  assert.deepEqual(c.order.map((id) => (s.agents.find((a) => a.id === id) || {}).name), names, 'and so does the Crew view');
  for (const p of (await K.state()).prompts.filter((x) => x.status === 'open')) await K.api('POST', `/api/prompts/${p.id}/answer`, { option: '1' });
});
