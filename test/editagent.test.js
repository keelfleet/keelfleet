// End-to-end for Edit agent (name, role, level) and Rename project, against a real server (test/harness.js).
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, until, sleep, GIT_ENV } = require('./harness');

let K, PID, REPO;
const team = {};
const get = async (name) => K.agent(name);
const brief = (slug) => fs.readFileSync(path.join(REPO, '.keelfleet', 'roles', `${slug}.md`), 'utf8');
const edit = (a, body) => K.api('POST', `/api/agents/${a.id}/edit`, body);

test.before(async () => {
  K = await startServer();
  REPO = makeRepo();
  PID = (await K.api('POST', '/api/projects', { path: REPO, name: 'Shop' })).body.id;
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Architect', 'lead', 'lead'], ['Builder', 'developer', 'member'], ['Helper', 'developer', 'member']]) {
    team[name] = (await K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level, engine: 'fake' })).body;
  }
  await until(async () => (await K.state()).prompts.filter((x) => x.status === 'open').length >= 4, 20000, 'startup prompts');
  for (const p of (await K.state()).prompts.filter((x) => x.status === 'open')) await K.api('POST', `/api/prompts/${p.id}/answer`, { option: '1' });
});
test.after(() => K && K.stop());

test('a Lead demoted to Member can no longer approve; promoted back to Lead it can; the review stays where it was', async () => {
  // Builder finishes a tests-only change: it goes to the Lead (Architect) for review.
  const t = (await K.api('POST', '/api/tasks', { projectId: PID, title: 'Test export', agentId: team.Builder.id })).body;
  const wt = path.join(REPO, '.keelfleet', 'worktrees', 'builder');
  await until(() => fs.existsSync(wt), 15000, 'Builder worktree');
  fs.mkdirSync(path.join(wt, 'test'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'test', 'export.test.js'), 'require("node:test")("export", () => {});\n');
  execFileSync('git', ['add', '-A'], { cwd: wt, env: { ...process.env, ...GIT_ENV } });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'Test export'], { cwd: wt, env: { ...process.env, ...GIT_ENV } });
  assert.equal((await K.crew(team.Builder, { cmd: 'done', text: 'added a test' })).status, 200);
  const inReview = await until(async () => { const x = (await K.state()).tasks.find((y) => y.id === t.id); return x.stage === 'reviewer' ? x : null; }, 15000, 'reviewer stage');
  assert.equal(inReview.reviewerId, team.Architect.id);
  const briefBefore = brief('architect');
  assert.match(briefBefore, /\(Lead level\)/);

  const r = await edit(team.Architect, { level: 'member' });
  assert.equal(r.status, 200); assert.deepEqual(r.body.changed, ['level']);
  assert.equal((await get('Architect')).level, 'member');
  assert.match(brief('architect'), /\(Member level\)/, 'the role brief is rewritten');
  const kept = (await K.state()).tasks.find((y) => y.id === t.id);
  assert.deepEqual([kept.status, kept.stage, kept.reviewerId, kept.agentId], ['review', 'reviewer', team.Architect.id, team.Builder.id], 'the review and the assignment stay where they were');
  const no = await K.crew(team.Architect, { cmd: 'approve', taskId: t.id });
  assert.equal(no.status, 403); assert.match(no.body.error, /Only managers and leads can review/);

  assert.equal((await edit(team.Architect, { level: 'lead' })).status, 200);
  assert.match(brief('architect'), /\(Lead level\)/);
  const yes = await K.crew(team.Architect, { cmd: 'approve', taskId: t.id });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  await until(async () => (await K.state()).tasks.find((y) => y.id === t.id).status === 'done', 10000, 'approved');
});

