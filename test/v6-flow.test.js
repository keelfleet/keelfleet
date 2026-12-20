// End-to-end tests for the fixes from the v6 run and the security pass (J1-J5, K1-K5), with fake CLIs and real git branches. Run: npm test
// Every key here is made up, and put together from pieces so that no scanner takes it for a real one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, until, TMP, GIT_ENV } = require('./harness');

const DIR = fs.mkdtempSync(path.join(TMP, 'keelfleet-v6f-')); const ARGV = path.join(DIR, 'argv.jsonl'); const HOME = path.join(DIR, 'home'); const BROWSER = path.join(DIR, 'browser'); const BIN = path.join(DIR, 'gitleaks');
const CLAUDE = { bin: 'node', chatStart: `node ${path.join(__dirname, 'fake-structured.js')} -p {flags}`, cliHelp: '--effort --strict-mcp-config --tools --settings --model --system-prompt' };
const GITHUB = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('');
let K, PID, REPO; const T = {};
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const no = async (p, status, re) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };
const events = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events;
const heard = async (a) => (await events(a)).filter((e) => e.type === 'message' && e.role !== 'agent').map((e) => e.text);
const hears = (a, re) => until(async () => (await heard(a)).reverse().find((x) => re.test(x)), 20000, `${a.name} hears ${re}`);
const tasks = async () => (await K.state()).tasks; const titled = async (t) => (await tasks()).find((x) => x.title === t && x.status !== 'cancelled'); const task = async (id) => (await tasks()).find((t) => t.id === id);
const calm = () => until(async () => (await K.state()).agents.every((a) => !a.working && !a.queued && !a.starting), 25000, 'everyone calm');
const put = (a, files) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(a.cwd, f)), { recursive: true }); fs.writeFileSync(path.join(a.cwd, f), text); } for (const x of [['add', '-A'], ['commit', '-qm', 'work']]) execFileSync('git', x, { cwd: a.cwd, env: { ...process.env, ...GIT_ENV } }); };
const give = (to, title, more = {}) => ok(K.crew(T.Captain, { cmd: 'task.add', to, title, ...more })); const done = (a, text = 'built; tests pass', more = {}) => ok(K.crew(a, { cmd: 'done', text, ...more }));
const ask = async (a, command) => { // the agent does it by itself
  const n = (await events(a)).filter((e) => e.type === 'permission_request').length; await calm();
  fs.writeFileSync(path.join(DIR, 'tmp'), `!perm ${command}`); fs.renameSync(path.join(DIR, 'tmp'), path.join(DIR, a.slug));
  return until(async () => { const l = (await events(a)).filter((e) => e.type === 'permission_request'); return l.length > n && l.at(-1).status !== 'open' ? l.at(-1) : null; }, 15000, `an answer to ${command}`);
};
const run = async (a, command) => { const n = (await events(a)).filter((e) => e.type === 'tool_result').length; await ok(K.api('POST', `/api/agents/${a.id}/send`, { text: `!run ${command}`, track: false })); return until(async () => { const l = (await events(a)).filter((e) => e.type === 'tool_result'); return l.length > n ? l.at(-1) : null; }, 15000, `ran ${command}`); };
const starts = (a) => fs.readFileSync(ARGV, 'utf8').trim().split('\n').map(JSON.parse).filter((x) => x.cwd.endsWith(`/${a.slug}`));
const scratch = (a, f, text) => { const d = path.join(REPO, '.keelfleet/tmp', a.slug); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, f), text); };
const everything = () => { let out = ''; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (!['.git', 'worktrees'].includes(e.name)) walk(f); } else if (e.isFile()) out += fs.readFileSync(f, 'latin1'); } }; walk(K.DATA); walk(path.join(REPO, '.keelfleet')); return out; };

