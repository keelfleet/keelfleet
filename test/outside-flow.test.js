// The outside final review (KF-F02 to KF-F11, R-NPM), end to end: a server per test, fake CLIs, real git branches.
// Every secret here is made up. raw() sends a request as it is; api() adds what the page sends along (harness.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { makeRepo, git, until } = require('./harness');
const { open, ok, saved, tmp, claude } = require('./review-kit');

const TOKEN = `ghp_${'a1B2'.repeat(9)}`; const NT = ': it opens. No tests: auth/login.js, auth/more.js. Probes: 2'; const HALF = 'a1B2a1B2'; const QUIET = { KEELFLEET_FRESH_WAIT_MS: '200', KEELFLEET_CAPTAIN_STEPS: 'off' };
const refused = async (p, status, re) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); return r.body; };
const RISKY = 'const crypto = require("crypto");\nmodule.exports = (p) => crypto.createHmac("sha256", "k").update(p);\n';
const filesIn = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name === 'home' || e.name === 'claude-home' ? [] : e.isDirectory() ? filesIn(path.join(d, e.name)) : e.isFile() ? [path.join(d, e.name)] : []));

test('KF-F03: a review names one commit in full; only a verdict on that commit counts, and new commits start the review again', async (t) => {
  const { K, T, PID, REPO, said, work, task } = await open(t, { team: { Cap: 'manager', Dev: 'developer', Crit: 'reviewer', Qa: 'qa' }, env: QUIET });
  const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Sign in', agentId: T.Dev.id })); work(T.Dev, 'auth/login.js', RISKY); const first = git(T.Dev.cwd, 'rev-parse', 'HEAD'); const base = git(REPO, 'rev-parse', 'main'); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built; tests pass' }));
  const cap = (c, more = {}) => K.crew(T.Cap, { cmd: c, taskId: x.id, exactly: true, ...more }); const say = (a, text) => K.crew(a, { cmd: 'comment', taskId: x.id, text, exactly: true }); const hears = (a, c) => until(async () => (await said(a)).find((m) => m.includes(x.id) && m.includes(c)), 15000, `${a.name} hears ${c.slice(0, 8)}`);
  for (const a of [T.Crit, T.Qa]) { const m = await hears(a, first); assert.match(m, new RegExp(`Commit under review: ${first} \\(its base: ${base}\\)`)); assert.match(m, new RegExp(`git checkout --detach ${first}`)); assert.ok(!/git merge|\.\.\.keelfleet\//.test(m), m); }
  await refused(cap('approve'), 400, /name the commit you checked/); await refused(cap('approve', { commit: base }), 409, /the commit under review is/); await refused(say(T.Qa, `PASS${NT}`), 400, /name the commit/); await refused(say(T.Qa, `PASS ${'ab'.repeat(20)}${NT}`), 409, /Look at that one/); assert.equal((await task(x.id)).status, 'review');
  work(T.Dev, 'auth/more.js', RISKY); const second = git(T.Dev.cwd, 'rev-parse', 'HEAD'); await refused(say(T.Qa, `PASS ${first.slice(0, 12)}${NT}`), 409, /made new commits/); assert.ok(!(await task(x.id)).comments.some((c) => c.verdict === 'pass'), 'nothing counts for the old one');
  for (const a of [T.Crit, T.Qa]) await hears(a, second); await refused(cap('approve', { commit: first }), 409, /the commit under review is/); await ok(say(T.Qa, `PASS ${second}${NT}`)); const seen = (await task(x.id)).comments.at(-1); assert.equal(seen.commit, second); await ok(say(T.Crit, `PASS ${second.slice(0, 12)}${NT}`));
  await ok(cap('approve', { commit: second.slice(0, 12) })); assert.ok((await task(x.id)).approvals.length || (await task(x.id)).status !== 'review');
});