test('a Member promoted to Lead can approve at once; the change is logged, noted, and the running agent restarts on its conversation', async () => {
  const before = await get('Helper');
  const r = await edit(team.Helper, { level: 'lead', roleKey: 'lead' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.changed.sort(), ['level', 'roleKey']);
  const after = await get('Helper');
  assert.deepEqual([after.level, after.roleKey, after.branch, after.cwd], ['lead', 'lead', before.branch, before.cwd], 'branch and worktree kept');
  // It can review right away: past the level check (no such task, rather than "only leads").
  const c = await K.crew(team.Helper, { cmd: 'approve', taskId: 'nope' });
  assert.equal(c.status, 404);
  const s = await K.state();
  assert.ok(s.events.some((e) => e.agentId === team.Helper.id && /Helper is now Tech lead \(Lead\) \(was Developer \(Member\)\)/.test(e.text)), 'an event');
  const notes = (await K.api('GET', `/api/agents/${team.Helper.id}/notes`)).body.text;
  assert.match(notes, /Role changed from Developer \(Member\) to Tech lead \(Lead\) by You\./, 'a line in its notes');
  if (before.live) assert.equal(r.body.restarted, true, 'a running agent restarts');
  // After the restart the fake CLI asks its startup question again; answer it, then it gets the note.
  await until(async () => {
    for (const p of (await K.state()).prompts.filter((x) => x.status === 'open' && x.agentId === team.Helper.id)) await K.api('POST', `/api/prompts/${p.id}/answer`, { option: '1' });
    return /Your role changed from Developer \(Member\) to Tech lead \(Lead\)/.test(K.log(team.Helper.id));
  }, 20000, 'told after its restart');
  // Every list re-sorts: crew team now lists Helper with the leads, before Builder.
  const names = (await K.crew(team.Builder, { cmd: 'team' })).body.message.split('\n').map((l) => (l.match(/^- ([^:(]+?)(?: \(you\))?:/) || [])[1]);
  assert.ok(names.indexOf('Helper') < names.indexOf('Builder'), names.join(', '));
});

test('promoting to Manager and demoting the only Manager need a confirmation', async () => {
  let r = await edit(team.Builder, { level: 'manager' });
  assert.equal(r.status, 409); assert.equal(r.body.needsConfirm, true); assert.match(r.body.error, /^Make Builder a Manager\?/);
  assert.equal((await get('Builder')).level, 'member', 'nothing changed without the confirmation');
  r = await edit(team.Captain, { level: 'lead' });
  assert.equal(r.status, 409); assert.match(r.body.error, /^Captain is the only Manager\./);
  assert.equal((await edit(team.Builder, { level: 'manager', confirm: true })).status, 200);
  assert.equal((await edit(team.Captain, { level: 'lead' })).status, 200, 'not the only Manager any more');
  r = await edit(team.Builder, { level: 'member' });
  assert.equal(r.status, 409, 'Builder is now the only Manager');
  assert.equal((await edit(team.Builder, { level: 'member', confirm: true })).status, 200);
  assert.equal((await edit(team.Captain, { level: 'manager', confirm: true })).status, 200);
});

test('no crew command can change a name, role or level, and an agent\'s token can\'t call Edit agent', async () => {
  const levels = async () => (await K.state()).agents.map((a) => `${a.name}:${a.roleKey}:${a.level}`).sort().join();
  const was = await levels();
  for (const body of [{ cmd: 'level', target: 'Builder', text: 'manager' }, { cmd: 'promote', target: 'Builder' }, { cmd: 'edit', name: 'Boss', level: 'manager' },
    { cmd: 'rename', text: 'Boss' }, { cmd: 'role', roleKey: 'manager', level: 'manager' }]) {
    const r = await K.crew(team.Builder, body);
    assert.ok(r.status >= 400, `${body.cmd} refused (${r.status})`);
  }
  const viaApi = await fetch(`${K.U}/api/agents/${team.Builder.id}/edit`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': K.agentToken(team.Builder.id) }, body: JSON.stringify({ level: 'manager', confirm: true }) });
  assert.equal(viaApi.status, 401);
  assert.equal(await levels(), was, 'nothing changed');
});

test('edit agent renames too: the name changes, the branch, worktree and notes stay', async () => {
  const before = await get('Builder');
  const r = await edit(team.Builder, { name: 'Backend' });
  assert.equal(r.status, 200); assert.deepEqual(r.body.changed, ['name']); assert.equal(r.body.restarted, false, 'a rename alone does not restart it');
  const after = (await K.state()).agents.find((a) => a.id === team.Builder.id);
  assert.deepEqual([after.name, after.branch, after.cwd], ['Backend', before.branch, before.cwd]);
  assert.equal((await edit(team.Builder, { name: 'architect' })).status, 400, 'another teammate\'s name');
  assert.equal((await edit(team.Builder, { name: 'Builder' })).status, 200);
});

test('rename project: the display name only; empty and duplicate names refused; logged', async () => {
  await K.api('POST', '/api/projects', { path: makeRepo(), name: 'Other' });
  const before = (await K.state()).projects.find((p) => p.id === PID);
  const agentsBefore = (await K.state()).agents.filter((a) => a.projectId === PID).map((a) => `${a.id}:${a.branch}:${a.cwd}`).sort();
  let r = await K.api('PATCH', `/api/projects/${PID}`, { name: '  ' });
  assert.equal(r.status, 400); assert.match(r.body.error, /name is required/);
  r = await K.api('PATCH', `/api/projects/${PID}`, { name: 'OTHER' });
  assert.equal(r.status, 400); assert.match(r.body.error, /already a project called "Other"/);
  r = await K.api('PATCH', `/api/projects/${PID}`, { name: 'Storefront' });
  assert.equal(r.status, 200);
  const s = await K.state(); const after = s.projects.find((p) => p.id === PID);
  assert.deepEqual([after.name, after.path], ['Storefront', before.path], 'only the name changed');
  assert.ok(fs.existsSync(path.join(REPO, '.keelfleet', 'roles')), '.keelfleet stays where it was');
  assert.deepEqual(s.agents.filter((a) => a.projectId === PID).map((a) => `${a.id}:${a.branch}:${a.cwd}`).sort(), agentsBefore, 'branches and worktrees unchanged');
  assert.ok(s.events.some((e) => e.text === 'Project "Shop" renamed to "Storefront"'));
  assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { name: 'storefront' })).status, 200, 'its own name in another case is fine');
  await sleep(10);
});
