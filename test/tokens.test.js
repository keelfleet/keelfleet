// Unit tests for spending fewer tokens (Part E): models and effort by role, tools by role, output trimming, short
// briefs, fresh starts, team proposals, cheaper reviews and RTK. Run: npm test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const M = require('../lib/models');
const E = require('../lib/engines');
const T = require('../lib/trim');
const R = require('../lib/roles');
const RISK = require('../lib/risk');
const PLAN = require('../lib/teamplan');
const HANDOFF = require('../lib/handoff');
const RTK = require('../lib/rtk');
const CMD = require('../lib/cmdrisk');
const { TOPICS, topicText } = require('../lib/help');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const is = (engine, roleKey, level, more = {}) => ({ engine, roleKey, level: level || R.ROLES[roleKey].level, ...more });

test('E3: the model by role; your own choice wins, "default" means the CLI\'s own', () => {
  const m = (...a) => M.modelFor(is(...a)).model;
  assert.deepEqual(['manager', 'reviewer', 'product'].map((r) => m('claude', r)), ['opus', 'sonnet', 'opus']); // F3: a reviewer gets opus for hard reviews only
  assert.deepEqual(['lead', 'developer', 'qa', 'docs'].map((r) => m('claude', r)), ['sonnet', 'sonnet', 'sonnet', 'sonnet']);
  assert.equal(m('claude', 'junior'), 'haiku'); assert.equal(m('claude', 'developer', 'junior'), 'haiku');
  assert.equal(m('gemini', 'developer'), 'flash');
  assert.deepEqual(M.modelFor(is('codex', 'developer')), { model: '', from: 'cli' }, 'no model is invented for Codex');
  assert.deepEqual(M.modelFor(is('codex', 'developer'), { mid: 'some-model' }), { model: 'some-model', from: 'role' }, 'engines.json can set them');
  assert.deepEqual(M.modelFor(is('claude', 'developer', null, { model: 'opus' })), { model: 'opus', from: 'you' });
  assert.deepEqual(M.modelFor(is('claude', 'developer', null, { model: 'default' })), { model: '', from: 'cli' });
});

test('E4: effort by role, yours, or the task\'s', () => {
  const e = (a, t) => M.effortFor(a, t).effort;
  assert.equal(e(is('claude', 'manager')), 'high'); assert.equal(e(is('claude', 'reviewer')), 'high');
  for (const r of ['developer', 'qa', 'junior']) assert.equal(e(is('claude', r)), 'low');
  assert.equal(e(is('claude', 'lead')), 'medium');
  assert.equal(e(is('claude', 'developer', null, { effort: 'medium' })), 'medium');
  assert.deepEqual(M.effortFor(is('claude', 'developer', null, { effort: 'medium' }), { effort: 'xhigh' }), { effort: 'xhigh', from: 'task' });
  assert.equal(e(is('claude', 'developer', null, { effort: 'default' })), '');
  assert.match(M.checkEffort('huge'), /must be one of/); assert.equal(M.checkEffort('max'), null);
});

const engines = E.loadEngines(tmp('keelfleet-tok-'));
const HELP = '--effort --strict-mcp-config --tools --settings --model';
const claude = (ctx, help = HELP) => E.commandFor({ ...engines.claude, cliHelp: help }, { mode: 'chat', ctx: { keelfleetDir: '/p/.keelfleet', dataDir: '/d', roleKey: 'developer', model: 'sonnet', modelFrom: 'role', effort: 'low', ...ctx } });

test('E3, E4, E8: Claude Code gets its model, effort and only the tools its role needs', () => {
  const c = claude({});
  assert.match(c, /--model 'sonnet'/); assert.match(c, /--effort 'low'/); assert.match(c, /--strict-mcp-config/);
  assert.match(c, /--tools 'Bash,Read,Edit,Write,Grep,Glob'/);
  assert.match(claude({ roleKey: 'research' }), /--tools '[^']*WebFetch,WebSearch'/);
  const all = claude({ tools: 'all' }); assert.ok(!/--tools|--strict-mcp-config/.test(all)); assert.match(all, /--effort/);
  assert.ok(!/--tools|--strict|--effort|--settings/.test(claude({ settings: '{}' }, 'an old CLI')), 'only flags this version has');
  assert.match(claude({}), /--disallowedTools/, 'the deny rules stay');
});

