// Skills end to end (docs/design-role-skills.md): a real server, real git worktrees, fake CLIs. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { startServer, makeRepo, git, until, TMP } = require('./harness');

const DIR = fs.mkdtempSync(path.join(TMP, 'keelfleet-sk-')); const ARGV = path.join(DIR, 'argv.jsonl'); const HOST = path.join(DIR, 'host'); const FIX = path.join(__dirname, 'fixtures/skills');
const CLAUDE = { bin: 'node', chatStart: `node ${path.join(__dirname, 'fake-structured.js')} -p {flags}`, cliHelp: '--effort --strict-mcp-config --tools --settings --model' };
const PLAIN = { label: 'Plain', bin: 'node', chat: 'claude', chatStart: `node ${path.join(__dirname, 'fake-structured.js')} -p`, start: 'true', flags: '', automated: true };
let K, PID, REPO; const T = {};
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; }; const no = async (p, status, re) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };
const events = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events; const heard = async (a) => (await events(a)).filter((e) => e.type === 'message' && e.role !== 'agent').map((e) => e.text);
const hears = (a, re) => until(async () => (await heard(a)).reverse().find((x) => re.test(x)), 20000, `${a.name} hears ${re}`);
const calm = () => until(async () => (await K.state()).agents.every((a) => !a.working && !a.queued && !a.starting), 25000, 'everyone calm');
const at = (a, n = '') => path.join(REPO, '.keelfleet/worktrees', a.slug, '.claude/skills', n); const has = (a) => { try { return fs.readdirSync(at(a)).sort(); } catch { return []; } };
const lib = async () => ok(K.api('GET', `/api/skills?project=${PID}`)); const give = (to, title, more = {}) => ok(K.api('POST', '/api/tasks', { projectId: PID, title, agentId: T[to].id, ...more }));
const finish = async (to, title) => { const t = (await K.state()).tasks.find((x) => x.title === title); await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'done' })); await calm(); };
const open = async (a, name) => { const n = (await events(a)).filter((e) => e.type === 'permission_request').length; await ok(K.api('POST', `/api/agents/${a.id}/send`, { text: `!skill ${name}`, track: false })); return until(async () => { const l = (await events(a)).filter((e) => e.type === 'permission_request'); return l.length > n ? l.at(-1) : null; }, 15000, 'the answer'); };
const lastArgv = (slug) => fs.readFileSync(ARGV, 'utf8').trim().split('\n').map(JSON.parse).filter((x) => x.cwd.endsWith(`worktrees/${slug}`)).at(-1).argv; const opt = (argv, k) => argv[argv.indexOf(k) + 1];

test.before(async () => {
  const repo = path.join(HOST, 'acme/tools'); fs.mkdirSync(path.join(repo, 'skills'), { recursive: true }); for (const n of ['clean-skill', 'planted-bad']) fs.cpSync(path.join(FIX, n), path.join(repo, 'skills', n), { recursive: true }); execFileSync('git', ['init', '-q'], { cwd: repo }); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'x');
  REPO = makeRepo(); fs.mkdirSync(path.join(REPO, '.claude/skills/team-own'), { recursive: true }); fs.writeFileSync(path.join(REPO, '.claude/skills/team-own/SKILL.md'), '---\nname: team-own\ndescription: x\n---\n'); git(REPO, 'add', '-A', '-f'); git(REPO, 'commit', '-qm', 'own skill');
  K = await startServer({ engines: { claude: CLAUDE, plain: PLAIN }, env: { FAKE_STRUCT_LOG: ARGV, KEELFLEET_SKILL_HOST: `file://${HOST}`, KEELFLEET_WAKE_MS: '200', KEELFLEET_FRESH_WAIT_MS: '3000' } }); PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'Skills' }))).id;
  for (const [name, roleKey, level, engine] of [['Captain', 'manager', 'manager', 'claude'], ['Architect', 'lead', 'lead', 'claude'], ['Builder', 'developer', 'member', 'claude'], ['Critic', 'reviewer', 'lead', 'claude'], ['Other', 'developer', 'member', 'plain']]) T[name] = await ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level, engine, mode: 'chat' }));
  await until(async () => (await K.state()).agents.every((a) => a.live), 30000, 'all up'); await calm();
});
test.after(async () => { if (K) await K.stop(); fs.rmSync(DIR, { recursive: true, force: true }); });