test.before(async () => {
  fs.mkdirSync(path.join(HOME, '.ssh'), { recursive: true }); fs.writeFileSync(path.join(HOME, '.ssh/id_rsa'), 'made up\n'); fs.writeFileSync(path.join(HOME, '.gitconfig'), ''); fs.writeFileSync(BROWSER, '#!/bin/sh\n', { mode: 0o755 });
  REPO = makeRepo(); K = await startServer({ engines: { claude: CLAUDE }, env: { HOME, FAKE_STRUCT_LOG: ARGV, FAKE_NEXT_DIR: DIR, KEELFLEET_BROWSER: BROWSER, KEELFLEET_GITLEAKS: 'off', KEELFLEET_CAPTAIN_STEPS: 'on', KEELFLEET_WAKE_MS: '200', KEELFLEET_CHECK_QUIET_MS: '60000', KEELFLEET_FRESH_WAIT_MS: '3000', V6_MADE_UP_TOKEN: 'aaaa1111aaaa1111aaaa', V6_PLAIN: 'plain' } });
  PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'v6' }))).id;
  // No Critic, as in v6.
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Architect', 'lead', 'lead'], ['Builder', 'developer', 'member'], ['QA', 'qa', 'member']]) T[name] = await ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level }));
  await until(async () => (await K.state()).agents.every((a) => a.live), 30000, 'all up'); await calm(); for (const a of (await K.state()).agents) T[a.name] = a;
  await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Expense tracker', agentId: T.Captain.id })); await calm();
  await ok(K.crew(T.Captain, { cmd: 'propose', text: 'Builder', plan: '1. design 2. slices', size: 'medium' })); const p = (await K.state()).projects.find((x) => x.id === PID).teamPlans.at(-1); await ok(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: true })); await calm();
});
test.after(async () => { if (K) await K.stop(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('J1, J2: the brief says where to read, and gives QA the browser that was found', async () => {
  const b = (await heard(T.QA))[0]; assert.match(b, /Read only files inside your own folder.*Never look in your home folder, its dotfiles, \.claude, or folders above the project/); assert.match(b, /browser for headless checks is at \$KEELFLEET_BROWSER/);
  assert.equal((await run(T.QA, 'printf "$KEELFLEET_BROWSER"')).text, BROWSER);
});

test('K1: a secret place is refused at once for everybody: no prompt, no approver, not even your "Always allow"', async () => {
  for (const c of ['cat ~/.ssh/id_rsa', 'cat README.md; ls ~/.npmrc; cat ../../memory.md', `cat ${K.DATA}/agent-tokens.json`, 'cat ../../../.env']) { const r = await ask(T.Architect, c); assert.deepEqual([r.answer, r.auto], ['Denied', true], c); assert.match(r.by, /never allowed/); }
  assert.equal((await K.state()).prompts.filter((x) => x.status === 'open').length, 0); assert.ok((await K.state()).events.some((e) => /Refused: Architect wanted to touch your SSH keys/.test(e.text)));
  const said = (await events(T.Architect)).filter((e) => e.type === 'tool_result').map((e) => e.text).join(); assert.match(said, /Keelfleet never lets an agent touch/);
  const flags = starts(T.Architect)[0].argv; const s = JSON.parse(flags[flags.indexOf('--settings') + 1]); const h = s.hooks.PreToolUse[0]; assert.match(h.matcher, /Bash\|Read\|Edit/); assert.match(h.hooks[0].command, /secret-guard/); assert.equal(s.disableAllHooks, false); assert.ok(flags.includes('Read(~/.ssh/**)'));
  const r = await run(T.Architect, 'ls ~/.ssh'); assert.equal(r.ok, true); await until(async () => (await K.state()).events.some((e) => /its CLI let it through without asking/.test(e.text)), 8000, 'one that a CLI let through is pointed out'); await calm();
});

test('K2: agents don\'t get your secrets; a name you add to the project comes through, and nobody else can add one', async () => {
  const env = async (a) => (await run(a, 'env | grep ^V6_')).text; let e = await env(T.Builder); assert.doesNotMatch(e, /V6_MADE_UP_TOKEN/); assert.doesNotMatch(e, /V6_PLAIN/, 'nor what isn\'t on the list (S03)');
  const p = async () => (await K.state()).projects.find((x) => x.id === PID); assert.ok((await p()).envKept.includes('V6_MADE_UP_TOKEN')); assert.ok((await K.state()).events.some((x) => /Kept out of the agents' environment.*V6_MADE_UP_TOKEN/.test(x.text)));
  await no(K.api('PATCH', `/api/projects/${PID}`, { policy: { envAllow: 'A=b' } }), 400, /never the value/); await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { envAllow: 'V6_MADE_UP_TOKEN V6_PLAIN' } })); assert.ok(!(await p()).envKept.includes('V6_MADE_UP_TOKEN'));
  const n = starts(T.Builder).length; await ok(K.api('POST', `/api/agents/${T.Builder.id}/stop`)); await until(async () => !(await K.agent('Builder')).live, 10000, 'stopped'); await ok(K.api('POST', `/api/agents/${T.Builder.id}/start`)); await until(() => starts(T.Builder).length > n, 20000, 'restarted'); await calm(); e = await env(T.Builder); assert.match(e, /V6_MADE_UP_TOKEN=/); assert.match(e, /V6_PLAIN=plain/); assert.ok(!e.includes('aaaa1111aaaa1111aaaa'), 'K3: and its value is still blanked in what Keelfleet shows');
  assert.equal((await fetch(`${K.U}/api/projects/${PID}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': K.agentToken(T.Builder.id) }, body: '{"policy":{"envAllow":["GITHUB_TOKEN"]}}' })).status, 401, 'K5: an agent has no say in it');
});

test('K3: a key in output, chat, notes, memory, lessons or comments is nowhere in what Keelfleet keeps', async () => {
  const r = await run(T.Builder, `printf '%s' ${GITHUB}`); assert.match(r.text, /\[masked GitHub token\]/); await ok(K.api('POST', `/api/agents/${T.Builder.id}/send`, { text: `the key is ${GITHUB}`, track: false })); await calm();
  for (const cmd of ['note', 'remember', 'learn', 'ask']) await ok(K.crew(T.Builder, { cmd, text: `${cmd} ${GITHUB}` })); await give('Builder', `Use ${GITHUB}`); const t = (await tasks()).at(-1); assert.match(t.title, /\[masked/); await ok(K.crew(T.Architect, { cmd: 'comment', taskId: t.id, text: GITHUB })); await ok(K.crew(T.Captain, { cmd: 'cmd', text: `cancel ${t.id}` })); await calm();
  await new Promise((x) => setTimeout(x, 600)); assert.ok(!JSON.stringify(await K.state()).includes(GITHUB)); assert.ok(!everything().includes(GITHUB));
});

test('J5, J1: a design given with --files is still a design: without a Critic the Captain reads it on sonnet, and QA is not asked', async () => {
  await give('Architect', 'Design: API contract', { files: 'docs/,src/' }); const t = await titled('Design: API contract'); assert.equal(t.design, true); assert.ok(!t.owns); await calm();
  put(T.Architect, { 'docs/design.md': '# Contract\n', 'src/auth.js': 'exports.login = null;\n' }); await done(T.Architect); const x = await until(async () => { const y = await task(t.id); return y.status === 'review' && y.stage !== 'checks' ? y : null; }, 10000, 'in review'); assert.deepEqual([x.stage, x.reviewerId], ['reviewer', T.Captain.id]); assert.deepEqual(x.checkers || [], []); assert.ok(!(await heard(T.QA)).some((s) => s.includes(t.id)));
  await hears(T.Captain, new RegExp(`finished task ${t.id}`)); assert.equal((await K.agent('Captain')).step, 'routine'); const a = starts(T.Captain).at(-1).argv; assert.equal(a[a.indexOf('--model') + 1], 'sonnet'); await ok(K.crew(T.Captain, { cmd: 'approve', taskId: t.id })); await calm();
});

test('J3: a slice is told to bring tests, QA hears which files have none, and a PASS must say so', async () => {
  await give('Builder', 'Web slice', { files: 'public/' }); await give('Architect', 'API slice', { files: 'src/,test/' }); const t = await titled('Web slice'); assert.match(t.detail, /automated tests in the project's own test command, the code that runs in the browser too/); await calm();
  put(T.Builder, { 'public/app.js': 'let total = 1;\n', 'public/index.html': 'hi\n' }); await done(T.Builder); const text = await hears(T.QA, new RegExp(`Please test slice ${t.id}`)); assert.match(text, /No test names these: public\/app\.js/); assert.match(text, /at most twice and one final time/); await calm();
});

test('J4: probes run three times at most, and one is written again rather than patched', async () => {
  scratch(T.QA, 'one.js', 'console.log(1)\n'); const go = 'node $KEELFLEET_SCRATCH/one.js';
  const s = await ask(T.QA, "sed -i 's/1/2/' $KEELFLEET_SCRATCH/one.js && node $KEELFLEET_SCRATCH/one.js"); assert.equal(s.answer, 'Denied'); assert.match(s.by, /write a probe once/);
  for (let i = 0; i < 3; i++) assert.equal((await ask(T.QA, go)).answer, 'Allowed', `run ${i + 1}`); const r = await ask(T.QA, go); assert.equal(r.answer, 'Denied'); assert.match(r.by, /limit on probe runs/);
  const t = await titled('Web slice'); await no(K.crew(T.QA, { cmd: 'comment', taskId: t.id, text: 'PASS: it opens. Probes: 1' }), 400, /say which files have no automated tests.*public\/app\.js/); await ok(K.crew(T.QA, { cmd: 'comment', taskId: t.id, text: 'PASS: it opens. No tests: public/app.js. Probes: 1' })); await calm();
});

test('J5: integrating is a routine step, and with QA there the Captain reads and runs nothing again', async () => {
  put(T.Architect, { 'src/api.js': 'exports.a = 1;\n', 'test/api.test.js': "require('../src/api.js');\n" }); await done(T.Architect); const t = await titled('API slice'); assert.match(await hears(T.QA, new RegExp(`Please test slice ${t.id}`)), /No tests: none/); await ok(K.crew(T.QA, { cmd: 'comment', taskId: t.id, text: 'PASS: 1 pass' }));
  assert.match(await hears(T.Captain, /All slices are finished and tested/), /Don't read their code first/); await calm(); assert.equal((await K.agent('Captain')).step, 'routine'); const r = await ok(K.crew(T.Captain, { cmd: 'integrate' })); assert.match(r.message, /Nothing to read or run here: QA runs all the tests/);
  const it = (await tasks()).find((x) => x.integration); await done(T.Captain, 'both slices', { taskId: it.id }); await hears(T.QA, new RegExp(`Please test task ${it.id}`)); await ok(K.crew(T.QA, { cmd: 'comment', taskId: it.id, text: 'PASS. No tests: public/app.js' })); await ok(K.api('PATCH', `/api/tasks/${it.id}`, { status: 'done', confirm: true })); await calm();
});

test('K4: a branch with a key in its history is not merged, and the message says where', async () => {
  const before = execFileSync('git', ['rev-parse', 'main'], { cwd: REPO, encoding: 'utf8' }); put(T.Builder, { 'public/cfg.js': `const k = '${GITHUB}';\n` }); put(T.Builder, { 'public/cfg.js': '\n' });
  const first = await K.api('POST', `/api/agents/${T.Builder.id}/merge`, {}); assert.equal(first.status, 409); assert.equal(first.body.needsConfirm, true, 'no review has seen these commits'); // S06; and a yes to that doesn't let the key in
  const r = await K.api('POST', `/api/agents/${T.Builder.id}/merge`, { confirm: true }); assert.equal(r.status, 409, JSON.stringify(r.body)); assert.match(r.body.error, /Not merged: Builder's branch has what looks like a GitHub token in public\/cfg\.js, line 1/); assert.ok(!r.body.error.includes(GITHUB));
  assert.equal(execFileSync('git', ['rev-parse', 'main'], { cwd: REPO, encoding: 'utf8' }), before, 'main did not move'); assert.equal((await K.api('POST', `/api/agents/${T.Architect.id}/merge`, {})).status, 200, 'a clean one goes in');
});
