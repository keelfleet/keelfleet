// Moving an agent to another engine: the handoff note, what stays, what must not go along, and refusals.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer, makeRepo, git, until, GIT_ENV } = require('./harness');
const { execFileSync } = require('child_process');
const H = require('../lib/handoff');
const ES = require('../lib/enginestatus');

test('B5: the handoff note blanks anything that looks like a credential', () => {
  const bad = ['sk-ant-FAKE-TEST-TOKEN', `ghp_${'a'.repeat(36)}`, 'AKIAFAKETESTSEXAMPLE', 'FAKE-TEST-PASSWORD', 'FAKE-TEST-BEARER'];
  const text = H.redact(`key ${bad[0]} and ${bad[1]}, ${bad[2]}; PASSWORD=${bad[3]} Authorization: Bearer ${bad[4]} https://me:${bad[3]}@host/x`);
  for (const b of bad) assert.ok(!text.includes(b), b);
  assert.equal(H.redact('fixed the token refresh in auth.js'), 'fixed the token refresh in auth.js');
});
test('B2: the note has every section', () => {
  const t = H.handoffNote({ name: 'Builder', from: 'A', to: 'B', by: 'You', at: 'now', task: { id: 't1', title: 'API', status: 'doing' }, queued: [{ id: 't2', title: 'Docs' }], branch: 'keelfleet/builder', commits: ['abc add route'], uncommitted: ['?? x.js'], questions: ['Which port?'], said: 'Route works', notes: 'n1', remembered: ['Port is 8080'] });
  for (const re of [/t1: API/, /Route works/, /t2: Docs/, /abc add route/, /\?\? x\.js/, /Which port\?/, /Port is 8080/]) assert.match(t, re);
});
test('B1: an engine is usable when installed and signed in; only exit codes and file names are looked at', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-home-'));
  const st = (key, oks, env = {}) => ES.engineStatus(key, { label: key, bin: key }, { env, home, run: async (c) => oks.some((x) => c.includes(x)) });
  assert.deepEqual([(await st('gemini', [])).why, (await st('gemini', ['command -v'])).why], ['not installed', 'not signed in']);
  assert.equal((await st('gemini', ['command -v'], { GEMINI_API_KEY: 'x' })).ok, true);
  fs.mkdirSync(path.join(home, '.gemini')); fs.writeFileSync(path.join(home, '.gemini', 'oauth_creds.json'), ''); assert.equal((await st('gemini', ['command -v'])).ok, true);
  assert.equal((await st('codex', ['command -v'])).ok, false); assert.equal((await st('codex', ['command -v', 'login status'])).ok, true);
  assert.deepEqual([(await st('opencode', ['command -v'])).ok, (await st('opencode', ['command -v'])).signedIn], [true, null]);
  fs.rmSync(home, { recursive: true });
});

const CHAT = path.join(__dirname, 'fake-structured.js'); const TERM = path.join(__dirname, 'fake-engine.js');
const eng = (label, x = {}) => ({ label, bin: 'node', paste: true, submitDelay: 100, ready: 'for shortcuts', automated: true, start: `node ${TERM}`, resume: `node ${TERM}`, flags: '', ...x });
let K, REPO, PID, b, t, next; const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const events = async () => (await K.api('GET', `/api/agents/${b.id}/chat`)).body.events;
test.before(async () => {
  REPO = makeRepo();
  const chat = { chat: 'claude', chatStart: `node ${CHAT} {flags}`, modelFlag: '--model' };
  K = await startServer({ env: { KEELFLEET_SWITCH_WAIT_MS: '1500' }, engines: { alpha: eng('Alpha', chat), beta: eng('Beta', chat), gamma: eng('Gamma'), ghost: eng('Ghost', { bin: 'not-a-real-cli-xyz', start: 'not-a-real-cli-xyz' }) } });
  PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'switch' }))).id;
  b = await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Builder', roleKey: 'developer', engine: 'alpha', mode: 'chat', model: 'alpha-large' }));
  await until(async () => (await events()).some((e) => /^echo: /.test(e.text || '')), 15000, 'started');
  b = await K.agent('Builder');
  t = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Orders route', agentId: b.id })); next = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Docs', agentId: b.id }));
  fs.writeFileSync(path.join(b.cwd, 'route.js'), '1'); for (const a of [['add', '-A'], ['commit', '-qm', 'add the route']]) execFileSync('git', a, { cwd: b.cwd, env: { ...process.env, ...GIT_ENV } });
  fs.writeFileSync(path.join(b.cwd, 'unfinished.js'), 'half');
  await ok(K.crew(b, { cmd: 'remember', text: 'Orders use cents' })); await ok(K.crew(b, { cmd: 'ask', text: 'Which port?' }));
});
test.after(() => K && K.stop());

