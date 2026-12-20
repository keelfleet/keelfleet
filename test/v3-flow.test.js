// End-to-end tests for the fixes from the v3 runs, with fake CLIs: approvers asked in a separate short run, long
// commands whole, the reviewer's model, the Captain's compaction at each step, "waiting on Critic", programs left
// running, and the Demo's own server. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, until, TMP, GIT_ENV } = require('./harness'); const { lacks } = require('./can');

const FAKE = `node ${path.join(__dirname, 'fake-structured.js')}`; const ASK = `node ${path.join(__dirname, 'fake-ask.js')} {flags}`;
const DIR = fs.mkdtempSync(path.join(TMP, 'keelfleet-v3f-')); const ASKED = path.join(DIR, 'ask.jsonl'); const ARGV = path.join(DIR, 'argv.jsonl');
const CLAUDE = { bin: 'node', chatStart: `${FAKE} -p {flags}`, ask: ASK, cliHelp: '--effort --strict-mcp-config --tools --settings --model --system-prompt' };
const ENV = { FAKE_ASK_LOG: ASKED, FAKE_STRUCT_LOG: ARGV, KEELFLEET_ASK_MS: '4000', KEELFLEET_WAKE_MS: '200', KEELFLEET_CHECK_QUIET_MS: '1500', KEELFLEET_COMPACT_STEP_TURNS: '1', KEELFLEET_DEMO_START_MS: '15000' };
let K, PID, REPO; const T = {};
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const events = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events;
const send = (a, text) => ok(K.api('POST', `/api/agents/${a.id}/send`, { text, track: false }));
const said = (a, re) => until(async () => (await events(a)).find((e) => e.type === 'message' && e.role === 'agent' && re.test(e.text)), 15000, `${a.name}: ${re}`);
const prompt = (a) => until(async () => (await K.state()).prompts.find((p) => p.agentId === a.id && p.status === 'open' && !p.asking), 12000, `${a.name}'s request`);
const project = async () => (await K.state()).projects.find((p) => p.id === PID);
const task = async (id) => (await K.state()).tasks.find((t) => t.id === id);
const logged = async (re) => (await K.state()).events.find((e) => re.test(e.text));
const quiet = (a) => until(async () => { const x = (await K.state()).agents.find((y) => y.id === a.id); return x.live && !x.working; }, 15000, `${a.name} idle`);
const commit = (cwd, file, text) => { fs.writeFileSync(path.join(cwd, file), text); for (const a of [['add', '-A'], ['commit', '-qm', `add ${file}`]]) execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV } }); };
const answers = (port) => new Promise((r) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); r(true); }); s.on('error', () => r(false)); });
const closed = (port) => until(async () => !(await answers(port)), 12000, `port ${port} closed`);
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const serve = async (a) => { const port = await freePort(); await send(a, `!run PORT=${port} nohup node server.js > /dev/null 2>&1 &`); await until(() => answers(port), 8000, 'the server is up'); return port; };
const running = async (port) => until(async () => ((await project()).running || []).find((x) => x.port === port), 12000, 'it is listed as running');