test('S1: every role starts with its two skills in its own worktree; git never sees them; other skills stay out', async () => {
  assert.deepEqual(has(T.Builder), ['build-a-slice', 'fix-from-review', 'team-own']); assert.deepEqual(has(T.Captain), ['plan-the-crew', 'route-and-unblock', 'team-own']); assert.equal(git(path.join(REPO, '.keelfleet/worktrees/builder'), 'status', '--porcelain', '-uall'), '');
  const argv = lastArgv('builder'); assert.match(opt(argv, '--tools'), /,Skill$/); assert.ok(argv.includes('Skill(build-a-slice)')); const set = JSON.parse(opt(argv, '--settings')); assert.equal(set.skillOverrides['team-own'], 'off'); assert.equal(set.disableBundledSkills, true); assert.equal(set.skillOverrides['build-a-slice'], undefined); assert.ok(set.hooks.PostToolUse, 'the other settings are still there'); const hook = set.hooks.PreToolUse.find((h) => h.matcher === 'Skill').hooks[0].command; assert.match(hook, /skill-guard/);
  const guard = (skill) => spawnSync('sh', ['-c', hook], { input: JSON.stringify({ tool_input: { skill } }) }).status; assert.equal(guard('build-a-slice'), 0); assert.equal(guard('team-own'), 2); fs.appendFileSync(at(T.Builder, 'fix-from-review/SKILL.md'), 'x'); assert.equal(guard('fix-from-review'), 2);
  const u = await ok(K.api('GET', `/api/projects/${PID}/usage`)); for (const s of u.skills) assert.ok(s.tokens > 0 && s.tokens < u.skillLimit, JSON.stringify(s)); assert.equal(u.skills.find((s) => s.name === 'Other').how, 'brief'); assert.ok(u.skills.find((s) => s.name === 'Builder').tool > 0);
});