test('E3, E4, E7: Codex takes effort and an output limit as settings', () => {
  const cmd = (mode) => E.commandFor(engines.codex, { mode, ctx: { keelfleetDir: '/p/.keelfleet', dataDir: '/d', effort: 'max', model: '' } });
  if (E.helpCached('codex') === null) cmd('terminal');
  assert.match(cmd('terminal'), /-c 'model_reasoning_effort="xhigh"'/);
  assert.match(cmd('chat'), /^codex app-server -c 'tool_output_token_limit=4000'/);
  const { codexAdapter } = require('../lib/chat');
  const a = codexAdapter({ cwd: '/w', effort: 'low' }); a.start();
  a.onLine(JSON.stringify({ id: 1, result: {} })); a.onLine(JSON.stringify({ id: 2, result: { thread: { id: 'th' }, model: 'x' } }));
  const turn = JSON.parse(a.send('hi').writes[0]); assert.equal(turn.params.effort, 'low');
  a.onLine(JSON.stringify({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
  a.setEffort('high'); assert.equal(JSON.parse(a.send('again').writes[0]).params.effort, 'high');
  a.onLine(JSON.stringify({ method: 'turn/completed', params: { turn: { status: 'completed' } } }));
  assert.equal(JSON.parse(a.compact().writes[0]).method, 'thread/compact/start');
});

test('E7: a test run is cut to its failures and a short tail', () => {
  const out = [...Array.from({ length: 300 }, (_, i) => `ok ${i} - fine ${i}`), 'not ok 301 - adds', '  Expected: 2', '  Received: 3', '  at add.test.js:4', ...Array.from({ length: 100 }, (_, i) => `ok ${302 + i} - fine`), '# tests 401', '# pass 400', '# fail 1'].join('\n');
  const r = T.trim('npm test', out);
  for (const x of ['not ok 301 - adds', 'Expected: 2', 'Received: 3', 'at add.test.js:4', '# fail 1']) assert.ok(r.text.includes(x), x);
  assert.ok(r.tests && r.cut > 250); assert.ok(r.text.split('\n').length < 160, String(r.text.split('\n').length));
  assert.equal(T.trim('npm test', 'ok 1\nok 2').cut, 0, 'short output is left alone');
  for (const c of ['npm run build', 'cd x && pytest -q', 'node --test', 'go test ./...', 'make', 'npx tsc']) assert.ok(T.RUNS_TESTS.test(c), c);
  for (const c of ['cat test.js', 'git diff', 'ls', 'cat Makefile', 'echo makes']) assert.ok(!T.RUNS_TESTS.test(c), c);
});

test('E7: any other command gives back at most 200 lines, and the note says how to read more', () => {
  const out = Array.from({ length: 5000 }, (_, i) => `line ${i}`).join('\n');
  const r = T.trim('cat big.txt', out); const l = r.text.split('\n');
  assert.ok(l.length <= T.MAX_LINES + 1); assert.equal(l[0], 'line 0'); assert.equal(l.at(-1), 'line 4999'); assert.equal(r.cut, 4800);
  assert.match(T.note(r, 5000, '/s/x.txt'), /of 5000 lines.*\/s\/x\.txt.*sed -n/);
  assert.ok(T.trim('cat min.js', 'x'.repeat(200000)).text.length < T.MAX_CHARS + 200, 'one enormous line too');
});

test('E7: the hook answers with the shorter output, keeps the full text, and leaves anything odd alone', () => {
  const scratch = tmp('keelfleet-hook-'); const hook = path.join(__dirname, '..', 'bin', 'trim-output');
  const run = (input) => spawnSync(process.execPath, [hook], { input: typeof input === 'string' ? input : JSON.stringify(input), encoding: 'utf8', env: { ...process.env, KEELFLEET_SCRATCH: scratch } });
  const big = Array.from({ length: 900 }, (_, i) => `row ${i}`).join('\n');
  const out = JSON.parse(run({ tool_name: 'Bash', tool_input: { command: 'cat rows' }, tool_response: { stdout: big, stderr: '', interrupted: false } }).stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PostToolUse'); assert.equal(out.updatedToolOutput.interrupted, false);
  const file = /in (\S+\.txt)/.exec(out.updatedToolOutput.stdout)[1];
  assert.equal(fs.readFileSync(file, 'utf8'), big); assert.ok(file.startsWith(scratch));
  for (const x of ['not json', { tool_name: 'Read', tool_response: { stdout: big } }, { tool_name: 'Bash', tool_response: { stdout: 'short' } }, { tool_name: 'Bash', tool_response: 'text' }]) { const r = run(x); assert.equal(r.stdout, ''); assert.equal(r.status, 0); }
});

test('E8: every role brief is short, and the detail is a help topic away', () => {
  const size = (k) => R.roleBrief(k, { name: 'X', purpose: '', playbookPath: '/p/.keelfleet/playbooks/x.md', lessons: '/p/.keelfleet/lessons.md' }).length / 4;
  for (const k of Object.keys(R.ROLES)) assert.ok(size(k) < (k === 'manager' ? 700 : 500), `${k}: about ${Math.round(size(k))} tokens`);
  const all = JSON.stringify(R.ROLES) + R.roleBrief('manager', { name: 'X', playbookPath: 'a', lessons: 'b' });
  for (const m of all.matchAll(/crew help (\w+)/g)) if (!['lists'].includes(m[1])) assert.ok(topicText(m[1]), `topic ${m[1]}`);
  const crew = path.join(__dirname, '..', 'bin', 'crew');
  for (const t of Object.keys(TOPICS)) assert.equal(spawnSync(process.execPath, [crew, 'help', t], { encoding: 'utf8' }).stdout.trim(), TOPICS[t].trim());
  assert.equal(spawnSync(process.execPath, [crew, 'help', 'nope'], { encoding: 'utf8' }).status, 2);
});

test('E5: the handoff to a new conversation is short and holds no secrets', () => {
  const t = HANDOFF.taskHandoff({ last: { title: 'Parser', summary: 'done; npm test passes' }, files: ['a.js', 'b.js'], notes: Array.from({ length: 40 }, (_, i) => `note ${i}`), decisions: ['Use tabs', 'api_key=FAKE-TEST-TOKEN'], reviewNote: 'missing tests' });
  for (const x of ['Parser', 'npm test passes', 'a.js, b.js', 'note 39', 'Use tabs', 'missing tests']) assert.ok(t.includes(x), x);
  assert.ok(!t.includes('note 10') && !t.includes('FAKE-TEST-TOKEN')); assert.ok(t.length < 2000);
});

test('E9: roles are read from words, teammates already there are kept, and the estimate says where it comes from', () => {
  const p = (x, team) => PLAN.parseRoles(x, team).roles;
  assert.deepEqual(p('Builder'), [{ name: 'Builder', roleKey: 'developer', have: false }]);
  assert.deepEqual(p('2 x Developer, Critic, Tester').map((r) => [r.name, r.roleKey]), [['Developer', 'developer'], ['Developer 2', 'developer'], ['Critic', 'reviewer'], ['Tester', 'qa']]);
  assert.deepEqual(p('Builder, QA', [{ id: 'b', name: 'Builder', roleKey: 'developer', level: 'member' }]).map((r) => r.have), [true, false]);
  assert.match(PLAN.parseRoles('').error, /at least one/); assert.match(PLAN.parseRoles('9 x Developer').error, /can't read/);
  const small = PLAN.estimate(p('Builder'), 'small'); const large = PLAN.estimate(p('Architect, Builder, Critic, Tester'), 'large');
  assert.ok(small.cost[1] < large.cost[0] * 2 && small.cost[0] > 0); assert.match(PLAN.estimateText(small), /^roughly \$.*tokens \(from a benchmark/);
  // The measured runs (docs/benchmark.md) fall inside what a new user is told.
  const inside = (e, cost, tokens) => e.cost[0] < cost && cost < e.cost[1] && e.tokens[0] < tokens && tokens < e.tokens[1];
  assert.ok(inside(small, 0.43, 437e3)); assert.ok(inside(PLAN.estimate(p('Architect, Builder, Critic, Tester'), 'medium'), 1.67, 1.77e6));
  const row = (a, t, role, cost) => ({ a, t, role, cost, input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 });
  const rows = ['1', '2', '3'].flatMap((t) => [row('c', t, 'manager', 1), row('b', t, 'developer', 2)]);
  assert.deepEqual(PLAN.estimate(p('Builder'), 'small', rows), { cost: [1.5, 6], tokens: [1000, 4000], basis: 'your own past tasks' });
  assert.equal(PLAN.estimate(p('Builder'), 'small', [], { priced: false }).cost, null);
});

test('E10: the Critic and QA look only at high-risk work, or work that failed before', () => {
  const team = [{ id: 'b', roleKey: 'developer' }, { id: 'l', roleKey: 'lead' }, { id: 'c', roleKey: 'reviewer' }, { id: 'q', roleKey: 'qa' }];
  const who = (t, level) => RISK.extraReviewers({ agentId: 'b', ...t }, level, team).map((x) => x.id);
  assert.deepEqual(who({}, 'low'), []); assert.deepEqual(who({}, 'medium'), []);
  assert.deepEqual(who({}, 'high'), ['c', 'q']); assert.deepEqual(who({ failed: true }, 'medium'), ['c', 'q']);
  assert.deepEqual(who({ reopenedAt: 1, reviewerId: 'c' }, 'medium'), ['q'], 'nobody is asked twice');
});

test('E13: a command run through RTK is judged as the command itself', () => {
  const d = fs.realpathSync(tmp('keelfleet-rtk-')); const ctx = { cwd: d, worktree: d, projectRoot: d, project: d, scratch: d };
  const level = (c) => CMD.assess({ tool: 'Bash', command: c }, ctx).level;
  for (const c of ['git diff', 'cat a.js', 'npm install x', 'rm -rf x', 'curl https://example.com', 'npm test']) assert.equal(level(`rtk ${c}`), level(c), c);
  assert.equal(level('rtk init -g'), 'high', 'RTK\'s own global setup is the human\'s call');
  assert.deepEqual(RTK.allowed(['Bash(crew:*)', 'Bash(git diff:*)', 'Bash(pwd)']), ['Bash(rtk git diff:*)']);
});

test('E13: rtk init runs in a private folder for each engine, and only its own hooks are passed on', async () => {
  const bin = tmp('keelfleet-rtkbin-'); const data = tmp('keelfleet-rtkdata-'); const log = path.join(bin, 'log');
  fs.writeFileSync(path.join(bin, 'rtk'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(__dirname, 'fake-rtk.js')}' "$@"\n`, { mode: 0o755 });
  const keep = { PATH: process.env.PATH, FAKE_RTK_LOG: process.env.FAKE_RTK_LOG };
  Object.assign(process.env, { PATH: `${bin}${path.delimiter}${keep.PATH}`, FAKE_RTK_LOG: log });
  try {
    assert.deepEqual(await RTK.detect(), { installed: true, version: '0.99.0', about: RTK.ABOUT });
    for (const e of Object.keys(RTK.SETUP)) { assert.equal(await RTK.setUp(data, e), null, e); assert.ok(RTK.ready(data, e)); }
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse).filter((c) => c.argv[0] === 'init');
    assert.equal(calls.length, 4); for (const c of calls) assert.ok(c.home.startsWith(path.join(data, 'rtk')), 'never your own HOME');
    assert.match(JSON.stringify(RTK.claudeHooks(data)), /rtk hook claude/);
    assert.match(RTK.envFor(data, 'gemini').GEMINI_CLI_SYSTEM_DEFAULTS_PATH, /\.gemini\/settings\.json$/);
    assert.match(RTK.envFor(data, 'opencode').OPENCODE_CONFIG_DIR, /\.config\/opencode$/);
    assert.match(RTK.rulesFor(data, 'codex'), /RTK\.md$/);
    fs.writeFileSync(RTK.fileOf(data, 'claude'), JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: 'something-else' }] }] } }));
    assert.equal(RTK.claudeHooks(data), null);
    assert.deepEqual(RTK.since({ commands: 12, saved: 500 }, { commands: 2, saved: 100 }), { commands: 10, saved: 400 });
  } finally { for (const [k, v] of Object.entries(keep)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});
