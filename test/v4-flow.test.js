// End-to-end tests for the fixes from the v4 run (docs/cost.md), with fake CLIs and real git branches: the Captain's two
// models, reviews that read only what is new, two rounds at most, a lean design, QA on each slice, cost warnings, the
// Demo's packages, test runs left behind, and a finish summary without contradictions. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, git, until, TMP, GIT_ENV } = require('./harness'); const { lacks } = require('./can');

const DIR = fs.mkdtempSync(path.join(TMP, 'keelfleet-v4f-')); const ARGV = path.join(DIR, 'argv.jsonl');
const CLAUDE = { bin: 'node', chatStart: `node ${path.join(__dirname, 'fake-structured.js')} -p {flags}`, cliHelp: '--effort --strict-mcp-config --tools --settings --model --system-prompt' };
let K, PID, REPO, TOP; const T = {};
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const no = async (p, status, re) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };
const events = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events;
const heard = async (a) => (await events(a)).filter((e) => e.type === 'message' && e.role !== 'agent').map((e) => e.text);
const hears = (a, re) => until(async () => (await heard(a)).reverse().find((x) => re.test(x)), 20000, `${a.name} hears ${re}`);
const task = async (id) => (await K.state()).tasks.find((t) => t.id === id); const titled = async (t) => (await K.state()).tasks.find((x) => x.title === t && x.status !== 'cancelled');
const project = async (id = PID) => (await K.state()).projects.find((p) => p.id === id);
const logged = (re) => until(async () => (await K.state()).events.find((e) => re.test(e.text)), 12000, `log ${re}`);
const calm = () => until(async () => (await K.state()).agents.every((a) => !a.working && !a.queued && !a.starting), 25000, 'everyone calm');
const put = (a, files, msg = 'work') => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(a.cwd, f)), { recursive: true }); fs.writeFileSync(path.join(a.cwd, f), text); } for (const x of [['add', '-A'], ['commit', '-qm', msg]]) execFileSync('git', x, { cwd: a.cwd, env: { ...process.env, ...GIT_ENV } }); };
const starts = (name) => { try { return fs.readFileSync(ARGV, 'utf8').trim().split('\n').map(JSON.parse).filter((x) => x.cwd.endsWith(`/${name}`)).map((x) => x.argv.join(' ')); } catch { return []; } };
const give = (to, title, more = {}) => K.crew(T.Captain, { cmd: 'task.add', to, title, ...more });
const done = (a, text = 'built; tests pass', more = {}) => K.crew(a, { cmd: 'done', text, ...more });
const verdict = (a, t, text) => ok(K.crew(a, { cmd: 'comment', taskId: t.id, text }));
const lines = (n, f = (i) => `exports.v${i} = ${i};`) => `${Array.from({ length: n }, (_, i) => f(i)).join('\n')}\n`;