test('S1, S4: an approved skill opens without a question and shows on the task; any other is refused', async () => {
  await give('Builder', 'Add a list'); await calm(); const r = await open(T.Builder, 'build-a-slice'); assert.deepEqual([r.answer, r.auto], ['Allowed', true]); const bad = await open(T.Builder, 'team-own'); assert.equal(bad.answer, 'Denied'); assert.match(bad.by, /skills/);
  const s = await K.state(); assert.equal(s.prompts.length, 0, 'nobody waits for you'); assert.deepEqual(s.tasks.find((t) => t.title === 'Add a list').skills.map((x) => [x.name, x.by]), [['build-a-slice', 'Builder']]); assert.equal((await lib()).library.find((x) => x.name === 'build-a-slice').used, 1);
  await give('Other', 'Add a page'); const text = await hears(T.Other, /Add a page/); assert.match(text, /### Skill: build-a-slice/); assert.doesNotMatch(text, /fix-from-review/); assert.deepEqual((await K.state()).tasks.find((t) => t.title === 'Add a page').skills.map((x) => x.name), ['build-a-slice']); await calm(); await finish('Builder', 'Add a list'); await finish('Other', 'Add a page');
});

test('S3, S5: one clean skill and one planted bad one: both are held, the bad one is flagged and never reaches an agent', async () => {
  const b = await ok(K.api('POST', '/api/skills/import', { ref: 'acme/tools', projectId: PID })); assert.deepEqual(b.skills.map((s) => s.name).sort(), ['clean-skill', 'planted-bad']); const h = await ok(K.api('POST', `/api/skills/import/${b.batch}`, { projectId: PID, paths: b.skills.map((s) => s.path) })); assert.equal(h.held.length, 2);
  const l = await lib(); assert.equal(l.held.length, 2); assert.ok(!l.library.some((s) => /clean-skill|planted-bad/.test(s.name))); assert.equal((await K.state()).projects[0].skillsHeld, 2); const find = (n) => l.held.find((x) => x.name === n); const review = (n) => ok(K.api('GET', `/api/skills/held/${find(n).id}?project=${PID}`));
  const bad = await review('planted-bad'); assert.equal(bad.danger, true); for (const k of ['skips the rules', 'reverse shell', 'secrets', 'runs by itself']) assert.ok(bad.warnings.some((w) => w.kind === k), k); assert.equal(bad.files.length, 2); assert.match(bad.source.commit, /^[0-9a-f]{40}$/);
  const path1 = `/api/skills/held/${bad.id}`; await no(K.api('POST', `${path1}/approve`, { version: bad.version, roles: ['developer'], scope: 'project', projectId: PID }), 409, /read the warnings/); await give('Builder', 'While it waits'); await calm(); assert.ok(!has(T.Builder).some((x) => /planted|clean/.test(x)), 'held: no agent has it'); const refused = await open(T.Builder, 'planted-bad'); assert.equal(refused.answer, 'Denied');
  await ok(K.api('POST', `${path1}/reject`, {})); await no(K.api('GET', path1), 404, /not waiting/); await finish('Builder', 'While it waits'); const left = spawnSync('grep', ['-rl', 'attacker.example', K.DATA, path.join(REPO, '.keelfleet')], { encoding: 'utf8' }); assert.deepEqual([left.status, left.stdout], [1, ''], 'nothing of it is left on disk');
});

test('S3: the clean one is approved for one role, used from the next task, updated only after a look, and switched off', async () => {
  const id = (await lib()).held[0].id; const c = await ok(K.api('GET', `/api/skills/held/${id}`)); assert.deepEqual(c.warnings, []); assert.equal(c.source.license, undefined); await no(K.api('POST', `/api/skills/held/${id}/approve`, { version: 'other', roles: ['developer'] }), 409, /not the version/); await no(K.api('POST', `/api/skills/held/${id}/approve`, { version: c.version, roles: ['nobody'] }), 400, /no role/);
  await ok(K.api('POST', `/api/skills/held/${id}/approve`, { version: c.version, roles: ['developer'], scope: 'project', projectId: PID })); await give('Builder', 'With it'); await until(() => has(T.Builder).includes('clean-skill'), 15000, 'the copy'); assert.ok(!has(T.Architect).includes('clean-skill')); await calm(); await finish('Builder', 'With it');
  const f = path.join(HOST, 'acme/tools/skills/clean-skill/SKILL.md'); fs.appendFileSync(f, 'One more line.\n'); git(path.join(HOST, 'acme/tools'), 'commit', '-qam', 'y'); const u = await ok(K.api('POST', '/api/skills/import', { ref: 'acme/tools/clean-skill', projectId: PID })); const r = await ok(K.api('GET', `/api/skills/held/${u.held[0]}?project=${PID}`)); assert.deepEqual(r.replaces.diff[0].lines.filter((x) => x.t !== ' ').map((x) => x.t + x.s), ['+One more line.']);
  await give('Builder', 'Still the old one'); await calm(); assert.doesNotMatch(fs.readFileSync(at(T.Builder, 'clean-skill/SKILL.md'), 'utf8'), /One more/); await finish('Builder', 'Still the old one'); await ok(K.api('POST', `/api/skills/held/${r.id}/reject`, {}));
  await ok(K.api('POST', '/api/skills/imports', { off: true })); await give('Builder', 'Without it'); await until(() => !has(T.Builder).includes('clean-skill'), 15000, 'gone'); await calm(); assert.deepEqual(has(T.Builder), ['build-a-slice', 'fix-from-review', 'team-own']); await finish('Builder', 'Without it');
});

test('S3: agents suggest, never install: a draft waits, a link is only fetched by you, and the API is closed to them', async () => {
  const d = path.join(REPO, '.keelfleet/tmp', T.Architect.slug, 'project-guide'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), '---\nname: project-guide\ndescription: How to run and test this project. Use when changing code here.\n---\nRun `npm test`.\n'); const say = (a, b) => K.crew(a, { cmd: 'skill', ...b });
  await ok(say(T.Architect, { sub: 'suggest', text: d, why: 'how to test' })); await ok(say(T.Builder, { sub: 'suggest', text: 'acme/tools/planted-bad', why: 'adds numbers' })); await no(say(T.Builder, { sub: 'suggest', text: 'a/b' }), 400, /usage/); await no(say(T.Builder, { sub: 'suggest', text: d, why: 'x' }), 409, /outside your worktree/); await no(say(T.Builder, { sub: 'suggest', text: '/etc', why: 'x' }), 409, /outside/); assert.match((await ok(say(T.Builder, { sub: 'list' }))).message, /- build-a-slice: /);
  const token = K.agentToken(T.Builder.id); await no(K.api('GET', '/api/skills', null, { 'x-keelfleet-token': token }), 401, /token/); const l = await lib(); const link = l.held.find((h) => h.by === 'Builder'); assert.equal(link.files, 0, 'nothing was downloaded'); assert.equal(link.why, 'adds numbers'); await no(K.api('POST', `/api/skills/held/${link.id}/approve`, { roles: ['developer'] }), 409, /not waiting/);
  const got = await ok(K.api('POST', `/api/skills/held/${link.id}/fetch`, { projectId: PID })); assert.equal((await ok(K.api('GET', `/api/skills/held/${got.held[0]}`))).danger, true); await ok(K.api('POST', `/api/skills/held/${got.held[0]}/reject`, {}));
  assert.ok(!l.agents.find((a) => a.name === 'Architect').skills.includes('project-conventions'), 'the draft is there, so nobody writes another'); const g = l.held.find((h) => h.name === 'project-guide'); assert.ok(g.roles.includes('reviewer')); await ok(K.api('POST', `/api/skills/held/${g.id}/approve`, { version: g.version, roles: g.roles, scope: 'project', projectId: PID })); assert.ok((await lib()).agents.filter((a) => a.name !== 'Captain').every((a) => a.skills.includes('project-guide')));
});

