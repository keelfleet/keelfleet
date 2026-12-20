// End-to-end tests for Part E with fake CLIs: what agents are started with, fresh conversations per task, effort raised
// by the Captain, team proposals, quiet news, the Captain's compaction, and RTK. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, until, TMP } = require('./harness');

const FAKE = `node ${path.join(__dirname, 'fake-structured.js')}`;
const DIR = fs.mkdtempSync(path.join(TMP, 'keelfleet-tok-')); const ARGV = path.join(DIR, 'argv.jsonl'); const RTKLOG = path.join(DIR, 'rtk.jsonl'); const BIN = path.join(DIR, 'bin');
const CLAUDE = { bin: 'node', chatStart: `${FAKE} -p {flags}`, cliHelp: '--effort --strict-mcp-config --tools --settings --model' };
let K, PID, REPO, cap, builder, lead;
const starts = (name) => fs.readFileSync(ARGV, 'utf8').trim().split('\n').map(JSON.parse).filter((x) => x.cwd.endsWith(`/${name}`)).map((x) => x.argv.join(' '));
const chat = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events;
const said = async (a) => (await chat(a)).filter((e) => e.type === 'message' && e.role !== 'agent').map((e) => e.text).join('\n=====\n');
const task = async (id) => (await K.state()).tasks.find((t) => t.id === id);
const quiet = (a) => until(async () => { const x = (await K.state()).agents.find((y) => y.id === a.id); return x.live && !x.working; }, 15000, `${a.name} idle`);
const add = async (b) => { const r = await K.api('POST', '/api/agents', { projectId: PID, ...b }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const give = async (a, title, more = {}) => (await K.api('POST', '/api/tasks', { projectId: PID, title, agentId: a.id, ...more })).body;

test.before(async () => {
  fs.mkdirSync(BIN); REPO = makeRepo();
  K = await startServer({ engines: { claude: CLAUDE }, env: { FAKE_STRUCT_LOG: ARGV, FAKE_RTK_LOG: RTKLOG, KEELFLEET_WAKE_MS: '200', KEELFLEET_CHECK_QUIET_MS: '1500', KEELFLEET_COMPACT_TURNS: '1', PATH: `${BIN}${path.delimiter}${process.env.PATH}` } });
  PID = (await K.api('POST', '/api/projects', { path: REPO, name: 'lean' })).body.id;
  cap = await add({ name: 'Captain', roleKey: 'manager' }); lead = await add({ name: 'Architect', roleKey: 'lead' }); builder = await add({ name: 'Builder', roleKey: 'developer' });
  for (const a of [cap, lead, builder]) await quiet(a);
});
test.after(() => K && K.stop());

test('E3, E4, E7, E8: each role starts on its model and effort, with its tools and the output hook', async () => {
  const [c] = starts('captain'); const [b] = starts('builder');
  assert.match(c, /--effort high .*--model opus/); assert.match(b, /--effort low .*--model sonnet/);
  assert.match(b, /--strict-mcp-config --tools Bash,Read,Edit,Write,Grep,Glob,Skill --settings \{"hooks":\{.*"PostToolUse"/); assert.match(b, /trim-output/);
  const s = (await K.state()).agents.find((a) => a.id === builder.id);
  assert.deepEqual([s.runs.model, s.runs.effort, s.runs.modelFrom], ['sonnet', 'low', 'role']);
  assert.match(await said(builder), /# Builder: Developer \(Member level\)/, 'the brief comes along, so it needs no extra step to read it');
});

test('E6: a task given while its agent is still starting reaches it, with no timer to notice otherwise', async () => {
  const a = await add({ name: 'Early', roleKey: 'developer' }); const t = await give(a, 'Right away'); // queued or starting now
  await until(async () => (await said(a)).includes(`(id ${t.id})`), 15000, 'the task reached it');
  await K.api('POST', `/api/agents/${a.id}/stop`);
});

test('E3, E4, E8: Edit agent changes the model, effort and tools, and restarts it on the same conversation', async () => {
  const r = await K.api('POST', `/api/agents/${builder.id}/edit`, { model: 'opus', effort: 'medium', tools: 'all' });
  assert.equal(r.status, 200); assert.deepEqual(r.body.changed, ['model', 'effort', 'tools']); assert.equal(r.body.restarted, true);
  await until(() => starts('builder').length === 2, 15000, 'restart'); const b = starts('builder')[1];
  assert.match(b, /--resume \S+ .*--effort medium .*--model opus/); assert.ok(!/--tools/.test(b));
  for (const bad of [{ effort: 'huge' }, { model: 'a; rm -rf /' }]) assert.equal((await K.api('POST', `/api/agents/${builder.id}/edit`, bad)).status, 400);
  await K.api('POST', `/api/agents/${builder.id}/edit`, { model: '', effort: '', tools: 'role' });
  await until(() => starts('builder').length === 3, 15000, 'restart by role'); assert.match(starts('builder')[2], /--effort low .*--model sonnet/); await quiet(builder);
});

test('E5: the next task starts in a new conversation with a short handoff; the same task keeps its own', async () => {
  const one = await give(builder, 'First piece'); await quiet(builder); const n = starts('builder').length;
  const branch = (await K.state()).agents.find((a) => a.id === builder.id).branch;
  await K.crew(builder, { cmd: 'note', text: 'remember the port is 4100' });
  assert.equal((await K.crew(builder, { cmd: 'done', text: 'built it; npm test passes' })).status, 200);
  await until(async () => (await task(one.id)).stage === 'reviewer', 10000, 'review');
  assert.equal((await K.crew(lead, { cmd: 'reject', taskId: one.id, text: 'add a test' })).status, 200);
  await quiet(builder); assert.equal(starts('builder').length, n, 'sent back: the conversation goes on');
  await K.crew(builder, { cmd: 'done', text: 'built it, with a test' });
  await until(async () => (await task(one.id)).stage === 'reviewer', 10000, 'review again'); await K.crew(lead, { cmd: 'approve', taskId: one.id });
  await until(async () => (await task(one.id)).status === 'done', 10000, 'done');
  const two = await give(builder, 'Second piece'); await until(() => starts('builder').length === n + 1, 15000, 'a new session');
  assert.ok(!/--resume|--continue/.test(starts('builder').at(-1)), 'not resumed'); await quiet(builder);
  const text = (await said(builder)).split('=====').at(-1);
  for (const x of [two.id, 'new, empty conversation', 'First piece', 'the port is 4100']) assert.ok(text.includes(x), x);
  assert.equal((await K.state()).agents.find((a) => a.id === builder.id).branch, branch, 'same branch');
});

test('E4: the Captain raises the effort of one task; its agent restarts on the same conversation', async () => {
  const t = (await K.state()).tasks.find((x) => x.title === 'Second piece'); const n = starts('builder').length;
  assert.equal((await K.crew(builder, { cmd: 'effort', taskId: t.id, text: 'max' })).status, 403);
  assert.equal((await K.crew(cap, { cmd: 'effort', taskId: t.id, text: 'lots' })).status, 400);
  assert.match((await K.crew(cap, { cmd: 'effort', taskId: t.id, text: 'high' })).body.message, /restarts on the same conversation/);
  await until(() => starts('builder').length === n + 1, 15000, 'restart'); assert.match(starts('builder').at(-1), /--resume .*--effort high/); await quiet(builder);
});

test('E6: the Captain hears once that a teammate stopped with its task open; approvals wake nobody', async () => {
  await K.api('POST', `/api/agents/${builder.id}/send`, { text: 'how far are you?' });
  await until(async () => /Builder ended its turn without finishing task \S+ "Second piece"/.test(await said(cap)), 10000, 'the Captain told');
  await quiet(builder); await K.api('POST', `/api/agents/${builder.id}/send`, { text: 'and now?' }); await quiet(builder); await new Promise((r) => setTimeout(r, 800));
  assert.equal((await said(cap)).match(/ended its turn without finishing task \S+ "Second piece"/g).length, 1, 'once per task');
  assert.ok(!(await said(builder)).split('=====').some((x) => /^\s*Your task "First piece" was approved/.test(x)), 'no turn just to say it was approved');
});

test('E9: the Captain proposes a team with an estimate; nobody joins until the human accepts, with changes', async () => {
  assert.equal((await K.crew(builder, { cmd: 'propose', text: 'Builder', plan: 'x' })).status, 403);
  assert.equal((await K.crew(cap, { cmd: 'propose', text: 'Builder' })).status, 400, 'a plan is needed');
  const r = await K.crew(cap, { cmd: 'propose', text: 'Builder, Critic, Tester', plan: '1. API\n2. Tests', size: 'medium' });
  assert.match(r.body.message, /Builder \(already here\), Critic, Tester, roughly \$/);
  const plan = async () => (await K.state()).projects[0].teamPlans.at(-1); const p = await plan();
  assert.equal(p.status, 'open'); const before = (await K.state()).agents.length; assert.ok(!(await K.state()).agents.some((a) => a.name === 'Critic'));
  const url = `/api/projects/${PID}/plans/${p.id}`;
  assert.equal((await K.api('POST', url, { accept: true, roles: '99 x Developer' })).status, 400);
  assert.equal((await K.api('POST', url, { accept: true, roles: 'Builder, Critic' })).status, 200);
  const s = await K.state(); const critic = s.agents.find((a) => a.name === 'Critic');
  assert.deepEqual([s.agents.length, critic.roleKey, critic.live, critic.engine], [before + 1, 'reviewer', false, 'claude'], 'it starts with its first task');
  await until(async () => /accepted your plan, with a different team. Team: Builder, Critic/.test(await said(cap)), 10000, 'the Captain told');
  assert.equal((await K.api('POST', url, { accept: true })).status, 409, 'answered once');
  await K.crew(cap, { cmd: 'propose', text: '', plan: '1. Small fix' }); const q = await plan();
  assert.deepEqual([q.size, q.roles.map((x) => x.name).join()], ['small', 'Builder'], 'small by default: one Builder');
  assert.equal((await K.api('POST', `/api/projects/${PID}/plans/${q.id}`, { accept: false, note: 'too vague' })).status, 200);
  await until(async () => /did not accept your plan: too vague/.test(await said(cap)), 10000, 'sent back');
});

test('E5: when a goal is finished the Captain\'s conversation is shortened, not ended', async () => {
  await K.api('POST', `/api/agents/${builder.id}/stop`); const n = starts('captain').length;
  for (const t of (await K.state()).tasks.filter((x) => !['done', 'cancelled'].includes(x.status))) await K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done' });
  const top = await give(cap, 'Whole goal'); await quiet(cap);
  assert.equal((await K.crew(cap, { cmd: 'done', taskId: top.id, text: 'all built', tests: 'pass', run: 'npm start' })).status, 200);
  await until(async () => (await task(top.id)).status === 'review', 10000, 'review'); await K.api('PATCH', `/api/tasks/${top.id}`, { status: 'done' });
  await until(async () => (await chat(cap)).some((e) => e.type === 'message' && e.role === 'agent' && /^echo: \/compact Keep/.test(e.text)), 10000, 'compacted');
  assert.equal(starts('captain').length, n, 'the same conversation');
});

test('E13: RTK is never installed for you; once it is there, turning it on only changes Keelfleet\'s agents', async () => {
  let r = await K.api('GET', '/api/rtk'); assert.equal(r.body.on, false);
  if (!r.body.installed) { assert.match(r.body.install, /install .*rtk/); r = await K.api('POST', '/api/rtk', { on: true }); assert.equal(r.status, 409); assert.match(r.body.error, /Install it yourself/); }
  fs.writeFileSync(path.join(BIN, 'rtk'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(__dirname, 'fake-rtk.js')}' "$@"\n`, { mode: 0o755 });
  r = await K.api('POST', '/api/rtk', { on: true }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.ok(r.body.engines.includes('claude'));
  for (const c of fs.readFileSync(RTKLOG, 'utf8').trim().split('\n').map(JSON.parse)) if (c.argv[0] === 'init') assert.ok(c.home.startsWith(path.join(K.DATA, 'rtk')), 'never your own HOME');
  await K.api('POST', `/api/agents/${cap.id}/stop`); await until(async () => !(await K.state()).agents.find((a) => a.id === cap.id).live, 10000, 'stopped');
  const n = starts('captain').length; await K.api('POST', `/api/agents/${cap.id}/start`); await until(() => starts('captain').length > n, 15000, 'started again');
  assert.match(starts('captain').at(-1), /"PreToolUse":\[.*rtk hook claude/); assert.match(starts('captain').at(-1), /Bash\(rtk git diff:\*\)/);
  const u = (await K.api('GET', `/api/projects/${PID}/usage`)).body; assert.deepEqual(u.rtk.saved, { commands: 0, saved: 0 }, 'counted from when it was turned on');
  await K.api('POST', '/api/rtk', { on: false }); assert.equal((await K.state()).rtk.on, false);
});

test('E10: high-risk work waits for the Critic and QA; the Captain is asked once, when they are done', async () => {
  const maker = await add({ name: 'Maker', roleKey: 'developer' }); const critic = await add({ name: 'Checker', roleKey: 'reviewer' }); const qa = await add({ name: 'Prober', roleKey: 'qa' });
  for (const a of [critic, qa, cap, maker]) await quiet(a);
  const t = await give(maker, 'Add a dependency'); await until(async () => (await said(maker)).includes(t.id), 15000, 'task given'); await quiet(maker);
  const dir = (await K.state()).agents.find((a) => a.id === maker.id).cwd;
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"x","dependencies":{"y":"1"}}');
  require('child_process').execFileSync('git', ['add', '-A'], { cwd: dir }); require('child_process').execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'dep'], { cwd: dir });
  const fin = await K.crew(maker, { cmd: 'done', text: 'added y' }); assert.equal(fin.status, 200, JSON.stringify(fin.body));
  const held = await until(async () => { const x = await task(t.id); return x.stage === 'manager' ? x : null; }, 15000, 'manager stage');
  assert.equal(held.risk.level, 'high'); assert.deepEqual(held.checkers.map((c) => c.name).sort(), ['Checker', 'Prober']);
  const asked = async () => (await said(cap)).split('Review request').filter((x) => x.includes(`finished task ${t.id}`)).length;
  const early = await K.crew(cap, { cmd: 'approve', taskId: t.id }); assert.equal(early.status, 409); assert.match(JSON.stringify(early.body), /still checking/);
  assert.equal(await asked(), 0, 'not asked before the checks are in');
  await K.crew(critic, { cmd: 'comment', taskId: t.id, text: 'PASS: read the diff' });
  assert.equal((await K.crew(cap, { cmd: 'approve', taskId: t.id })).status, 409, 'QA has not answered');
  const human = await K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done' }); assert.equal(human.status, 409); assert.ok(human.body.needsConfirm, 'the human is asked first, and may go ahead');
  // QA says nothing: it is reminded once, then the review goes on without it, and says so.
  await until(async () => (await asked()) === 1, 20000, 'the Captain is asked');
  assert.equal((await said(qa)).split(`Task ${t.id} "Add a dependency" waits for your check`).length, 2, 'reminded once');
  assert.ok((await task(t.id)).comments.some((c) => /No verdict from Prober/.test(c.text)));
  assert.equal((await K.crew(cap, { cmd: 'approve', taskId: t.id })).status, 200); assert.equal((await task(t.id)).stage, 'human');
  assert.equal((await K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done' })).status, 200);
  for (const a of [critic, qa, maker]) await K.api('POST', `/api/agents/${a.id}/stop`);
});
