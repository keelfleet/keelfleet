// End-to-end tests with fake agents: startup prompts, Captain-routed approvals, grouped
// approvals, briefing after ready, risk-based review, permissions by level, missing CLI.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const SECRETS = require('../lib/secrets');
const { DATA, REPO, sleep, api, state, agent, log, until, say, boot, stop, team, commit, taskById, got, finish, answerOpenPrompts, cmd, lastComment } = require('./keelfleet-team');

let U, PID;
test.before(async () => { ({ U } = await boot()); });
test.after(stop);

const sha = async (id) => String((await taskById(id)).commit).slice(0, 12); // the commit a verdict names (KF-F03)
test('project and a team start a few seconds apart', async () => { PID = await team(); });

test('Captain\'s own prompt goes to the human; teammates\' identical prompts go to the Captain as one request', async () => {
  await until(async () => (await state()).prompts.length >= 4, 15000, 'four prompts');
  // The Architect (a lead) waits on its own prompt, so it can't answer for the others: they go to the Captain.
  const s = await until(async () => { const x = await state(); return x.prompts.filter((p) => p.agentName !== 'Captain').every((p) => p.routedTo === 'captain') ? x : null; }, 8000, 'teammates routed to captain');
  const cap = s.prompts.find((p) => p.agentName === 'Captain');
  assert.equal(cap.routedTo, 'human');
  const others = s.prompts.filter((p) => p.agentName !== 'Captain');
  assert.ok(others.every((p) => p.routedTo === 'captain'), 'teammates routed to captain');
  assert.equal(new Set(others.map((p) => p.key)).size, 1, 'teammates\' prompts share one group key');
  assert.match(cap.options[0].label, /Yes/);
  // the status line on each card says what is blocking, and who is handling it
  assert.equal(typeof s.serverNow, 'number');
  const bl = s.agents.find((a) => a.name === 'Builder').statusLine;
  assert.equal(bl.state, 'blocked');
  assert.match(bl.text, /^Blocked · no task · permission: "Do you want to allow reading.*" \(Captain deciding\) · \d+s$/);
  assert.match(s.agents.find((a) => a.name === 'Captain').statusLine.text, /\(needs you\)/);
  // briefing must NOT have been typed while the prompt is up
  const capAgent = s.agents.find((a) => a.name === 'Captain');
  assert.ok(!/GOT: You are Captain/.test(log(capAgent.id)), 'no briefing before prompt is answered');
});

test('human answers the Captain; Captain then gets briefed and the routed request', async () => {
  const cap = (await state()).prompts.find((p) => p.agentName === 'Captain');
  const r = await api('POST', `/api/prompts/${cap.id}/answer`, { option: '1' });
  assert.equal(r.status, 200);
  const a = await agent('Captain');
  await until(() => /GOT: You are Captain/.test(log(a.id)), 15000, 'captain briefing');
  await until(() => /GOT: Permission request \w+ from/.test(log(a.id)), 15000, 'captain told about request');
});