test('KF-F04: what a CLI prints as it fails is blanked before it is kept, shown or copied, also when a key comes in two pieces', async (t) => {
  const { K, PID, add } = await open(t, {}); const bad = path.join(tmp('kf-bad-'), 'bad.js');
  fs.writeFileSync(bad, `process.stderr.write('refused: ${TOKEN.slice(0, 15)}'); setTimeout(() => { process.stderr.write('${TOKEN.slice(15)} is not valid\\n'); setTimeout(() => process.exit(3), 50); }, 60);\n`);
  const eng = JSON.parse(fs.readFileSync(path.join(K.DATA, 'engines.json'), 'utf8')); eng.broken = { label: 'Broken', bin: 'node', chat: 'claude', chatStart: `node ${bad}`, chatNeeds: [], cliHelp: 'x', start: `node ${bad}`, resume: `node ${bad}`, flags: '', automated: true }; await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Sound', roleKey: 'developer', engine: 'claude' }));
  await K.stop(); fs.writeFileSync(path.join(K.DATA, 'engines.json'), JSON.stringify(eng)); const again = await require('./harness').startServer({ data: K.DATA, engines: { claude: claude(), broken: eng.broken } }); t.after(() => again.stop()); void add;
  const a = await ok(again.api('POST', '/api/agents', { projectId: PID, name: 'Bad', roleKey: 'developer', engine: 'broken', mode: 'chat' })); const got = await until(async () => { const y = await again.agent('Bad'); return y && (y.lastError || y.chatFallback) ? y : null; }, 20000, 'it fails');
  assert.match(JSON.stringify([got.lastError, got.chatFallback]), /masked GitHub token/); const state = JSON.stringify(await again.state()); const chat = JSON.stringify((await again.api('GET', `/api/agents/${a.id}/chat`)).body); await again.stop(); for (const [what, text] of [['the dashboard', state], ['the chat', chat]]) assert.ok(!text.includes(HALF), what);
  for (const f of filesIn(again.DATA).filter((y) => !y.endsWith('engines.json'))) assert.ok(!fs.readFileSync(f, 'utf8').includes(HALF), path.relative(again.DATA, f));
});
test('KF-F04: what an older version or a backup kept is blanked on the way out and with the next save', async (t) => {
  const said = `refused: ${TOKEN}`; const data = saved({ agents: [{ id: 'dd', name: 'Dev', roleKey: 'developer', level: 'member', lastError: said, chatFallback: { why: said, at: 1 }, limitHit: { text: said } }], tasks: [], extra: { merges: [{ id: 'm1', projectId: 'aa', agentId: 'dd', status: 'declined', error: said, createdAt: 1 }] } });
  const { K } = await open(t, { data }); const s = await K.state(); assert.match(s.agents[0].lastError, /^refused: \[masked/); assert.ok(!JSON.stringify(s).includes(HALF)); await ok(K.api('POST', '/api/tasks', { projectId: 'aa', title: 'x', agentId: 'dd' }));
  await until(() => !fs.readFileSync(path.join(data, 'state.json'), 'utf8').includes(HALF), 5000, 'the next save');
});

test('KF-F06: who decides on a script sees it without its secrets, and never a file a link leads to', async (t) => {
  const log = path.join(tmp('kf-ask-'), 'ask.jsonl'); const home = fs.realpathSync(tmp('kf-home-')); fs.writeFileSync(path.join(home, 'notes.js'), '// MARK-home\n');
  const { K, T, REPO, work } = await open(t, { team: { Cap: 'manager', Dev: 'developer', Other: 'developer' }, env: { ...QUIET, FAKE_ASK_LOG: log, HOME: home }, engines: { claude: { ...claude(), ask: `node ${path.join(__dirname, 'fake-ask.js')} {flags}`, askNeeds: [] } } });
  work(T.Dev, 'probe.mjs', `import { execFile } from 'node:child_process'; // SEEN6\nconst key = '${TOKEN}'; execFile('ls', []);\n`); work(T.Other, 'theirs.mjs', '// MARK-sibling\n'); fs.symlinkSync(path.join(home, 'notes.js'), path.join(T.Dev.cwd, 'away.mjs')); fs.symlinkSync(home, path.join(T.Dev.cwd, 'dir'));
  for (const c of ['node probe.mjs', 'node away.mjs', 'node dir/notes.js', `node ${T.Other.cwd}/theirs.mjs`]) { await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: `!perm ${c} # k`, track: false })); await until(async () => (await K.api('GET', `/api/agents/${T.Dev.id}/chat`)).body.events.some((e) => e.type === 'permission_request' && String(e.title).includes(c)), 15000, c); }
  await until(() => fs.existsSync(log) && /SEEN6/.test(fs.readFileSync(log, 'utf8')), 15000, 'the question'); await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: 'hello', track: false })); const asked = fs.readFileSync(log, 'utf8'); const all = asked + JSON.stringify(await K.state());
  assert.match(asked, /masked GitHub token/); for (const no of [HALF, 'MARK-home', 'MARK-sibling']) assert.ok(!all.includes(no), no); void REPO;
});