test('B1, B6: a switch to an engine that is missing is refused, everywhere, and nothing changes', async () => {
  const list = (await ok(K.api('GET', '/api/engines'))).engines;
  assert.deepEqual([list.ghost.ok, list.ghost.why, list.beta.ok], [false, 'not installed', true]); assert.equal(list.shell, undefined);
  for (const [url, body] of [['edit', { engine: 'ghost', name: 'Changed' }], ['engine', { engine: 'ghost' }], ['model', { engine: 'ghost', model: '' }], ['role', { engine: 'ghost' }]]) {
    const r = await K.api('POST', `/api/agents/${b.id}/${url}`, body); assert.equal(r.status, 409, url); assert.match(r.body.error, /Ghost is not installed/);
  }
  assert.equal((await K.api('POST', `/api/projects/${PID}/engine`, { engine: 'ghost' })).status, 409);
  const a = await K.agent('Builder'); assert.deepEqual([a.engine, a.name, a.live], ['alpha', 'Builder', true]);
});

test('B1: only the human switches engines; an agent token is refused', async () => {
  const r = await fetch(`${K.U}/api/agents/${b.id}/edit`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-token': K.agentToken(b.id) }, body: JSON.stringify({ engine: 'beta' }) });
  assert.equal(r.status, 401);
});

test('B2, B3, B4, B5: the switch waits for the turn, then keeps tasks, branch and uncommitted work, with a handoff note as first message', async () => {
  await ok(K.api('POST', `/api/agents/${b.id}/send`, { text: '!run sleep 1; echo finished > turn.txt' }));
  await until(async () => (await K.agent('Builder')).working, 5000, 'working');
  await ok(K.api('POST', `/api/agents/${b.id}/edit`, { engine: 'beta' }));
  const mid = await K.agent('Builder'); assert.equal(mid.engine, 'alpha', 'not in the middle of a turn'); assert.equal(mid.switching.label, 'Beta');
  const a = await until(async () => { const x = await K.agent('Builder'); return x.engine === 'beta' && x.live && !x.switching ? x : null; }, 15000, 'moved');
  assert.ok(fs.existsSync(path.join(b.cwd, 'turn.txt')), 'the turn finished first');
  for (const k of ['id', 'name', 'roleKey', 'level', 'cwd', 'branch', 'slug']) assert.equal(a[k], b[k], k);
  assert.equal(a.modeNow, 'chat'); assert.equal(a.model, '', 'the old engine\'s model stays behind'); assert.notEqual(a.chatSession, b.chatSession);
  const tasks = (await K.state()).tasks; assert.deepEqual([t, next].map((x) => { const y = tasks.find((z) => z.id === x.id); return [y.agentId, y.status]; }), [[b.id, 'doing'], [b.id, 'todo']]);
  assert.equal(fs.readFileSync(path.join(b.cwd, 'unfinished.js'), 'utf8'), 'half'); assert.match(git(b.cwd, 'log', '--oneline'), /add the route/);
  const dir = path.join(REPO, '.keelfleet', 'handoffs'); const files = fs.readdirSync(dir); assert.equal(files.length, 1); assert.match(files[0], /^builder-\d{4}-/);
  const note = fs.readFileSync(path.join(dir, files[0]), 'utf8');
  for (const re of [new RegExp(`${t.id}: Orders route`), /Docs/, /add the route/, /unfinished\.js/, /Which port\?/, /Orders use cents/]) assert.match(note, re);
  for (const secret of [K.H, K.agentToken(b.id), b.chatSession]) assert.ok(!note.includes(secret), 'no token or session in it');
  await until(async () => (await events()).some((e) => e.role === 'keelfleet' && /HAND-OFF: you were moved from Alpha to Beta[^]*# Handoff/.test(e.text)), 10000, 'delivered');
  assert.ok((await K.state()).events.some((e) => e.text === 'Builder moved from Alpha to Beta by You'));
});

test('B2: a turn that does not end is interrupted', async () => {
  await ok(K.api('POST', `/api/agents/${b.id}/send`, { text: '!run sleep 12' })); await until(async () => (await K.agent('Builder')).working, 5000, 'working');
  await ok(K.api('POST', `/api/agents/${b.id}/engine`, { engine: 'alpha' }));
  await until(async () => { const x = await K.agent('Builder'); return x.engine === 'alpha' && x.live; }, 11000, 'moved without waiting for the sleep');
});

test('B3: a terminal engine gets the note too; a stopped agent gets it at its next start', async () => {
  await ok(K.api('POST', `/api/agents/${b.id}/stop`)); await until(async () => !(await K.agent('Builder')).live, 8000, 'stopped');
  await ok(K.api('POST', `/api/agents/${b.id}/edit`, { engine: 'gamma' })); const a = await K.agent('Builder');
  assert.deepEqual([a.engine, a.live, a.handoffNote], ['gamma', false, undefined]);
  await ok(K.api('POST', `/api/agents/${b.id}/start`)); await until(async () => { await K.answerPrompts(); return /HAND-OFF: you were moved from Alpha to Gamma.*Orders route/.test(K.log(b.id).replace(/\r?\n/g, ' ')); }, 25000, 'typed');
  assert.equal((await K.agent('Builder')).modeNow, 'terminal');
});
