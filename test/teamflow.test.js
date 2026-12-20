// End-to-end tests for the team flow: permissions, the task queue, reviews, the finish, the merge and the demo.
// Agents are test/fake-structured.js (Claude Code's protocol), so no real CLI runs.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, git, until, sleep, GIT_ENV, TMP } = require('./harness');
const { execFileSync } = require('child_process');

const FAKE_CHAT = path.join(__dirname, 'fake-structured.js'); const FAKE_TERM = path.join(__dirname, 'fake-engine.js');
const start = `node ${FAKE_TERM} {flags}`;
const CLAUDE = { bin: 'node', chatStart: `node ${FAKE_CHAT} {flags}`, start, resume: start, resumeSession: start, ready: 'for shortcuts' };
let K, REPO, PID; const T = {};
const api = (...a) => K.api(...a);
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const events = async (a) => (await api('GET', `/api/agents/${a.id}/chat`)).body.events;
const send = (a, text) => ok(api('POST', `/api/agents/${a.id}/send`, { text, track: false }));
const said = (a, re, what = re) => until(async () => (await events(a)).some((e) => e.type === 'message' && re.test(e.text)), 15000, `${a.name}: ${what}`);
const task = async (id) => (await K.state()).tasks.find((t) => t.id === id);
const prompt = (a) => until(async () => (await K.state()).prompts.find((p) => p.agentId === a.id && p.status === 'open'), 10000, `${a.name}'s request`);
const project = async () => (await K.state()).projects.find((p) => p.id === PID);
const log = async (re) => (await K.state()).events.some((e) => re.test(e.text));
const commit = (cwd, file, text) => { fs.writeFileSync(path.join(cwd, file), text); for (const a of [['add', '-A'], ['commit', '-qm', `add ${file}`]]) execFileSync('git', a, { cwd, env: { ...process.env, ...GIT_ENV } }); };
const add = (title, agentId) => ok(api('POST', '/api/tasks', { projectId: PID, title, agentId }));

test.before(async () => {
  REPO = makeRepo();
  K = await startServer({ engines: { claude: CLAUDE }, env: { KEELFLEET_CHAT_START_MS: '8000', KEELFLEET_PROMPT_RETRY_MS: '1500', KEELFLEET_PROMPT_STUCK_MS: '4000', KEELFLEET_WAKE_MS: '200', KEELFLEET_DEMO_START_MS: '15000' } });
  PID = (await ok(api('POST', '/api/projects', { path: REPO, name: 'flow' }))).id;
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Architect', 'lead', 'lead'], ['Builder', 'developer', 'member'], ['QA', 'qa', 'member']]) T[name] = await ok(api('POST', '/api/agents', { projectId: PID, name, roleKey, level, engine: 'claude' }));
  for (const a of Object.values(T)) await said(a, /^echo: /, 'first reply');
  for (const n of Object.keys(T)) T[n] = await K.agent(n);
  commit(T.Builder.cwd, 'base.js', 'module.exports = 1;\n'); // code on the branch: its tasks need a review
});
test.after(() => K && K.stop());

test('A1: a read-only chain runs without asking, and the log says so; the same with a write asks', async () => {
  await send(T.Builder, '!perm ls -a && git status && git log --oneline -3');
  await said(T.Builder, /^done: ls -a && git status/);
  const e = (await events(T.Builder)).find((x) => x.type === 'permission_request' && /git status/.test(x.command || x.title));
  assert.equal(e.status, 'answered'); assert.equal(e.auto, true);
  assert.equal((await K.state()).prompts.filter((p) => p.status === 'open').length, 0);
});