test.before(async () => {
  REPO = makeRepo(); fs.writeFileSync(path.join(REPO, 'server.js'), "require('http').createServer((q, s) => s.end('hi')).listen(process.env.PORT);\n"); execFileSync('git', ['add', '-A'], { cwd: REPO }); execFileSync('git', ['commit', '-qm', 'srv'], { cwd: REPO, env: { ...process.env, ...GIT_ENV } });
  K = await startServer({ engines: { claude: CLAUDE }, env: ENV });
  PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'v3' }))).id;
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Critic', 'reviewer', 'lead'], ['Builder', 'developer', 'member']]) T[name] = await ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level }));
  for (const a of Object.values(T)) await quiet(a);
  for (const n of Object.keys(T)) T[n] = await K.agent(n);
});
test.after(async () => { if (K) await K.stop(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('F1: the tests and an own script run without asking, and the line in the chat says what it was', async () => {
  fs.writeFileSync(path.join(T.Builder.cwd, 'package.json'), '{"scripts":{"test":"node -e 1"}}'); const before = lines(ASKED).length;
  await send(T.Builder, '!perm npm test'); await said(T.Builder, /^done: npm test/);
  const e = (await events(T.Builder)).find((x) => x.type === 'permission_request' && x.auto); assert.match(e.by, /runs the project's tests/);
  assert.equal(lines(ASKED).length, before, 'nobody was asked'); fs.rmSync(path.join(T.Builder.cwd, 'package.json'));
});

test('F2: an approver is asked in a short run of its own: the request and a summary, never its conversation', async () => {
  const talk = (await events(T.Critic)).length + (await events(T.Captain)).length;
  await send(T.Builder, '!perm touch -m ok.txt'); await said(T.Builder, /^done: touch -m ok/);
  const q = lines(ASKED).at(-1); assert.match(q.text, /touch -m ok\.txt/); assert.ok(q.text.length < 2500, `${q.text.length} characters`); assert.equal(q.model, 'sonnet', "not the Captain's opus");
  assert.equal((await events(T.Critic)).length + (await events(T.Captain)).length, talk, 'no message in either conversation');
  const u = (await ok(K.api('GET', `/api/projects/${PID}/usage`))); assert.match(JSON.stringify(u), /sonnet/);
});
test('F2: a no comes back with its reason, and "escalate" goes to the human', async () => {
  await send(T.Builder, '!perm touch -m please-deny.txt'); await said(T.Builder, /^not allowed: touch -m please-deny/);
  assert.ok((await events(T.Builder)).some((e) => e.type === 'tool_result' && /use the fixture instead/.test(JSON.stringify(e))), 'the reason reaches the agent');
  await send(T.Builder, '!perm touch -m please-escalate.txt');
  const p = await until(async () => (await K.state()).prompts.find((x) => x.agentId === T.Builder.id && x.status === 'open' && x.routedTo === 'human'), 12000, 'escalated'); assert.match(p.reasons.join(), /not sure/);
  await ok(K.api('POST', `/api/prompts/${p.id}/answer`, { option: 'deny' }));
});
test('F2: an unclear answer or none at all never allows; the approver is asked in its chat', async () => {
  for (const word of ['no-answer', 'hang']) {
    await send(T.Builder, `!perm touch -m ${word}.txt`);
    const p = await until(async () => (await K.state()).prompts.find((x) => x.agentId === T.Builder.id && x.status === 'open' && x.askFailed), 12000, word);
    const by = Object.values(T).find((a) => a.id === p.approverId); await said(by, new RegExp(`Permission request ${p.id}`)); assert.ok(!fs.existsSync(path.join(T.Builder.cwd, `${word}.txt`)));
    await ok(K.crew(by, { cmd: 'deny', requestId: p.id })); await said(T.Builder, new RegExp(`^not allowed: touch -m ${word}`));
  }
});

test('F7: a long command reaches whoever decides whole, and an approver in chat must read all of it first', async () => {
  const long = `touch -m long.txt ${Array.from({ length: 2500 }, (_, i) => `f${i}.txt`).join(' ')} last-name.txt`; assert.ok(long.length > 12000);
  await send(T.Builder, `!perm ${long}`); await said(T.Builder, /^done: touch -m long/); assert.ok(lines(ASKED).at(-1).text.includes(long), 'all of it was in the question');
  const hard = `${long} no-answer.txt`; await send(T.Builder, `!perm ${hard}`);
  const p = await until(async () => (await K.state()).prompts.find((x) => x.agentId === T.Builder.id && x.status === 'open' && x.askFailed), 12000, 'asked in chat');
  assert.equal(p.long.chars, hard.length); assert.ok(p.command.length <= 4000, 'the snapshot stays small');
  assert.equal((await ok(K.api('GET', `/api/prompts/${p.id}/command`))).command, hard);
  const by = Object.values(T).find((a) => a.id === p.approverId); const early = await K.crew(by, { cmd: 'allow', requestId: p.id, option: '1' }); assert.equal(early.status, 409); assert.match(early.body.error, /Read the whole command first/);
  assert.equal((await K.crew(T.Builder, { cmd: 'request', requestId: p.id })).status, 403, 'only its approver');
  let text = ''; for (let n = 1; n <= Math.ceil(hard.length / 12000); n++) text += (await ok(K.crew(by, { cmd: 'request', requestId: p.id, option: String(n) }))).message; assert.match(text, /last-name\.txt no-answer\.txt/);
  await ok(K.crew(by, { cmd: 'allow', requestId: p.id, option: '1' })); await until(() => fs.existsSync(path.join(T.Builder.cwd, 'last-name.txt')), 8000, 'it ran');
  for (const f of fs.readdirSync(T.Builder.cwd)) if (f.endsWith('.txt')) fs.rmSync(path.join(T.Builder.cwd, f));
});

test('F5: a task begun and closed in one turn is booked to that task, not to "no task"', async () => {
  const a = await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Solo', roleKey: 'developer', start: false })); const t = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One turn', agentId: a.id })); await quiet(a);
  await send(a, '!run crew done "in one go"'); await said(a, /^done: crew done/); await quiet(a);
  const rows = JSON.parse(fs.readFileSync(path.join(K.DATA, 'state.json'), 'utf8')).projects.find((p) => p.id === PID).usage.rows.filter((r) => r.a === a.id);
  assert.ok(rows.length && rows.every((r) => r.t === t.id), JSON.stringify(rows)); await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done', confirm: true })); await ok(K.api('POST', `/api/agents/${a.id}/stop`));
});

test('F3, F4, F6: high-risk work gets the Critic on opus; the card waits on the Critic, then the Captain; then the Captain is compacted', async () => {
  const t = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Add a library', agentId: T.Builder.id })); await quiet(T.Critic);
  commit(T.Builder.cwd, 'package.json', '{"dependencies":{"left-pad":"1.3.0"}}\n'); await ok(K.crew(T.Builder, { cmd: 'done', text: 'added' }));
  await until(async () => (await task(t.id)).checks, 10000, 'checks'); assert.deepEqual((await task(t.id)).checks, [T.Critic.id]);
  assert.match((await K.agent('Builder')).statusLine.text, /waiting on Critic's review/); const lib = require('../lib/crew'); const st = await K.state();
  const c = lib.computeCrew({ agents: st.agents.filter((a) => a.projectId === PID), tasks: st.tasks, prompts: st.prompts, now: Date.now() }); assert.ok(c.links.some((l) => l.from === T.Builder.id && l.to === T.Critic.id)); assert.ok(!c.links.some((l) => l.from === T.Builder.id && l.to === T.Captain.id));
  const starts = () => lines(ARGV).filter((x) => x.cwd.endsWith('/critic')).map((x) => x.argv.join(' '));
  assert.match(starts()[0], /--model sonnet/); await until(() => starts().some((x) => /--model opus/.test(x)), 12000, 'the Critic on opus');
  await ok(K.crew(T.Critic, { cmd: 'comment', taskId: t.id, text: 'PASS: fine' })); await until(async () => !(await task(t.id)).checks, 10000, 'verdict in');
  assert.match((await K.agent('Builder')).statusLine.text, /Captain approval/);
  await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done', confirm: true }));
  await until(() => logged(/Captain's conversation is shortened for the next step/), 10000, 'compacted'); await said(T.Captain, /^echo: \/compact Keep/);
});

test('F8: a server an agent leaves running is listed with its port, can be stopped, and ends with the task', { skip: lacks('ps', 'lsof') }, async () => {
  const one = await serve(T.Builder); const x = await running(one); assert.equal(x.agent, 'Builder'); assert.match(x.command, /server\.js/);
  assert.equal((await K.api('POST', `/api/projects/${PID}/running/${process.pid}/stop`)).status, 404, 'only what an agent started');
  await ok(K.api('POST', `/api/projects/${PID}/running/${x.pid}/stop`)); await closed(one);
  const t = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Serve it', agentId: T.Builder.id })); await until(async () => (await events(T.Builder)).some((e) => e.role !== 'agent' && String(e.text).includes(t.id)), 15000, 'the task reached it'); await quiet(T.Builder);
  const two = await serve(T.Builder); await running(two); await ok(K.crew(T.Builder, { cmd: 'done', text: 'done' })); await closed(two); assert.ok(await until(() => logged(/Stopped what Builder left running/), 5000, 'logged'));
  await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done', confirm: true }));
  const three = await serve(T.Builder); await running(three); await ok(K.api('POST', `/api/agents/${T.Builder.id}/stop`)); await closed(three);
  await ok(K.api('POST', `/api/agents/${T.Builder.id}/start`)); await quiet(T.Builder);
});
test('F8: the Captain is told to use the Demo instead of starting the app', async () => {
  await send(T.Captain, '!perm PORT=3000 node server.js'); await said(T.Captain, /^not allowed: PORT=3000/);
  assert.ok((await events(T.Captain)).some((e) => e.type === 'tool_result' && /crew demo/.test(JSON.stringify(e))));
});

const demo = async (kk, pid) => { await ok(kk.api('POST', `/api/projects/${pid}/demo`, { command: 'node server.js' })); const d = await until(async () => { const p = (await kk.state()).projects.find((y) => y.id === pid); return p.demo && p.demo.status === 'running' ? p.demo : null; }, 20000, 'demo'); return Number(new URL(d.url).port); };
test("F9: deleting the project stops the Demo's server", async () => {
  const r = makeRepo(); fs.copyFileSync(path.join(REPO, 'server.js'), path.join(r, 'server.js')); execFileSync('git', ['add', '-A'], { cwd: r }); execFileSync('git', ['commit', '-qm', 'x'], { cwd: r, env: { ...process.env, ...GIT_ENV } });
  const id = (await ok(K.api('POST', '/api/projects', { path: r, name: 'gone' }))).id; const port = await demo(K, id); assert.ok(await answers(port));
  const del = await K.api('DELETE', `/api/projects/${id}`, { confirm: 'gone' }); assert.equal(del.status, 200, JSON.stringify(del.body)); await closed(port);
});
test("F8, F9: closing Keelfleet stops the Demo and what agents started; after a crash the next start does", { skip: lacks('ps', 'lsof') }, async () => {
  const port = await demo(K, PID); const own = await serve(T.Builder); await running(own); await K.stop(); await closed(port); await closed(own);
  K = await startServer({ data: K.DATA, engines: { claude: CLAUDE }, env: ENV }); await ok(K.api('POST', `/api/agents/${T.Builder.id}/start`)); await quiet(T.Builder);
  const again = await demo(K, PID); const left = await serve(T.Builder); await running(left);
  const dead = new Promise((r) => K.proc.once('exit', r)); K.proc.kill('SIGKILL'); await dead; assert.ok(await answers(again), 'a crash leaves it running');
  K = await startServer({ data: K.DATA, engines: { claude: CLAUDE }, env: ENV }); await closed(again); await closed(left); assert.ok(await logged(/Stopped a demo left running/));
});