test('KF-F08: an agent gets the Keelfleet variables the server made for it, and none that only look like them', async (t) => {
  const { K, T } = await open(t, { team: { Dev: 'developer' }, env: { KEELFLEET_CUSTOM_SECRET: 'MARK-custom', KEELFLEET_DB_PASSWORD: 'MARK-db', KEELFLEET_AGENT_TOKEN: 'MARK-shell', OPENAI_API_KEY: 'MARK-model', ANTHROPIC_API_KEY: 'MARK-model', KEELFLEET_AGENT_ENV: 'FAKE_STRUCT_LOG KEELFLEET_CUSTOM_SECRET' } });
  await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: `!run env > ${T.Dev.cwd}/env.txt`, track: false })); const env = await until(() => { try { return fs.readFileSync(path.join(T.Dev.cwd, 'env.txt'), 'utf8') || null; } catch { return null; } }, 15000, 'its variables');
  assert.ok(!/MARK-/.test(env), env.split('\n').filter((l) => /MARK-/.test(l)).join()); assert.match(env, /^KEELFLEET_AGENT_TOKEN=\S{16,}$/m);
  await K.stop(); for (const f of filesIn(K.DATA)) assert.ok(!fs.readFileSync(f, 'utf8').includes('MARK-'), `${path.relative(K.DATA, f)} (SECURITY.md: no key from your shell in a file of Keelfleet)`);
});

test('KF-F10: sustained traffic from one agent is refused with a reason and a time, nothing piles up, and its teammate goes on', async (t) => {
  const { K, T, PID, task } = await open(t, { team: { Cap: 'manager', Dev: 'developer', Two: 'developer' }, env: QUIET }); const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'A page', agentId: T.Dev.id })); const two = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Another', agentId: T.Two.id }));
  const asks = []; for (let i = 0; i < 14; i++) asks.push(await K.crew(T.Dev, { cmd: 'ask', text: `Question ${i}?` })); assert.equal(asks.filter((r) => r.status === 200).length, 10); assert.match(asks.at(-1).body.error, /10 questions of yours wait/); await ok(K.crew(T.Two, { cmd: 'ask', text: 'And mine?' }));
  const all = []; for (let i = 0; i < 400; i += 20) all.push(...await Promise.all(Array.from({ length: 20 }, (_, j) => K.crew(T.Dev, { cmd: i % 40 ? 'note' : 'comment', taskId: x.id, text: `Line ${i + j} ${'x'.repeat(500)}` }))));
  const taken = all.filter((r) => r.status === 200).length; assert.ok(taken > 50 && taken < 150, `${taken} of 400`); const no = all.filter((r) => r.status === 429); assert.ok(no.length > 200); assert.match(no.at(-1).body.error, /too often.*Nothing was saved/); assert.ok((await task(x.id)).comments.length <= 100);
  await ok(K.crew(T.Two, { cmd: 'comment', taskId: two.id, text: 'still here' })); await ok(K.crew(T.Two, { cmd: 'done', taskId: two.id, text: 'nothing to build' })); assert.ok((await K.state()).questions.length <= 11); assert.ok(fs.statSync(path.join(K.DATA, 'state.json')).size < 1e6);
});