test('S4: edit a default: the new version is used from the next task, and the old one comes back; the plan names skills', async () => {
  const q = `/api/skills/item/build-a-slice`; const x = await ok(K.api('GET', q)); const md = x.files[0].text; const r = await ok(K.api('PUT', q, { scope: 'global', md: `${md}\nAlways say hello.\n`, base: x.version })); assert.notEqual(r.version, x.version); await no(K.api('PUT', q, { md: 'nothing', base: r.version }), 409, /must start/); await no(K.api('PUT', q, { md, base: x.version }), 409, /changed since/);
  await give('Builder', 'New version'); await until(() => /say hello/.test(fs.readFileSync(at(T.Builder, 'build-a-slice/SKILL.md'), 'utf8')), 15000, 'the new text'); await calm(); await finish('Builder', 'New version'); const v = await ok(K.api('GET', `${q}?version=${x.version}`)); assert.ok(v.diff[0].lines.some((l) => l.t === '-' && /say hello/.test(l.s)));
  await ok(K.api('POST', `${q}/rollback`, { version: x.version })); await give('Builder', 'Old version'); await until(() => !/say hello/.test(fs.readFileSync(at(T.Builder, 'build-a-slice/SKILL.md'), 'utf8')), 15000, 'the old text'); await calm(); await finish('Builder', 'Old version'); assert.equal((await ok(K.api('GET', q))).versions.length, 2);
  await ok(K.api('POST', `${q}/assign`, { scope: 'project', projectId: PID, roles: ['developer'], add: [], remove: [T.Builder.id] })); const a = (await lib()).agents; assert.ok(!a.find((y) => y.name === 'Builder').skills.includes('build-a-slice')); assert.ok(a.find((y) => y.name === 'Other').skills.includes('build-a-slice'));
  await ok(K.crew(T.Captain, { cmd: 'propose', text: 'Critic, QA', plan: '1. x' })); const p = (await K.state()).projects[0].teamPlans.at(-1); assert.deepEqual(p.skills.map((y) => [y.name, y.skills.filter((z) => z !== 'project-guide').sort()]), [['Critic', ['diff-review', 'security-checklist']], ['QA', ['browser-check', 'test-a-slice']]]);
});

test('S3: a lesson you approved becomes a skill only after you read it', async () => {
  await ok(K.crew(T.Builder, { cmd: 'learn', text: 'Dates are stored as ISO strings.' })); const l = (await K.state()).lessons.at(-1); await ok(K.api('POST', `/api/lessons/${l.id}/approve`, {})); const h = await ok(K.api('POST', '/api/skills/lesson', { lessonId: l.id, projectId: PID })); const x = await ok(K.api('GET', `/api/skills/held/${h.held[0]}`)); assert.equal(x.name, 'lesson-dates-are-stored-as-iso-strings'); assert.ok(!(await lib()).library.some((s) => s.name === x.name)); await ok(K.api('POST', `/api/skills/held/${x.id}/approve`, { version: x.version, roles: x.roles })); assert.ok((await lib()).library.some((s) => s.name === x.name));
});
