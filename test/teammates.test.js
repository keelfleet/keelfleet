// End-to-end tests for editing teammates (rename, custom command), on their own server (test/harness.js).
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, git, until } = require('./harness');

let K, REPO, PID;
test.before(async () => {
  REPO = makeRepo();
  K = await startServer();
  const p = await K.api('POST', '/api/projects', { path: REPO, name: 'features' });
  assert.equal(p.status, 200, JSON.stringify(p.body)); PID = p.body.id;
});
test.after(() => K && K.stop());

const addAgent = async (body) => {
  const r = await K.api('POST', '/api/agents', { projectId: PID, ...body });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};

// ---------- agents: rename, custom command ----------
test('rename: the agent keeps its notes, branch and folder; it is told; crew still knows it; bad names are refused', async () => {
  const a = await addAgent({ name: 'Builder', engine: 'fake', roleKey: 'developer' });
  await addAgent({ name: 'Reviewer', engine: 'fake', roleKey: 'reviewer' });
  await until(async () => (await K.state()).prompts.some((x) => x.agentId === a.id), 15000, 'Builder prompt');
  await K.answerPrompts();
  await until(async () => /Fake agent ready/.test(K.log(a.id)), 15000, 'Builder ready');
  const before = await K.agent('Builder');

  for (const [name, why] of [['', /required/], ['reviewer', /already has a teammate called Reviewer/], ['a\nb', /one line/]]) {
    const r = await K.api('POST', `/api/agents/${a.id}/rename`, { name });
    assert.equal(r.status, 400, `${JSON.stringify(name)} should be refused`); assert.match(r.body.error, why);
  }
  const r = await K.api('POST', `/api/agents/${a.id}/rename`, { name: 'Backend' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = await K.agent('Backend');
  assert.ok(after, 'renamed in the state');
  assert.equal(after.id, a.id);
  assert.equal(after.branch, before.branch, 'same branch');
  assert.equal(after.cwd, before.cwd, 'same working folder');
  assert.equal(after.slug, before.slug, 'same notes file');
  assert.deepEqual(after.formerNames, ['Builder']);
  const notes = fs.readFileSync(path.join(REPO, '.keelfleet', 'agents', `${after.slug}.md`), 'utf8');
  assert.match(notes, /Renamed from Builder to Backend/);
  assert.match(fs.readFileSync(path.join(REPO, '.keelfleet', 'roles', `${after.slug}.md`), 'utf8'), /Backend/, 'role brief rewritten');
  // E6: that is no reason to wake it: it hears it with its next message.
  assert.ok(!/You were renamed/.test(K.log(a.id)));
  await K.api('POST', `/api/agents/${a.id}/send`, { text: 'hello there' });
  await until(() => /You were renamed from Builder to Backend[\s\S]*hello there/.test(K.log(a.id)), 10000, 'rename told with the next message');
  // A terminal started before the rename sends its old name: still this agent. Another agent's name is refused.
  assert.equal((await K.crew(a, { cmd: 'note', text: 'hello', agentName: 'Builder' })).status, 200);
  assert.equal((await K.crew(a, { cmd: 'note', text: 'hello', agentName: 'Backend' })).status, 200);
  assert.equal((await K.crew(a, { cmd: 'note', text: 'hello', agentName: 'Reviewer' })).status, 401);
  assert.ok((await K.state()).events.some((e) => e.text === 'Builder was renamed to Backend'));
});

test('custom command: edited for a custom teammate, which restarts on it; refused for AI engines and bad commands', async () => {
  const c = await addAgent({ name: 'Script', engine: 'custom', command: "sh -c 'echo first-command-ran; sleep 120'" });
  await until(() => /first-command-ran/.test(K.log(c.id)), 15000, 'first command output');
  for (const [command, why] of [['', /required/], ['echo a\necho b', /one line/]]) {
    const r = await K.api('POST', `/api/agents/${c.id}/command`, { command });
    assert.equal(r.status, 400); assert.match(r.body.error, why);
  }
  const r = await K.api('POST', `/api/agents/${c.id}/command`, { command: "sh -c 'echo second-command-ran; sleep 120'" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await K.agent('Script')).command, "sh -c 'echo second-command-ran; sleep 120'");
  await until(() => /second-command-ran/.test(K.log(c.id)), 15000, 'restarted on the new command');
  await until(async () => (await K.agent('Script')).live, 10000, 'running again');

  const ai = await K.agent('Reviewer');
  const no = await K.api('POST', `/api/agents/${ai.id}/command`, { command: 'echo hi' });
  assert.equal(no.status, 409); assert.match(no.body.error, /AI settings/);
  assert.equal((await K.api('POST', '/api/agents', { projectId: PID, name: 'Bad', engine: 'custom', command: 'a\nb' })).status, 400, 'a new custom agent gets the same check');
  await K.api('POST', `/api/agents/${c.id}/stop`);
});