test('A4, A14: a low-risk request goes to the lead, who answers it; a teammate cannot', async () => {
  await send(T.Builder, '!perm touch -m from-lead.txt');
  const p = await prompt(T.Builder);
  assert.deepEqual([p.routedTo, p.approverId, p.risk, p.command], ['lead', T.Architect.id, 'low', 'touch -m from-lead.txt']);
  await said(T.Architect, new RegExp(`Permission request ${p.id}`));
  assert.equal((await K.crew(T.QA, { cmd: 'allow', requestId: p.id, option: '1' })).status, 403);
  assert.equal((await K.crew(T.Architect, { cmd: 'allow', requestId: p.id, option: '1' })).status, 200);
  await until(() => fs.existsSync(path.join(T.Builder.cwd, 'from-lead.txt')), 8000, 'it ran');
});

test('A2: risky requests go to the human with the reason; neither the Captain nor a lead can allow them', async () => {
  for (const [c, why] of [['npm ci', /install/], ['npx -y cowsay@latest hi', /npx|download/i], ['node -e "1"', /code written into the command/i], ['rm -rf build', /delete/i], ['touch /tmp/keelfleet-never', /outside/i]]) {
    await send(T.Builder, `!perm ${c}`);
    const p = await prompt(T.Builder);
    assert.deepEqual([p.routedTo, p.risk], ['human', 'high'], c); assert.match(p.reasons.join('; '), why, c);
    for (const by of [T.Captain, T.Architect]) assert.equal((await K.crew(by, { cmd: 'allow', requestId: p.id, option: '1' })).status, 403, c);
    await ok(api('POST', `/api/prompts/${p.id}/answer`, { option: 'deny' }));
    assert.ok(!(await K.state()).prompts.some((x) => x.id === p.id && x.status === 'open'), 'A15: gone from the very next state');
    await said(T.Builder, new RegExp(`^not allowed: ${c.slice(0, 6)}`));
  }
  assert.ok(!fs.existsSync('/tmp/keelfleet-never'));
});

test('A14: "Always allow" covers that exact command in this project only, and can be taken back', async () => {
  await send(T.Builder, '!perm rm -f scrap.txt');
  const p = await prompt(T.Builder); assert.equal(p.always, true); assert.equal(p.fullCommand, undefined, 'not in the snapshot');
  await ok(api('POST', `/api/prompts/${p.id}/answer`, { option: 'always' }));
  await said(T.Builder, /^done: rm -f scrap\.txt/);
  const n = (await events(T.Builder)).filter((e) => /^done: rm -f scrap/.test(e.text || '')).length;
  await send(T.Builder, '!perm rm -f scrap.txt');
  await until(async () => (await events(T.Builder)).filter((e) => /^done: rm -f scrap/.test(e.text || '')).length > n, 8000, 'allowed without asking');
  await send(T.Builder, '!perm rm -f scrap.txt other.txt'); const q = await prompt(T.Builder);
  await ok(api('POST', `/api/prompts/${q.id}/answer`, { option: 'deny' }));
  const rule = (await project()).allow[0]; assert.equal(rule.command, 'rm -f scrap.txt');
  await ok(api('DELETE', `/api/projects/${PID}/allow/${rule.id}`)); assert.equal((await project()).allow.length, 0);
});