test.before(async () => {
  REPO = makeRepo(); K = await startServer({ engines: { claude: CLAUDE }, env: { FAKE_STRUCT_LOG: ARGV, KEELFLEET_CAPTAIN_STEPS: 'on', KEELFLEET_WAKE_MS: '200', KEELFLEET_CHECK_QUIET_MS: '60000', KEELFLEET_FRESH_WAIT_MS: '3000', KEELFLEET_DEMO_START_MS: '15000' } });
  PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'v4' }))).id;
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Architect', 'lead', 'lead'], ['Critic', 'reviewer', 'lead'], ['Builder', 'developer', 'member'], ['QA', 'qa', 'member']]) T[name] = await ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level }));
  await until(async () => (await K.state()).agents.every((a) => a.live), 30000, 'all up'); await calm(); for (const a of (await K.state()).agents) T[a.name] = a;
  TOP = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Expense tracker', agentId: T.Captain.id })); await calm();
  await ok(K.crew(T.Captain, { cmd: 'propose', text: 'Builder', plan: '1. design 2. slices', size: 'medium' })); const p = (await project()).teamPlans.at(-1); await ok(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: true })); await calm();
});
test.after(async () => { if (K) await K.stop(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('H6: the design task says what to leave out, and a skeleton that is too big is pointed out; nobody reviews it twice', async () => {
  await ok(give('Architect', 'Design it')); const t = await titled('Design it'); assert.equal(t.design, true); assert.match(t.detail, /contract, a table of who owns which files, and minimal stubs.*under 400 lines/);
  await no(give('Critic', 'Review the design'), 409, /reviews?.* same review twice/); await calm();
  put(T.Architect, { 'src/shared.js': lines(450) }); await ok(done(T.Architect)); const x = await until(async () => { const y = await task(t.id); return y.stage ? y : null; }, 10000, 'in review');
  assert.ok(x.comments.some((c) => /This skeleton has 450 lines in 1 file/.test(c.text)), JSON.stringify(x.comments)); assert.ok(!(x.checkers || []).some((c) => c.name === 'QA'), 'nothing to run yet');
  await ok(give('Builder', 'Small part')); await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done', confirm: true })); await calm();
});

test('H3: routine news reaches the Captain on sonnet, in a conversation of its own; crew think and you bring back opus', async () => {
  // The design is approved while another task is still open: news, nothing to decide.
  assert.match(starts('captain')[0], /--model opus/); await until(() => starts('captain').some((x) => /--model sonnet/.test(x)), 20000, 'on sonnet'); await calm();
  assert.match(await hears(T.Captain, /This is your conversation for routine steps/), /on sonnet[\s\S]*crew think[\s\S]*Expense tracker/); let cap = await K.agent('Captain'); assert.equal(cap.step, 'routine');
  await no(K.crew(T.Builder, { cmd: 'think', text: 'x' }), 403, /Only the Captain/); const n = starts('captain').length;
  await ok(K.crew(T.Captain, { cmd: 'think', text: 'the API needs another split' })); await until(() => starts('captain').length > n, 20000, 'changed over');
  assert.match(starts('captain').at(-1), /--resume .*--model opus|--model opus.*--resume/, 'the conversation that planned goes on'); await hears(T.Captain, /A routine step needs your planning: the API needs another split/); await calm();
  cap = await K.agent('Captain'); assert.notEqual(cap.step, 'routine'); assert.match((await ok(K.crew(T.Captain, { cmd: 'think', text: 'again' }))).message, /in it already/);
  await ok(K.api('PATCH', `/api/tasks/${(await titled('Small part')).id}`, { status: 'done', confirm: true })); await calm();
});

test('H2, H5: a large but harmless change gets the careful review on sonnet, without probes or mutation tests', async () => {
  await ok(give('Builder', 'Big list')); const t = await titled('Big list'); await calm(); put(T.Builder, { 'src/list.js': lines(700) }); await ok(done(T.Builder));
  const x = await until(async () => { const y = await task(t.id); return (y.checkers || []).length === 2 ? y : null; }, 10000, 'checked'); assert.deepEqual([x.risk.level, !!x.risk.hard], ['large', false]);
  const ask = await hears(T.Critic, new RegExp(`Please review task ${t.id}`)); assert.match(ask, /Checks: a normal review, because nothing in it needs probing/); assert.match(ask, /No probe scripts\. No mutation tests/); assert.match(ask, /\(1 file, 700 lines\)/);
  await calm(); assert.ok(!starts('critic').some((s) => /--model opus/.test(s)), 'size alone never means opus');
  await verdict(T.QA, t, 'PASS: npm test. No tests: src/list.js'); await verdict(T.Critic, t, 'PASS: read the diff; a normal review, nothing risky'); await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done', confirm: true })); await calm();
});

test('H1, H4: a second look reads only the fix; after two rounds it comes to the human with what is disputed', async () => {
  await ok(give('Builder', 'Login')); const t = await titled('Login'); await calm(); put(T.Builder, { 'src/auth/login.js': 'exports.ok = (p) => p === 1;\n' }); await ok(done(T.Builder));
  assert.match(await hears(T.Critic, new RegExp(`Please review task ${t.id}`)), /Checks: a normal review, because its risky parts were probed already \(auth by QA\)/); assert.match(await hears(T.QA, new RegExp(`Please test task ${t.id}`)), /Checks: a deep review, because the change is high-risk by its content: auth in src\/auth\/login\.js\. At most 1 probe script: one per risky area \(auth\)/); await until(() => starts('critic').some((s) => /--model opus/.test(s)), 20000, 'the Critic on opus'); await calm();
  for (const [round, what] of [[1, 'no hash'], [2, 'no salt']]) {
    const seen = (await task(t.id)).commit; await verdict(T.QA, t, 'PASS: ran it. No tests: src/auth/login.js'); await verdict(T.Critic, t, `FAIL: ${what}`); await ok(K.crew(T.Captain, { cmd: 'reject', taskId: t.id, text: what })); assert.equal((await task(t.id)).rounds, round); await calm();
    put(T.Builder, { [`src/fix${round}.js`]: `exports.f = ${round};\n` }); await ok(done(T.Builder));
    const again = await hears(T.Critic, new RegExp(`You reviewed this up to ${seen.slice(0, 10)}\\. Read only what changed since then, with git diff ${seen.slice(0, 12)}\\.\\.[0-9a-f]{12}`)); assert.match(again, new RegExp(`-- src/fix${round}\\.js \\(1 file, 1 lines\\)|\\(1 file, 1 lines\\)`)); await calm();
  }
  await verdict(T.QA, t, 'PASS: ran it. No tests: src/auth/login.js'); await verdict(T.Critic, t, 'FAIL: the salt is constant');
  const x = await until(async () => { const y = await task(t.id); return y.stage === 'human' ? y : null; }, 10000, 'not a third round: it comes to you'); assert.equal(x.status, 'review'); await no(K.crew(T.Captain, { cmd: 'reject', taskId: t.id, text: 'again' }), 403, /human/); assert.match(x.disputed.text, /Still disputed after 2 rounds of fixes\. Critic: the salt is constant Sent back before for: 1\. .*no hash 2\. .*no salt/);
  await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done', confirm: true })); await calm();
});

test('H8: QA tests a slice while the others build; its FAIL goes straight back, and the whole gets one short pass', async () => {
  await ok(give('Builder', 'Server part', { files: 'server/' })); await ok(give('Architect', 'Page part', { files: 'page/' })); await calm(); const a = await titled('Server part'); const b = await titled('Page part');
  put(T.Builder, { 'server/a.js': '1;\n' }); await ok(done(T.Builder)); assert.equal((await task(b.id)).status, 'doing', 'the Architect is still building');
  assert.match(await hears(T.QA, new RegExp(`Please test slice ${a.id}`)), /git checkout --detach [0-9a-f]{40}, not its branch, and go back with git switch keelfleet\/qa.*Test this slice only, not the whole app/); await verdict(T.QA, a, 'FAIL: it exits at once');
  assert.equal((await task(a.id)).status, 'doing', 'sent back without waiting for the rest'); await hears(T.Builder, /was sent back by QA: .*it exits at once/); await calm();
  put(T.Builder, { 'server/a.js': '2;\n' }); await ok(done(T.Builder)); await verdict(T.QA, a, 'PASS: it answers. No tests: server/a.js'); put(T.Architect, { 'page/i.html': 'hi\n' }); await ok(done(T.Architect)); await hears(T.QA, new RegExp(`Please test slice ${b.id}`));
  await no(K.crew(T.Captain, { cmd: 'integrate' }), 409, /QA is still testing/); await verdict(T.QA, b, 'PASS: it opens. No tests: none'); assert.match(await hears(T.Captain, /All slices are finished and tested/), /Run crew integrate/); await calm();
  assert.equal((await K.agent('Captain')).step, 'routine', 'J5: the integration is a routine step, on sonnet');
  await ok(K.crew(T.Captain, { cmd: 'integrate' })); const it = (await K.state()).tasks.find((t) => t.integration); await ok(done(T.Captain, 'all slices; npm test passes', { taskId: it.id }));
  const ask = await hears(T.QA, new RegExp(`Please test task ${it.id}`)); assert.match(ask, /You tested the slices already: this is one short pass over the whole app/); await verdict(T.QA, it, 'PASS: whole app once. No tests: server/a.js'); await ok(K.api('PATCH', `/api/tasks/${it.id}`, { status: 'done', confirm: true })); await calm();
});

test('H12: with nothing open for them, idle builders are not listed as waiting on the Captain', async () => {
  const s = await K.state(); const q = require('../lib/crew').computeCrew({ agents: s.agents.filter((a) => a.projectId === PID), tasks: s.tasks, prompts: s.prompts, now: Date.now() }).queue; assert.deepEqual(q.filter((x) => /has no task/.test(x.text)), []);
});

test('H7: a reviewer that costs far more than the builders comes up in Needs you once, with the reason', async () => {
  await ok(K.api('POST', `/api/agents/${T.Critic.id}/send`, { text: '!spend 9', track: false })); const w = await until(async () => ((await project()).costWarnings || []).find((x) => x.agentId === T.Critic.id), 15000, 'the warning');
  assert.deepEqual([w.status, w.kind], ['open', 'reviewer']); assert.match(w.text, /Critic has used \$\d+\.\d+, [\d.]+ times what a builder used on average/); assert.ok(w.reason.length > 10);
  await ok(K.api('POST', `/api/projects/${PID}/cost-warnings/${w.id}/dismiss`)); await ok(K.api('POST', `/api/agents/${T.Critic.id}/send`, { text: '!spend 9', track: false })); await calm();
  const l = (await project()).costWarnings.filter((x) => x.agentId === T.Critic.id); assert.deepEqual(l.map((x) => x.status), ['dismissed'], 'not again for this goal'); await no(K.api('POST', `/api/projects/${PID}/cost-warnings/nope/dismiss`), 404, /gone/);
});

test('H11: a test run left behind ends with the turn and is not listed; a server stays', { skip: lacks('ps') }, async () => {
  fs.writeFileSync(path.join(T.Builder.cwd, 'hang.test.js'), "require('node:test')('hangs', () => new Promise(() => setInterval(() => {}, 1000)));\n"); const pids = path.join(DIR, 'pids');
  await ok(K.api('POST', `/api/agents/${T.Builder.id}/send`, { text: `!run nohup env -u NODE_TEST_CONTEXT node --test hang.test.js > /dev/null 2>&1 & echo $! > ${pids}`, track: false })); const pid = await until(() => { try { return Number(fs.readFileSync(pids, 'utf8')); } catch { return 0; } }, 10000, 'it started');
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } }; await until(() => !alive(), 20000, 'the test run ended'); await logged(/Stopped what Builder's commands left running when its turn ended: .*--test hang\.test\.js/);
  assert.deepEqual((await project()).running, []); fs.rmSync(path.join(T.Builder.cwd, 'hang.test.js'));
});

test('H9: what the human reads after the merge describes the final state, with no "not in main yet"', async () => {
  for (const x of (await K.state()).tasks.filter((t) => !t.top && !['done', 'cancelled'].includes(t.status))) await ok(K.api('PATCH', `/api/tasks/${x.id}`, { status: 'done', confirm: true })); await calm();
  await ok(done(T.Captain, 'The expense tracker works. It is NOT in main yet: this approval needs to merge it. 168 tests pass.', { taskId: TOP.id, tests: '168 pass', run: 'npm start', open: 'none' })); await until(async () => (await task(TOP.id)).stage === 'human', 10000, 'waits for you');
  await ok(K.api('PATCH', `/api/tasks/${TOP.id}`, { status: 'done', confirm: true }));
  const m = await until(async () => (await K.state()).merges.find((x) => x.kind === 'final' && x.status === 'open'), 10000, 'the merge'); await ok(K.api('POST', `/api/merges/${m.id}/approve`)); await until(async () => (await task(TOP.id)).status === 'done', 15000, 'finished');
  const said = (await until(async () => (await events(T.Captain)).find((e) => e.type === 'message' && /Merged into main/.test(e.text)), 10000, 'the summary')).text; assert.match(said, /The expense tracker works/); assert.match(said, /168 tests pass/);
  assert.match(said, new RegExp(`main is now at ${git(REPO, 'rev-parse', '--short=7', 'main')}`)); assert.doesNotMatch(said, /NOT in main|needs to merge/); assert.doesNotMatch((await task(TOP.id)).summary, /NOT in main|needs to merge/);
  assert.ok(((await project()).costWarnings || []).every((x) => x.status !== 'open'), 'the goal is over: no open cost warnings');
});

test('H10: the Demo asks once to install what the lockfile names, then keeps it; another lockfile is asked about again', async () => {
  const repo = makeRepo(); const lock = { name: 'shop', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'shop', version: '1.0.0', dependencies: { dep: 'file:dep' } }, dep: { version: '1.0.0' }, 'node_modules/dep': { resolved: 'dep', link: true } } };
  const w = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); }; const commit = () => { git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'app'); };
  w('package.json', JSON.stringify({ name: 'shop', version: '1.0.0', dependencies: { dep: 'file:dep' } })); w('package-lock.json', JSON.stringify(lock)); w('dep/package.json', '{"name":"dep","version":"1.0.0"}'); w('dep/index.js', 'module.exports = "dep ok";\n'); w('.gitignore', 'node_modules\n');
  w('app.js', "const said = require('dep'); require('http').createServer((q, s) => s.end(said)).listen(process.env.PORT);\n"); commit(); const id = (await ok(K.api('POST', '/api/projects', { path: repo, name: 'shop' }))).id;
  const demo = (want) => until(async () => { const d = (await project(id)).demo; if (d && d.status === 'failed' && want !== 'failed') throw new Error(`${d.error} ${d.output}`); return d && d.status === want ? d : null; }, 60000, `demo ${want}`); const url = `/api/projects/${id}/demo`;
  await ok(K.api('POST', url, { command: 'node app.js' })); const card = await demo('approval'); assert.deepEqual([card.install.file, card.install.command, card.reasons], ['package-lock.json', 'npm ci', []]); assert.ok(!fs.existsSync(path.join(repo, '.keelfleet/tmp/.demo/node_modules')), 'nothing installed before you say so');
  await ok(K.api('POST', `${url}/approve`)); const d = await demo('running'); assert.equal(await (await fetch(d.url)).text(), 'dep ok'); await ok(K.api('POST', `${url}/stop`));
  await ok(K.api('POST', url, { command: 'node app.js' })); await demo('running'); await ok(K.api('POST', `${url}/stop`)); assert.equal((await K.state()).events.filter((e) => /Demo needs to install/.test(e.text)).length, 1, 'asked once');
  // S07: what is in other folders is never used, whatever npm wrote there: an agent can change it.
  lock.packages = { '': { name: 'shop', version: '1.0.0', dependencies: { dep: '1.0.0' } }, 'node_modules/dep': { version: '1.0.0', resolved: 'https://registry.npmjs.org/dep/-/dep-1.0.0.tgz', integrity: 'sha512-x' } }; w('package-lock.json', JSON.stringify(lock)); w('package.json', JSON.stringify({ name: 'shop', version: '1.0.0', dependencies: { dep: '1.0.0' } })); commit();
  w('node_modules/dep/index.js', 'module.exports = "from the project";\n'); w('node_modules/.package-lock.json', JSON.stringify({ packages: { 'node_modules/dep': lock.packages['node_modules/dep'] } }));
  await ok(K.api('POST', url, { command: 'node app.js' })); await demo('approval'); await ok(K.api('POST', `${url}/stop`)); assert.ok(fs.existsSync(path.join(repo, 'node_modules/dep/index.js')), 'that folder is left alone');
});
