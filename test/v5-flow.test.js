// End-to-end tests for the fixes from the v5 run (docs/cost.md), with fake CLIs and real git branches. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, until, TMP, GIT_ENV } = require('./harness');

const DIR = fs.mkdtempSync(path.join(TMP, 'keelfleet-v5f-')); const ARGV = path.join(DIR, 'argv.jsonl'); const ASKED = path.join(DIR, 'ask.jsonl');
const CLAUDE = { bin: 'node', chatStart: `node ${path.join(__dirname, 'fake-structured.js')} -p {flags}`, cliHelp: '--effort --strict-mcp-config --tools --settings --model --system-prompt', ask: `node ${path.join(__dirname, 'fake-ask.js')} {flags}`, askNeeds: [] };
let K, PID, REPO; const T = {};
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const no = async (p, status, re) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };
const events = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events;
const heard = async (a) => (await events(a)).filter((e) => e.type === 'message' && e.role !== 'agent').map((e) => e.text);
const hears = (a, re) => until(async () => (await heard(a)).reverse().find((x) => re.test(x)), 20000, `${a.name} hears ${re}`);
const titled = async (t) => (await K.state()).tasks.find((x) => x.title === t && x.status !== 'cancelled'); const task = async (id) => (await K.state()).tasks.find((t) => t.id === id);
const calm = () => until(async () => (await K.state()).agents.every((a) => !a.working && !a.queued && !a.starting), 25000, 'everyone calm');
const put = (a, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(a.cwd, f)), { recursive: true }); fs.writeFileSync(path.join(a.cwd, f), text); } for (const x of [['add', '-A'], ['commit', '-qm', 'work']]) execFileSync('git', x, { cwd: a.cwd, env: { ...process.env, ...GIT_ENV } }); };
const give = (to, title, more = {}) => ok(K.crew(T.Captain, { cmd: 'task.add', to, title, ...more })); const done = (a, text = 'built; tests pass', more = {}) => ok(K.crew(a, { cmd: 'done', text, ...more }));
const say = (a, text) => ok(K.crew(a, { cmd: 'comment', ...text }));
// The agent runs something by itself, not because you wrote to it. Returns how its request ended.
const ask = async (a, command) => {
  const n = (await events(a)).filter((e) => e.type === 'permission_request').length; await calm();
  fs.writeFileSync(path.join(DIR, 'tmp'), `!perm ${command}`); fs.renameSync(path.join(DIR, 'tmp'), path.join(DIR, a.slug));
  return until(async () => { const l = (await events(a)).filter((e) => e.type === 'permission_request'); return l.length > n && l.at(-1).status !== 'open' ? l.at(-1) : null; }, 15000, `an answer to ${command}`);
};
const scratch = (a, f, text) => { const d = path.join(REPO, '.keelfleet/tmp', a.slug); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, f), text); };