test('Captain allows once and it applies to every teammate with the same request', async () => {
  const req = (await state()).prompts.find((p) => p.agentName !== 'Captain' && p.status === 'open');
  await say('Captain', `!crew allow ${req.id} 1`);
  const cap = await agent('Captain');
  await until(() => /applied to 3 agents/.test(log(cap.id)), 15000, 'grouped allow');
  for (const n of ['Architect', 'Builder', 'QA']) { const a = await agent(n); await until(() => new RegExp(`GOT: You are ${n}`).test(log(a.id)), 15000, `${n} briefed`); }
  assert.equal((await state()).prompts.length, 0, 'no open prompts left');
});
test('medium risk: one reviewer (the tech lead) approves; QA is not asked too; nothing reaches the human', async () => {
  const b = await agent('Builder');
  const id = await finish('Add export', 'added export, tests pass');
  const t = await until(async () => { const x = await taskById(id); return x.stage === 'reviewer' ? x : null; }, 10000, 'reviewer stage');
  assert.equal(t.risk.level, 'medium');
  assert.deepEqual(t.risk.reasons, ['no file changes found']);
  assert.equal(t.reviewerId, (await agent('Architect')).id);
  assert.deepEqual(t.route, ['reviewer']);
  const sl = (await agent('Builder')).statusLine;
  assert.equal(sl.state, 'review');
  assert.deepEqual(sl.parts, ['In review', '"Add export"', 'medium risk', 'waiting for review by Architect']);
  const qa = await agent('QA');
  const arch = await agent('Architect');
  await until(() => new RegExp(`Review request.*${id}.*Commit under review: ${t.commit}.*git diff [0-9a-f]{12}\\.\\.${t.commit.slice(0, 12)}`).test(log(arch.id).replace(/\r?\n/g, '')), 10000, 'the reviewer gets the diff command');
  assert.ok(!new RegExp(`Please test task ${id}`).test(log(qa.id)), 'E10: one review is enough for medium risk');
  await say('Builder', `!crew approve ${id} ${await sha(id)}`);
  await until(() => /Only managers and leads can review/.test(log(b.id)), 10000, 'builder refused');
  await say('QA', `!crew comment ${id} "PASS ${await sha(id)}: npm test"`);
  await until(async () => ((await taskById(id)).comments || []).length === 1, 10000, 'comment');
  await say('Architect', `!crew approve ${id} ${await sha(id)}`);
  const done = await until(async () => { const x = await taskById(id); return x.status === 'done' ? x : null; }, 10000, 'done');
  assert.equal(done.approvedBy, 'Architect', 'one approval is enough for medium risk');
  assert.equal((await state()).tasks.filter((x) => x.status === 'review' && x.stage === 'human').length, 0, 'nothing reached the human');
});

test('low risk: a small docs-only change is approved automatically', async () => {
  commit({ 'docs/export.md': '# Export\n\nHow to export a CSV.\n' }, 'Document export');
  const id = await finish('Document export', 'wrote docs/export.md');
  const t = await until(async () => { const x = await taskById(id); return x.status === 'done' ? x : null; }, 10000, 'auto-approved');
  assert.equal(t.risk.level, 'low');
  assert.deepEqual(t.risk.reasons, ['docs only', '3 lines']);
  assert.equal(t.approvedBy, 'Keelfleet (low risk)');
  const b = await agent('Builder');
  await until(() => /approved automatically \(low risk\)/.test(log(b.id)), 10000, 'builder told');
});

test('H5: finishing a tests-only task never runs a test command, and a reviewer gets it', async () => {
  // Older versions ran policy.testCommand; it is no longer saved, and nothing runs it.
  const marker = path.join(DATA, 'agent-code-ran');
  const r = await api('PATCH', `/api/projects/${PID}`, { policy: { testCommand: `touch '${marker}'` } });
  assert.equal(r.status, 200);
  assert.equal(r.body.policy.testCommand, undefined, 'the setting is gone');
  assert.equal(r.body.policy.route, 'captain');
  commit({ 'test/export.test.js': 'require("node:test")("export", () => {});\n' }, 'Test export');
  const id = await finish('Test export', 'added a test');
  const t = await until(async () => { const x = await taskById(id); return x.stage === 'reviewer' ? x : null; }, 15000, 'reviewer stage');
  assert.equal(t.risk.level, 'medium');
  assert.deepEqual(t.risk.reasons, ['docs and tests only', 'test changes are code, so someone reviews them']);
  assert.equal(t.reviewerId, (await agent('Architect')).id);
  assert.ok(!t.checks, 'no check was run');
  assert.ok(!(t.comments || []).some((c) => c.by === 'Keelfleet'), 'no test result was posted');
  await sleep(500);
  assert.ok(!fs.existsSync(marker), 'no command ran');
  await say('Architect', `!crew approve ${id} ${await sha(id)}`);
  await until(async () => (await taskById(id)).status === 'done', 10000, 'reviewed');
});