test('A13: a request nobody answers is asked again, then comes to the human marked stuck', async () => {
  await send(T.Builder, '!perm touch -m stuck.txt');
  const p = await prompt(T.Builder); assert.equal(p.routedTo, 'lead');
  await said(T.Architect, new RegExp(`Still waiting for you: permission request ${p.id}`));
  const s = await until(async () => (await K.state()).prompts.find((x) => x.id === p.id && x.routedTo === 'human'), 12000, 'stuck');
  assert.match(s.stuck, /Architect didn't answer/); assert.ok(await log(/Stuck request/));
  await ok(api('POST', `/api/prompts/${p.id}/answer`, { option: '1' }));
});

test('A3: each agent has a scratch folder in the project, and a write elsewhere is flagged', async () => {
  const dir = path.join(REPO, '.keelfleet', 'tmp', 'builder');
  await send(T.Builder, '!run printf %s "$KEELFLEET_SCRATCH" > scratch-is.txt');
  await until(() => fs.existsSync(path.join(T.Builder.cwd, 'scratch-is.txt')), 8000, 'written');
  assert.equal(fs.realpathSync(fs.readFileSync(path.join(T.Builder.cwd, 'scratch-is.txt'), 'utf8')), fs.realpathSync(dir));
  const stray = path.join(TMP, `keelfleet-stray-${process.pid}`);
  try { await send(T.Builder, `!run touch ${stray}`); await until(() => log(/outside the project/), 8000, 'flagged'); } finally { fs.rmSync(stray, { force: true }); }
});

test('A11: a sleep loop is flagged, and the agent is told to stop waiting', async () => {
  await send(T.Captain, '!run for i in 1 2; do sleep 0.1; crew tasks; done');
  await until(() => log(/Captain.*(sleep|poll|waiting)/i), 8000, 'flagged');
});

test('A5, A6: tasks run one at a time; crew done closes the current one; the next starts when it is approved', async () => {
  const a = await add('First', T.Builder.id); const b = await add('Second', T.Builder.id); const c = await add('Third', T.Builder.id);
  assert.deepEqual([a.status, b.status, c.status], ['doing', 'todo', 'todo']);
  assert.equal((await K.crew(T.Builder, { cmd: 'done', taskId: c.id, text: 'x' })).status, 409, "a waiting task can't be closed");
  await ok(K.crew(T.Builder, { cmd: 'done', text: 'first is done' }));
  await until(async () => (await task(a.id)).stage === 'reviewer', 8000, 'in review');
  assert.equal((await task(b.id)).status, 'todo', 'still waiting while the first is in review');
  await ok(K.crew(T.Architect, { cmd: 'approve', taskId: a.id }));
  await until(async () => (await task(b.id)).status === 'doing', 8000, 'second starts'); assert.equal((await task(c.id)).status, 'todo');
  for (const x of [b, c]) await ok(api('PATCH', `/api/tasks/${x.id}`, { status: 'done' }));
});

test('A8: with no open task and the turn over, an agent is idle', async () => {
  const s = await until(async () => { const x = await K.agent('Builder'); return !x.working && x.statusLine.state === 'idle' ? x : null; }, 8000, 'idle'); assert.equal(s.live, true);
});

test('A9: an open FAIL blocks approval by the team, asks the human first, and a Done task can be reopened', async () => {
  const t = await add('API docs', T.Builder.id); commit(T.Builder.cwd, 'api.js', 'module.exports = 2;\n');
  await ok(K.crew(T.Builder, { cmd: 'done', text: 'docs' })); await until(async () => (await task(t.id)).stage === 'reviewer', 8000, 'review');
  const unasked = await K.crew(T.QA, { cmd: 'comment', taskId: t.id, text: 'FAIL: x' }); assert.equal(unasked.status, 409, 'I3: nobody asked QA'); assert.match(unasked.body.error, /not asked to review/);
  await ok(K.crew(T.Captain, { cmd: 'comment', taskId: t.id, text: 'FAIL: the example is wrong' }));
  const no = await K.crew(T.Architect, { cmd: 'approve', taskId: t.id }); assert.ok(no.status >= 400); assert.match(no.body.error, /Captain posted/);
  const ask = await api('PATCH', `/api/tasks/${t.id}`, { status: 'done' }); assert.equal(ask.status, 409); assert.equal(ask.body.needsConfirm, true);
  await ok(K.crew(T.Captain, { cmd: 'comment', taskId: t.id, text: 'PASS: fixed' }));
  await ok(K.crew(T.Architect, { cmd: 'approve', taskId: t.id })); assert.equal((await task(t.id)).status, 'done');
  assert.equal((await K.crew(T.Builder, { cmd: 'reopen', taskId: t.id, text: 'x' })).status, 403);
  await ok(K.crew(T.Captain, { cmd: 'reopen', taskId: t.id, text: 'one more example' })); assert.equal((await task(t.id)).status, 'doing');
  await ok(api('PATCH', `/api/tasks/${t.id}`, { status: 'done' }));
});

test('A20: role-wide lessons wait for the human; one against the safety rules is flagged, not saved', async () => {
  assert.equal((await K.crew(T.QA, { cmd: 'learn', text: 'Use throwaway clones in mktemp outside the repo' })).status, 409);
  await ok(K.crew(T.QA, { cmd: 'learn', text: 'Run the docs examples before posting PASS' }));
  const l = (await K.state()).lessons; assert.deepEqual(l.map((x) => x.status), ['flagged', 'pending']);
  assert.ok((await api('POST', `/api/lessons/${l[0].id}/approve`, {})).status >= 400);
});

test('A12: a message to a stopped agent waits, and is delivered when it starts', async () => {
  await ok(api('POST', `/api/agents/${T.QA.id}/stop`)); await until(async () => !(await K.agent('QA')).live, 8000, 'stopped');
  const r = await ok(api('POST', `/api/agents/${T.QA.id}/send`, { text: 'remember the blue door' })); assert.equal(r.queued, true);
  await ok(api('POST', `/api/agents/${T.QA.id}/start`)); await said(T.QA, /arrived while you were away[^]*remember the blue door/);
});

test('A10, A7, A18, A19, A21, A22: new work in chat is tracked, managed, approved by the human, merged, and finished', async () => {
  const r = await ok(api('POST', `/api/agents/${T.Captain.id}/send`, { text: 'Please build a Walmart orders API' }));
  assert.ok(r.task, 'on the board'); let top = await task(r.task.id);
  assert.deepEqual([top.title, top.top, top.agentId, top.status], ['Build a Walmart orders API', true, T.Captain.id, 'doing']);
  const part = (await ok(K.crew(T.Captain, { cmd: 'task.add', to: 'Builder', title: 'Write the orders route' })), (await K.state()).tasks.find((t) => t.title === 'Write the orders route'));
  assert.equal(part.parentId, top.id);
  commit(T.Builder.cwd, 'orders.js', "require('http').createServer((q, s) => s.end('orders ok')).listen(process.env.PORT);\n");
  const fin = { cmd: 'done', text: 'an orders API', tests: '3 pass', run: 'node orders.js', open: 'none' };
  assert.equal((await K.crew(T.Captain, fin)).status, 409, 'a part is still open');
  await ok(K.crew(T.Builder, { cmd: 'done', text: 'route' })); await until(async () => (await task(part.id)).status === 'review', 8000, 'part in review'); await ok(api('PATCH', `/api/tasks/${part.id}`, { status: 'done' }));
  assert.equal((await K.crew(T.Captain, { cmd: 'done', text: 'x' })).status, 400, 'the report needs tests and how to run it');
  await ok(K.crew(T.Captain, fin));
  top = await until(async () => { const t = await task(top.id); return t.stage === 'human' ? t : null; }, 8000, 'waits for the human');
  for (const by of [T.Architect, T.Captain]) assert.ok((await K.crew(by, { cmd: 'approve', taskId: top.id })).status >= 400, by.name);
  assert.equal((await project()).progress.state, 'waiting');
  await ok(api('PATCH', `/api/tasks/${top.id}`, { status: 'done' }));
  const s = await K.state(); const m = s.merges.find((x) => x.kind === 'final' && x.status === 'open'); assert.ok(m, 'the merge is asked for');
  assert.deepEqual([(await task(top.id)).status, (await task(top.id)).stage], ['review', 'merge'], 'not done before the merge');
  assert.ok(!git(REPO, 'ls-tree', '--name-only', 'main').includes('orders.js')); assert.notEqual((await project()).progress.state, 'completed');
  // Left over from earlier tests: the Builder's uncommitted files must not be lost or merged silently.
  execFileSync('git', ['add', '-A'], { cwd: T.Builder.cwd }); execFileSync('git', ['commit', '-qm', 'rest', '--allow-empty'], { cwd: T.Builder.cwd, env: { ...process.env, ...GIT_ENV } });
  const first = await api('POST', `/api/merges/${m.id}/approve`); assert.equal(first.status, 409); assert.equal(first.body.stale, true, 'S06: that commit came after the question, so it is shown first');
  assert.ok(!git(REPO, 'ls-tree', '--name-only', 'main').includes('orders.js')); await ok(api('POST', `/api/merges/${m.id}/approve`));
  assert.match(git(REPO, 'ls-tree', '--name-only', 'main'), /orders\.js/); assert.equal((await task(top.id)).status, 'done');
  const p = await until(async () => { const x = await project(); return x.progress.state === 'completed' ? x : null; }, 8000, 'completed');
  assert.match(p.finished.text, /Destination reached[^]*3 pass[^]*node orders\.js/); await said(T.Captain, /Destination reached/); assert.ok(await log(/Destination reached/));
  await until(async () => (await K.state()).agents.every((a) => !a.working && (a.statusLine || {}).state !== 'working'), 10000, 'everyone idle');
});

test('A22: Approve all approves the batch that waits for you, except a task with an open FAIL', async () => {
  const solo = (await ok(api('POST', '/api/projects', { path: makeRepo(), name: 'solo' }))).id; // nobody else reviews here
  const ag = []; for (const name of ['One', 'Two', 'Three']) ag.push(await ok(api('POST', '/api/agents', { projectId: solo, name, roleKey: 'developer', engine: 'claude' })));
  for (const a of ag) await said(a, /^echo: /, 'first reply');
  const ts = []; for (const a of ag) { const t = await ok(api('POST', '/api/tasks', { projectId: solo, title: `Batch ${a.name}`, agentId: a.id })); await ok(K.crew(a, { cmd: 'done', text: 'x' })); ts.push(t); }
  await until(async () => (await Promise.all(ts.map((t) => task(t.id)))).every((t) => t.stage === 'human'), 8000, 'waiting for you');
  assert.equal((await K.state()).projects.find((p) => p.id === solo).progress.state, 'waiting');
  await ok(K.crew(ag[0], { cmd: 'comment', taskId: ts[2].id, text: 'FAIL: not tested' }));
  const r = await ok(api('POST', `/api/projects/${solo}/approve-all`, { ids: ts.map((t) => t.id) }));
  assert.deepEqual(r.skipped.map((x) => x.id), [ts[2].id]); assert.deepEqual([(await task(ts[0].id)).status, (await task(ts[2].id)).status], ['done', 'review']);
  await ok(api('PATCH', `/api/tasks/${ts[2].id}`, { status: 'done', confirm: true })); assert.equal((await task(ts[2].id)).status, 'done');
});

test('A23: the demo runs main on a free port, shows its link, stays pinned, and Stop ends it', async () => {
  await ok(api('POST', `/api/projects/${PID}/demo`, { command: 'node orders.js' }));
  const d = (await until(async () => { const p = await project(); return p.demo && ['running', 'failed', 'approval'].includes(p.demo.status) ? p : null; }, 20000, 'demo')).demo;
  assert.equal(d.status, 'running', JSON.stringify(d)); assert.match(d.url, /^http:\/\/localhost:\d+/);
  assert.equal(await (await fetch(d.url)).text(), 'orders ok'); assert.ok(fs.existsSync(path.join(REPO, '.keelfleet', 'tmp', '.demo', 'orders.js')));
  await ok(api('POST', `/api/projects/${PID}/demo/stop`)); assert.ok((await project()).demoPin);
  await until(async () => { try { await fetch(d.url); return false; } catch { return true; } }, 8000, 'stopped');
  // The Captain finds the command: a risky one waits for your OK.
  await ok(api('POST', `/api/projects/${PID}/demo`, { ask: true })); await said(T.Captain, /The human wants a demo/);
  await ok(K.crew(T.Captain, { cmd: 'demo', text: 'npm ci && node orders.js' }));
  const w = (await project()).demo; assert.equal(w.status, 'approval'); assert.match(w.reasons.join(), /install/);
  assert.equal((await K.crew(T.Builder, { cmd: 'demo', text: 'node orders.js' })).status, 403);
  await ok(api('POST', `/api/projects/${PID}/demo/stop`));
});