test.before(async () => {
  REPO = makeRepo(); K = await startServer({ engines: { claude: CLAUDE }, env: { FAKE_STRUCT_LOG: ARGV, FAKE_ASK_LOG: ASKED, FAKE_NEXT_DIR: DIR, KEELFLEET_WAKE_MS: '200', KEELFLEET_CHECK_QUIET_MS: '60000', KEELFLEET_FRESH_WAIT_MS: '3000' } });
  PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'v5' }))).id;
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Architect', 'lead', 'lead'], ['Critic', 'reviewer', 'lead'], ['Builder', 'developer', 'member'], ['QA', 'qa', 'member']]) T[name] = await ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level }));
  await until(async () => (await K.state()).agents.every((a) => a.live), 30000, 'all up'); await calm(); for (const a of (await K.state()).agents) T[a.name] = a;
  await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Expense tracker', agentId: T.Captain.id })); await calm();
  await ok(K.crew(T.Captain, { cmd: 'propose', text: 'Builder', plan: '1. design 2. slices', size: 'medium' })); const p = (await K.state()).projects.find((x) => x.id === PID).teamPlans.at(-1); await ok(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: true })); await calm();
});
test.after(async () => { if (K) await K.stop(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('I3: a Critic or QA with no review and no task may read, but runs nothing, and the Captain hears it', async () => {
  const r = await ask(T.Critic, 'node $KEELFLEET_SCRATCH/probe.mjs'); assert.deepEqual([r.answer, r.auto], ['Denied', true]); assert.match(r.by, /no review or task/); assert.match(await hears(T.Captain, /Critic started checking something nobody asked/), /give it a task/);
  assert.equal((await ask(T.Critic, 'git log --oneline -1')).answer, 'Allowed'); assert.equal((await ask(T.QA, 'npm ci')).answer, 'Denied'); assert.equal((await K.state()).prompts.length, 0, 'nothing reached you'); await calm();
});

test('I1: the design gets one light review, by the Critic on sonnet: no QA, no installs, no scripts, no Captain, not you', async () => {
  await give('Architect', 'Design it'); await calm(); put(T.Architect, { 'docs/design.md': '# Contract\n', 'package.json': '{}\n', 'src/auth.js': 'exports.login = null;\n' }); await done(T.Architect);
  const t = await until(async () => { const x = await titled('Design it'); return x.stage === 'reviewer' ? x : null; }, 10000, 'with the Critic'); assert.equal(t.risk.level, 'high'); assert.equal(t.reviewerId, T.Critic.id); assert.deepEqual(t.checkers || [], []);
  const text = await hears(T.Critic, new RegExp(`finished task ${t.id}`)); assert.match(text, /This is a design review.*contract and who owns which files/); assert.doesNotMatch(text, /Risk:|deep review/); await calm();
  for (const c of ['npm ci', 'node $KEELFLEET_SCRATCH/probe.mjs']) { const r = await ask(T.Critic, c); assert.equal(r.answer, 'Denied', c); assert.match(r.by, /design review only reads/); }
  assert.equal((await ask(T.Critic, 'cat docs/design.md README.md')).answer, 'Allowed'); assert.ok(!(await heard(T.QA)).some((x) => x.includes(t.id)), 'QA was not asked'); await no(K.crew(T.QA, { cmd: 'comment', taskId: t.id, text: 'PASS: fine' }), 409, /not asked to review/);
  await ok(K.crew(T.Critic, { cmd: 'approve', taskId: t.id })); assert.equal((await task(t.id)).status, 'done'); const argv = fs.readFileSync(ARGV, 'utf8').split('\n').filter((l) => /worktrees\/critic/.test(l)); assert.ok(argv.length && argv.every((l) => !/"opus"/.test(l.replace(/'/g, '"')))); await calm();
});

test('I2: QA tests a slice against what it had to do; probes stop at the limit, are counted, and each area is probed once', async () => {
  await give('Builder', 'CSV part', { files: 'src/', detail: 'Import rejects a bad date.' }); await give('Architect', 'Page part', { files: 'page/' }); await calm(); const a = await titled('CSV part');
  put(T.Builder, { 'src/csv.js': 'exports.x = 1;\n' }); await done(T.Builder); const text = await hears(T.QA, new RegExp(`Please test slice ${a.id}`)); assert.match(text, /Test it against what it had to do: Import rejects a bad date\.\s+Test this slice only/); assert.match(text, /At most 1 probe script: one per risky area \(CSV\)/); await calm();
  scratch(T.QA, 'one.js', 'console.log(1)\n'); scratch(T.QA, 'two.js', 'console.log(2)\n'); assert.equal((await ask(T.QA, 'node $KEELFLEET_SCRATCH/one.js')).answer, 'Allowed'); assert.equal((await ask(T.QA, 'node $KEELFLEET_SCRATCH/one.js')).answer, 'Allowed', 'the same one again');
  const r = await ask(T.QA, 'node $KEELFLEET_SCRATCH/two.js'); assert.equal(r.answer, 'Denied'); assert.match(r.by, /limit on probe scripts/); assert.ok((await heard(T.QA)).length);
  await say(T.QA, { taskId: a.id, text: 'PASS: npm test. No tests: src/csv.js. Probes: 1' }); assert.equal((await task(a.id)).comments.at(-1).probes, 1); assert.match((await ok(K.crew(T.Builder, { cmd: 'comments', taskId: a.id }))).message, /\[probe scripts run: 1\]/); await calm();
  put(T.Architect, { 'page/i.html': 'hi\n' }); await done(T.Architect); const b = await titled('Page part'); await hears(T.QA, new RegExp(`Please test slice ${b.id}`)); await say(T.QA, { taskId: b.id, text: 'PASS: it opens. No tests: none. Probes: 0' }); await calm();
  await ok(K.crew(T.Captain, { cmd: 'integrate' })); const it = (await K.state()).tasks.find((t) => t.integration); await done(T.Captain, 'all; npm test passes', { taskId: it.id });
  const whole = await hears(T.QA, new RegExp(`Please test task ${it.id}`)); assert.match(whole, /one short pass over the whole app/); assert.doesNotMatch(whole, /risky area \([^)]*CSV/, 'CSV was probed with its slice'); assert.ok((await task(it.id)).files.includes('docs/design.md'), 'the skeleton is in the review of the whole'); await calm();
});

test('I4, I5: a crew message goes through at once; a script in question travels with the request, and the Captain decides', async () => {
  const r = await ask(T.Builder, 'crew note "~/.keelfleet/token, $5 and rm -rf are only words here"'); assert.deepEqual([r.answer, r.auto], ['Allowed', true]);
  scratch(T.Critic, 'probe.mjs', "import { execFile } from 'node:child_process';\nexecFile('ls', ['-a']); // looks around\n"); const it = (await K.state()).tasks.find((t) => t.integration); assert.ok(it.checkers.some((c) => c.name === 'Critic' && !c.done));
  await hears(T.Critic, new RegExp(`Please review task ${it.id}`)); await calm();
  await ok(K.api('POST', `/api/agents/${T.Critic.id}/send`, { text: '!perm node $KEELFLEET_SCRATCH/probe.mjs ../architect', track: false })); // you sent it, so no limit applies: this is about who answers
  const q = await until(() => { try { return fs.readFileSync(ASKED, 'utf8').trim().split('\n').map(JSON.parse).find((x) => /probe\.mjs/.test(x.text)); } catch { return null; } }, 15000, 'the question');
  assert.match(q.text, /It was asked to check: Integrate/); assert.match(q.text, /execFile\('ls', \['-a'\]\); \/\/ looks around/); assert.match(q.text, /Keelfleet's check: it starts other programs/);
  const p = await until(async () => (await events(T.Critic)).find((x) => x.type === 'permission_request' && /probe\.mjs \.\./.test(x.title) && x.status === 'answered'), 10000, 'answered'); assert.deepEqual([p.answer, p.by], ['Allowed', 'Captain']);
});