test('KF-F11: every approval says what it is for: without it, or with an old one, nothing is approved', async (t) => {
  const { K, T, PID, REPO, work, task } = await open(t, { team: { Dev: 'developer' }, env: QUIET }); const made = async (title, f) => { const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title, agentId: T.Dev.id })); work(T.Dev, f); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built' })); return until(async () => { const y = await task(x.id); return y.status === 'review' && y.stage === 'human' ? y : null; }, 15000, `${title} waits for you`); };
  const done = (x, more) => K.raw('PATCH', `/api/tasks/${x.id}`, { status: 'done', ...more }); let x = await made('One', 'one.js'); assert.ok(x.sig); await refused(done(x), 409, /doesn't say what it is for/); for (const sig of ['', null, 'x', `${x.sig}0`]) await refused(done(x, { sig }), 409, /.../); assert.equal((await task(x.id)).status, 'review');
  const old = x.sig; await ok(K.api('PATCH', `/api/tasks/${x.id}`, { status: 'doing' })); work(T.Dev, 'more.js'); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built again' })); x = await until(async () => { const y = await task(x.id); return y.status === 'review' && y.stage === 'human' ? y : null; }, 15000, 'it waits again');
  await refused(done(x, { sig: old }), 409, /changed while you looked/); const all = (body) => K.raw('POST', `/api/projects/${PID}/approve-all`, body); await refused(all({}), 409, /Nothing was approved/); await refused(all({ ids: [x.id], sigs: { [x.id]: old } }), 409, /Nothing was approved/); assert.equal((await task(x.id)).status, 'review'); await ok(all({ ids: [x.id], sigs: { [x.id]: x.sig } })); assert.equal((await task(x.id)).status, 'done');
  const merge = (body) => K.raw('POST', `/api/agents/${T.Dev.id}/merge`, body); const tip = git(T.Dev.cwd, 'rev-parse', 'HEAD'); await refused(merge({}), 409, /doesn't say which commit/); await refused(merge({ tip: git(REPO, 'rev-parse', 'main') }), 409, /new commits/); assert.ok(!fs.existsSync(path.join(REPO, 'one.js'))); await ok(merge({ tip })); assert.ok(fs.existsSync(path.join(REPO, 'one.js')));
});
test('KF-F11: a demo that waits for your OK starts only for the one you saw', async (t) => {
  const { K, T, PID, proj } = await open(t, { team: { Cap: 'manager' }, env: QUIET }); await ok(K.api('POST', `/api/projects/${PID}/demo`, { ask: true })); await ok(K.crew(T.Cap, { cmd: 'demo', text: 'rm -rf ../none-1; node first.js' })); const d = (await proj()).demo; assert.equal(d.status, 'approval');
  const go = (body) => K.raw('POST', `/api/projects/${PID}/demo/approve`, body); for (const body of [{}, undefined, { at: d.at - 1 }, { at: String(d.at) }]) await refused(go(body), 409, /changed since you looked/); assert.equal((await proj()).demo.status, 'approval'); await ok(go({ at: d.at })); await ok(K.api('POST', `/api/projects/${PID}/demo/stop`, {}));
});
test('KF-F11: a merge card can\'t be approved without what is on it', async (t) => {
  const { K, T, PID, REPO, work, task } = await open(t, { team: { Cap: 'manager', Dev: 'developer' }, env: QUIET }); const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One', agentId: T.Dev.id })); work(T.Dev, 'a.js'); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built' })); await until(async () => (await task(x.id)).stage !== 'checks', 10000, 'routed'); await ok(K.api('PATCH', `/api/tasks/${x.id}`, { status: 'done' })); await ok(K.crew(T.Cap, { cmd: 'merge', taskId: x.id }));
  const m = await until(async () => (await K.state()).merges.find((y) => y.status === 'open'), 10000, 'the card'); const shown = m.sig || m.tip; const go = (body) => K.raw('POST', `/api/merges/${m.id}/approve`, body); assert.ok(shown); await refused(go({}), 409, /Look at it again/); await refused(go({ sig: 'old' }), 409, /Look at it again/); assert.ok(!fs.existsSync(path.join(REPO, 'a.js'))); await ok(go({ sig: shown })); assert.ok(fs.existsSync(path.join(REPO, 'a.js')));
});

test('R-NPM: an install an agent needs comes to you as a permission request; a question that hands you the job is turned back', async (t) => {
  const { K, T } = await open(t, { team: { Cap: 'manager', Dev: 'developer' }, env: QUIET }); await refused(K.crew(T.Dev, { cmd: 'ask', text: 'I can\'t install packages. Could you run `npm install` in the project folder and tell me when it is done?' }), 409, /Run npm install yourself: Keelfleet turns it into a permission request/); assert.equal((await K.state()).questions.length, 0);
  await ok(K.crew(T.Dev, { cmd: 'ask', text: 'May the app depend on better-sqlite3?' })); await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: '!perm npm install', track: false })); const p = await until(async () => (await K.state()).prompts.find((x) => x.status === 'open'), 15000, 'the request'); assert.equal(p.routedTo, 'human', 'to you'); assert.match(p.command, /npm install/); await ok(K.api('POST', `/api/prompts/${p.id}/answer`, { option: 'deny' }));
});