test('high risk: a dependency change goes to the Captain, then the human', async () => {
  commit({ 'package.json': '{ "dependencies": { "left-pad": "1.3.0" } }\n' }, 'Add left-pad');
  const id = await finish('Add left-pad', 'added a dependency');
  let t = await until(async () => { const x = await taskById(id); return x.stage === 'manager' ? x : null; }, 10000, 'Captain stage');
  assert.equal(t.risk.level, 'high');
  assert.deepEqual(t.risk.reasons, ['changes dependencies (package.json)']);
  assert.deepEqual(t.route, ['manager', 'human']);
  assert.deepEqual((await agent('Builder')).statusLine.parts, ['In review', '"Add left-pad"', 'high risk', "waiting on QA's review"]);
  await say('QA', `!crew comment ${id} "PASS ${await sha(id)}: npm test"`); // E10: the Captain is asked once QA has answered
  await until(async () => !(await taskById(id)).held, 10000, 'checks are in');
  assert.deepEqual((await agent('Builder')).statusLine.parts, ['In review', '"Add left-pad"', 'high risk', 'waiting for Captain approval']);
  const cap = await agent('Captain');
  await until(() => new RegExp(`Review request \\(Captain approval\\).*${id}.*Risk: high`).test(log(cap.id).replace(/\r?\n/g, '')), 10000, 'Captain asked');
  const arch = await agent('Architect');
  await say('Architect', `!crew approve ${id} ${await sha(id)}`);
  await until(() => /waiting for the manager's final approval/.test(log(arch.id)), 10000, 'lead refused');
  // H4: rejecting follows the same rules as approving.
  const tokens = JSON.parse(fs.readFileSync(path.join(DATA, 'agent-tokens.json'), 'utf8'));
  const reject = async (who) => (await fetch(U + '/api/crew', { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': tokens[who.id] }, body: JSON.stringify({ cmd: 'reject', taskId: id, text: 'no' }) }));
  let rj = await reject(arch);
  assert.equal(rj.status, 403, 'a lead cannot reject at the manager stage');
  assert.match((await rj.json()).error, /manager's final approval/);
  await say('Captain', `!crew approve ${id} ${await sha(id)}`);
  t = await until(async () => { const x = await taskById(id); return x.stage === 'human' ? x : null; }, 10000, 'human stage');
  assert.equal(t.status, 'review');
  await say('Captain', `!crew approve ${id} ${await sha(id)}`);
  await until(() => /waiting for the human's approval/.test(log(cap.id)), 10000, 'Captain cannot give the human\'s approval');
  for (const who of [arch, cap]) {
    rj = await reject(who);
    assert.equal(rj.status, 403, `${who.name} cannot reject a task waiting for the human`);
    assert.match((await rj.json()).error, /waiting for the human's approval/);
  }
  assert.equal((await taskById(id)).status, 'review', 'still waiting for the human');
  const r = await api('PATCH', `/api/tasks/${id}`, { status: 'done' });
  assert.equal(r.body.status, 'done');
  assert.deepEqual(r.body.approvals.map((x) => [x.by, x.stage]), [['Captain', 'manager'], ['You', 'human']]);
});

test('Captain can request a merge; only the human merges', async () => {
  const t = (await state()).tasks.find((x) => x.status === 'done');
  await say('Captain', `!crew merge ${t.id}`);
  await until(async () => (await state()).merges.some((m) => m.status === 'open'), 10000, 'merge request');
});

test('a missing CLI shows a clear error instead of a silent stop', async () => {
  const r = await api('POST', '/api/agents', { projectId: PID, name: 'Ghost', engine: 'ghost' });
  assert.equal(r.status, 200);
  const g = await until(async () => { const a = await agent('Ghost'); return a && a.status === 'error' ? a : null; }, 15000, 'error state');
  assert.match(g.lastError, /not installed/);
});

test('usage limit is flagged, and switching engine hands off and continues', async () => {
  await say('Designer', 'x').catch(() => {});
  const b = await agent('Builder');
  // The CLI prints it; the message itself doesn't hold the text. Keelfleet delivers a message again after a switch when it
  // can't tell that it was read, and the same text on the new engine's screen would flag the Builder for good.
  await say('Builder', `!printf "You've used 9%s of your 5-hour limit\\n" 8%`);
  await until(async () => (await agent('Builder')).limitHit, 10000, 'limit flagged');
  const t = await api('POST', '/api/tasks', { projectId: PID, title: 'Second task', agentId: b.id });
  await sleep(600);
  const r = await api('POST', `/api/agents/${b.id}/engine`, { engine: 'fake2' });
  assert.equal(r.status, 200);
  const nb = await until(async () => { const a = await agent('Builder'); return a.engine === 'fake2' && a.live && !a.limitHit ? a : null; }, 15000, 'restarted on fake2');
  const notes = fs.readFileSync(path.join(REPO, '.keelfleet', 'agents', 'builder.md'), 'utf8');
  assert.match(notes, /HAND-OFF: switched from Fake to Fake Two/);
  // new engine shows its startup prompt, which goes to the Captain; allow it, then the briefing with the task is typed
  const pr = await until(async () => (await state()).prompts.find((p) => p.agentName === 'Builder'), 15000, 'builder prompt');
  await say('Captain', `!crew allow ${pr.id} 1`);
  await until(() => new RegExp(`GOT: You are Builder.*HAND-OFF.*${t.body.id}`).test(log(nb.id)), 15000, 'hand-off briefing with task');
});

test('switch the whole team at once', async () => {
  const r = await api('POST', `/api/projects/${PID}/engine`, { engine: 'fake2' });
  assert.equal(r.status, 200);
  assert.ok(r.body.switched >= 3);
  await until(async () => (await state()).agents.filter((a) => a.name !== 'Ghost').every((a) => a.engine === 'fake2'), 10000, 'all switched');
});

test('crew uses the identity of the worktree, even if the shell env holds another agent\'s token', { skip: require('./can').noParents() }, async () => {
  const b = await agent('Builder');
  await say('Builder', '!KEELFLEET_AGENT_TOKEN=someone-elses-token crew note "identity check 42"');
  await until(() => /identity check 42/.test(fs.readFileSync(path.join(REPO, '.keelfleet', 'agents', 'builder.md'), 'utf8')), 10000, 'note in builder notes');
  // C1: the identity lives in Keelfleet's private data folder, not in the worktree where other agents could read it.
  const wt = path.join(REPO, '.keelfleet', 'worktrees', 'builder');
  assert.ok(!fs.existsSync(path.join(wt, '.keelfleet-agent.json')), 'no identity file in the worktree');
  const idf = SECRETS.identityFile(DATA, wt);
  assert.ok(fs.existsSync(idf), 'identity file in the data folder');
  assert.equal(fs.statSync(idf).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(idf)).mode & 0o777, 0o700);
  assert.equal(JSON.parse(fs.readFileSync(idf, 'utf8')).agent, 'Builder');
  const st = execFileSync('git', ['status', '--porcelain'], { cwd: wt }).toString();
  assert.ok(!st.includes('.keelfleet-agent.json'), 'nothing identity-related in git status');
});

test('C1: agent tokens never reach state.json, the snapshot or a project folder; data files are private', async () => {
  const saved = fs.readFileSync(path.join(DATA, 'state.json'), 'utf8');
  assert.ok(!/"token"/.test(saved), 'no token in state.json');
  const tokens = JSON.parse(fs.readFileSync(path.join(DATA, 'agent-tokens.json'), 'utf8'));
  const st = await state();
  assert.ok(st.agents.length && st.agents.every((a) => /^[0-9a-f]{32}$/.test(tokens[a.id])), 'every agent has a token in agent-tokens.json');
  assert.ok(st.agents.every((a) => !('token' in a)), 'no token in the snapshot');
  for (const f of ['state.json', 'agent-tokens.json', 'token']) assert.equal(fs.statSync(path.join(DATA, f)).mode & 0o777, 0o600, f);
  for (const d of ['', 'logs']) assert.equal(fs.statSync(path.join(DATA, d)).mode & 0o777, 0o700, d || 'data folder');
  const someLog = fs.readdirSync(path.join(DATA, 'logs')).find((f) => f.endsWith('.log'));
  assert.equal(fs.statSync(path.join(DATA, 'logs', someLog)).mode & 0o777, 0o600, 'terminal logs');
  const inProject = require('child_process').spawnSync('grep', ['-rl', '--', tokens[st.agents[0].id], REPO], { encoding: 'utf8' }).stdout.trim();
  assert.equal(inProject, '', 'token not written anywhere in the project');
});

// ---------- task cards (Simple view board) ----------
test('task cards: create with priority; title required; the page loads the card script', async () => {
  let r = await api('POST', '/api/tasks', { projectId: PID, title: '   ' });
  assert.equal(r.status, 400, 'a blank title is refused');
  r = await api('POST', '/api/tasks', { projectId: PID, title: 'Card one', priority: 'urgent' });
  assert.equal(r.status, 400, 'unknown priority is refused');
  r = await api('POST', '/api/tasks', { projectId: PID, title: 'Card one', detail: 'Long text', priority: 'high' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.status, r.body.agentId, r.body.priority, r.body.detail], ['todo', null, 'high', 'Long text']);
  r = await api('POST', '/api/tasks', { projectId: PID, title: 'Card two' });
  assert.equal(r.body.priority, 'medium', 'medium by default');
  const js = await fetch(`${U}/cards.js`);
  assert.equal(js.status, 200);
  assert.match(await js.text(), /KeelfleetCards/);
  const html = await (await fetch(`${U}/`)).text();
  assert.match(html, /<script src="\/cards\.js"><\/script>[\s\S]*<script src="\/app\.js">/, 'card script loads before the app');
  assert.match(html, /id="s-new-card"/);
});

test('H3: the Captain cannot answer, deny or escalate a request that waits for the human', async () => {
  const tokens = JSON.parse(fs.readFileSync(path.join(DATA, 'agent-tokens.json'), 'utf8'));
  const cap = await agent('Captain');
  const crew = async (body) => {
    const r = await fetch(U + '/api/crew', { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': tokens[cap.id] }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  // Permission requests go to the human; restarting Builder on another engine shows a startup prompt.
  assert.equal((await api('PATCH', `/api/projects/${PID}`, { policy: { route: 'human' } })).status, 200);
  const b = await agent('Builder');
  assert.equal((await api('POST', `/api/agents/${b.id}/engine`, { engine: 'fake' })).status, 200);
  const pr = await until(async () => (await state()).prompts.find((p) => p.agentName === 'Builder' && p.status === 'open'), 15000, 'builder prompt');
  assert.equal(pr.routedTo, 'human');
  for (const body of [{ cmd: 'allow', requestId: pr.id, option: '1' }, { cmd: 'deny', requestId: pr.id }, { cmd: 'escalate', requestId: pr.id }]) {
    const r = await crew(body);
    assert.equal(r.status, 403, body.cmd);
    assert.match(r.body.error, /waiting for the human/, body.cmd);
  }
  const still = (await state()).prompts.find((p) => p.id === pr.id);
  assert.equal(still && still.status, 'open', 'the request is still open for the human');
  // The human answers it; route back to the Captain for the tests that follow.
  assert.equal((await api('POST', `/api/prompts/${pr.id}/answer`, { option: '1' })).status, 200);
  assert.equal((await api('PATCH', `/api/projects/${PID}`, { policy: { route: 'captain' } })).status, 200);
  await until(async () => (await agent('Builder')).live, 15000, 'builder live again');
});

test('H6: saving shared memory keeps what agents added meanwhile; other changes are a conflict', async () => {
  const url = `/api/projects/${PID}/memory`;
  const loaded = (await api('GET', url)).body;
  assert.equal(typeof loaded.hash, 'string');
  const mine = `${loaded.text}- the human's note\n`;
  // An agent adds a fact while the human is editing.
  await say('Builder', '!crew remember "exports are CSV only"');
  const file = path.join(REPO, '.keelfleet', 'memory.md');
  await until(() => /exports are CSV only/.test(fs.readFileSync(file, 'utf8')), 15000, 'remembered');
  let r = await api('PUT', url, { text: mine, base: loaded.text });
  assert.equal(r.status, 200); assert.equal(r.body.merged, true);
  const saved = fs.readFileSync(file, 'utf8');
  assert.ok(saved.startsWith(mine), 'the human\'s edit is saved');
  assert.match(saved, /- exports are CSV only {2}_\(Builder, /, 'the agent\'s line is kept');
  assert.equal(r.body.text, saved);
  // Someone else rewrote the file: a conflict, nothing written.
  fs.writeFileSync(file, '# Rewritten elsewhere\n');
  r = await api('PUT', url, { text: `${saved}- another note\n`, base: saved });
  assert.equal(r.status, 409);
  assert.equal(r.body.text, '# Rewritten elsewhere\n');
  assert.equal(fs.readFileSync(file, 'utf8'), '# Rewritten elsewhere\n', 'nothing was overwritten');
  // Lessons use the same rules.
  const lessons = (await api('GET', `/api/projects/${PID}/lessons`)).body;
  fs.appendFileSync(lessons.path, '- an approved lesson\n');
  r = await api('PUT', `/api/projects/${PID}/lessons`, { text: `${lessons.text}- mine\n`, base: lessons.text });
  assert.equal(r.status, 200);
  assert.equal(fs.readFileSync(lessons.path, 'utf8'), `${lessons.text}- mine\n- an approved lesson\n`);
});

test('task cards: status and assignment changes are saved, with the agent told', async () => {
  const second = (await state()).tasks.find((t) => t.title === 'Second task');
  assert.equal((await api('PATCH', `/api/tasks/${second.id}`, { status: 'done' })).status, 200); // one task at a time: free the Builder
  const card = (await state()).tasks.find((t) => t.title === 'Card one');
  const b = await agent('Builder');
  let r = await api('PATCH', `/api/tasks/${card.id}`, { status: 'doing' });
  assert.equal(r.status, 409, 'an unassigned card cannot start');
  assert.match(r.body.error, /Assign someone/);
  assert.equal((await state()).tasks.find((t) => t.id === card.id).status, 'todo', 'a refused change saves nothing');
  r = await api('PATCH', `/api/tasks/${card.id}`, { agentId: b.id });
  assert.deepEqual([r.body.agentId, r.body.status], [b.id, 'doing'], 'dropping on a teammate assigns and starts it');
  await got('Builder', card.id);
  r = await api('PATCH', `/api/tasks/${card.id}`, { status: 'blocked', note: 'waiting on API keys' });
  assert.deepEqual([r.body.status, r.body.blockedReason], ['blocked', 'waiting on API keys']);
  await until(() => /marked task .* blocked: waiting on API keys/.test(log(b.id).replace(/\r?\n/g, '')), 10000, 'builder told it is blocked');
  r = await api('PATCH', `/api/tasks/${card.id}`, { status: 'doing' });
  assert.equal(r.body.status, 'doing'); assert.equal(r.body.blockedReason, undefined);
  r = await api('PATCH', `/api/tasks/${card.id}`, { priority: 'low', title: 'Card one (renamed)' });
  assert.deepEqual([r.body.priority, r.body.title, r.body.status], ['low', 'Card one (renamed)', 'doing']);
  r = await api('PATCH', `/api/tasks/${card.id}`, { status: 'todo' });
  assert.equal(r.body.status, 'todo'); assert.equal(r.body.agentId, b.id, 'back to to do keeps the assignee');
  r = await api('PATCH', `/api/tasks/${card.id}`, { agentId: null });
  assert.deepEqual([r.body.agentId, r.body.status], [null, 'todo'], 'unassigned');
  await until(() => /took task .* off you/.test(log(b.id).replace(/\r?\n/g, '')), 10000, 'builder told it was unassigned');
  r = await api('PATCH', `/api/tasks/${card.id}`, { status: 'sideways' });
  assert.equal(r.status, 400);
  r = await api('PATCH', `/api/tasks/${card.id}`, { status: 'done' });
  assert.equal(r.body.status, 'done');
  // persisted: the saved state file has the same card
  await sleep(400);
  const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')).tasks.find((t) => t.id === card.id);
  assert.deepEqual([saved.status, saved.agentId, saved.priority, saved.title], ['done', null, 'low', 'Card one (renamed)']);
});

test('task cards: comments are added from the dialog and kept off the card', async () => {
  const card = (await state()).tasks.find((t) => t.title === 'Card two');
  let r = await api('POST', `/api/tasks/${card.id}/comments`, { text: ' ' });
  assert.equal(r.status, 400);
  r = await api('POST', `/api/tasks/${card.id}/comments`, { text: 'Please include headers' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.comments.map((c) => [c.by, c.text]), [['You', 'Please include headers']]);
  assert.match(fs.readFileSync(path.join(REPO, '.keelfleet', 'reviews', `${card.id}.md`), 'utf8'), /You: Please include headers/);
});
// ---------- Captain commands (crew cmd) ----------
test('Captain commands: only the Captain can give them', async () => {
  let seen = '';
  try {
    await until(async () => {
      await answerOpenPrompts(); const team = (await state()).agents.filter((a) => ['Captain', 'Builder', 'QA'].includes(a.name));
      seen = team.map((a) => `${a.name}: ${a.live ? 'live' : 'not live'}, ${a.statusLine.text}`).join(' | ');
      for (const a of team) assert.ok(!a.limitHit, `${a.name} is flagged at its usage limit (${a.limitHit}): waiting can't clear that`);
      return team.length === 3 && team.every((a) => a.live && !['blocked', 'starting'].includes(a.statusLine.state));
    }, 30000, 'team ready');
  } catch (e) { e.message += ` (${seen})`; throw e; }
  await cmd('Builder', '@QA pause', /Only the Captain \(manager\) can give team commands/);
  assert.ok(!(await agent('QA')).paused);
});

test('Captain commands: assign by tag (existing task or new title), then unassign / standby', async () => {
  const b = await agent('Builder'); const qa = await agent('QA');
  const t = (await api('POST', '/api/tasks', { projectId: PID, title: 'Cmd task' })).body;
  await cmd('Captain', `@Builder ${t.id}`, new RegExp(`✓ Assigned ${t.id} "Cmd task" to Builder`));
  let x = await taskById(t.id);
  assert.deepEqual([x.agentId, x.status], [b.id, 'doing']);
  assert.deepEqual([(await lastComment(t.id)).by, (await lastComment(t.id)).text, (await lastComment(t.id)).role], ['Captain', 'Assigned to Builder.', 'Captain'], 'logged on the card');
  await cmd('Captain', '@QA Write a smoke test for export', /✓ Created and assigned \w+ "Write a smoke test for export" to QA/);
  const created = (await state()).tasks.find((y) => y.title === 'Write a smoke test for export');
  assert.deepEqual([created.agentId, created.status, created.createdBy], [qa.id, 'doing', 'Captain']);
  await cmd('Captain', '@Builder standby', new RegExp(`✓ Builder is on standby; unassigned .*${t.id} "Cmd task"`)); // with any other open tasks it had
  x = await taskById(t.id);
  assert.deepEqual([x.agentId, x.status], [null, 'todo']);
  assert.equal((await lastComment(t.id)).text, 'Unassigned Builder (standby).');
  await until(() => /took task .* off you/.test(log(b.id).replace(/\r?\n/g, '')), 10000, 'builder told');
  await cmd('Captain', '@Nobody hold', /✗ No teammate called "Nobody"/);
});

test('Captain commands: pause / hold stops an agent and blocks assignment; unpause / resume restarts it', async () => {
  const b = await agent('Builder');
  const t = (await state()).tasks.find((y) => y.title === 'Cmd task');
  await cmd('Captain', '@Builder hold', /✓ Paused Builder/);
  let a = await until(async () => { const x = await agent('Builder'); return x.paused && !x.live ? x : null; }, 10000, 'builder paused and stopped');
  assert.equal(a.pausedBy, 'Captain');
  assert.equal(a.statusLine.state, 'paused');
  assert.match(a.statusLine.text, /^Paused · paused by Captain · \d+s$/);
  // nobody can assign a paused agent: the human, the board, the Captain or a lead
  let r = await api('PATCH', `/api/tasks/${t.id}`, { agentId: b.id });
  assert.equal(r.status, 409); assert.match(r.body.error, /Builder is paused/);
  r = await api('POST', '/api/tasks', { projectId: PID, title: 'For a paused agent', agentId: b.id });
  assert.equal(r.status, 409);
  assert.ok(!(await state()).tasks.some((y) => y.title === 'For a paused agent'), 'nothing created');
  await cmd('Captain', `@Builder ${t.id}`, /✗ Builder is paused\. Unpause it before assigning work\. Use @Builder resume\./);
  assert.equal((await taskById(t.id)).agentId, null);
  await cmd('Captain', '@Builder pause', /• Builder is already paused/);
  await cmd('Captain', 'cancel 0000abcd', /✗ cancel 0000abcd: no such task/);
  await sleep(1500);
  assert.ok(!(await agent('Builder')).live, 'a paused agent is not restarted');
  await cmd('Captain', '@Builder unpause', /✓ Unpaused Builder; it is starting again/);
  a = await until(async () => { const x = await agent('Builder'); return !x.paused && (x.live || x.queued) ? x : null; }, 15000, 'builder restarting');
  assert.equal(a.pausedBy, undefined);
  await cmd('Captain', '@Builder unpause', /• Builder is not paused/);
});

test('Captain commands: resume unblocks a blocked task; cancel <id> cancels; each is logged on the card', async () => {
  const qa = await agent('QA');
  const t = (await state()).tasks.find((y) => y.title === 'Write a smoke test for export');
  let r = await api('PATCH', `/api/tasks/${t.id}`, { status: 'blocked', note: 'needs test data' });
  assert.equal(r.body.status, 'blocked');
  await cmd('Captain', '@QA resume', new RegExp(`✓ QA resumes ${t.id}`));
  let x = await taskById(t.id);
  assert.deepEqual([x.status, x.blockedReason], ['doing', undefined]);
  assert.equal((await lastComment(t.id)).text, 'Unblocked QA; resuming.');
  await until(() => /is unblocked by Captain: blocker resolved/.test(log(qa.id).replace(/\r?\n/g, '')), 10000, 'QA told to carry on');
  await cmd('Captain', `cancel ${t.id}`, new RegExp(`✓ Cancelled ${t.id}`));
  x = await taskById(t.id);
  assert.deepEqual([x.status, x.cancelledBy], ['cancelled', 'Captain']);
  assert.equal((await lastComment(t.id)).text, 'Cancelled this task.');
  await cmd('Captain', `cancel ${t.id}`, /is already cancelled/);
  r = await api('PATCH', `/api/tasks/${t.id}`, { status: 'doing' });
  assert.equal(r.status, 409, 'a cancelled card stays cancelled');
  assert.match(fs.readFileSync(path.join(REPO, '.keelfleet', 'reviews', `${t.id}.md`), 'utf8'), /Captain \(Captain\): Cancelled this task\./);
});

test('admin: pause all and resume all from the Simple view', async () => {
  let r = await api('POST', `/api/projects/${PID}/pause`, { paused: true });
  assert.equal(r.status, 200);
  let s = await state();
  assert.ok(s.agents.filter((a) => a.projectId === PID).every((a) => a.paused), 'everyone paused');
  await until(async () => (await state()).agents.filter((a) => a.projectId === PID).every((a) => !a.live), 15000, 'everyone stopped');
  r = await api('POST', `/api/projects/${PID}/pause`, { paused: true });
  assert.deepEqual(r.body.changed, [], 'pausing twice changes nothing');
  r = await api('POST', `/api/projects/${PID}/pause`, { paused: false });
  assert.ok(r.body.changed.includes('Builder'));
  s = await state();
  assert.ok(s.agents.filter((a) => a.projectId === PID).every((a) => !a.paused), 'everyone resumed');
  const html = await (await fetch(`${U}/`)).text();
  assert.match(html, /id="s-pause-all"/);
});
