// End-to-end tests for project housekeeping: relocating a moved folder, cleaning up leftovers.
// Each e2e file has its own server (test/harness.js), so the files run in parallel.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, git, until, TMP } = require('./harness');

let K, REPO;
test.before(async () => {
  REPO = makeRepo();
  K = await startServer();
  const p = await K.api('POST', '/api/projects', { path: REPO, name: 'features' });
  assert.equal(p.status, 200, JSON.stringify(p.body));
});
test.after(() => K && K.stop());

test('relocate: a moved project shows as missing, its folder is never re-created, and Relocate repairs agents and worktrees', async () => {
  const repo = makeRepo('keelfleet-move-');
  const p = (await K.api('POST', '/api/projects', { path: repo, name: 'mover' })).body;
  const a = (await K.api('POST', '/api/agents', { projectId: p.id, name: 'Mover', engine: 'fake' })).body;
  await until(async () => (await K.state()).prompts.some((x) => x.agentId === a.id), 15000, 'Mover prompt');
  await K.answerPrompts();
  await until(() => /Fake agent ready/.test(K.log(a.id)), 15000, 'Mover ready');
  const wt = (await K.agent('Mover')).cwd;
  assert.ok(fs.existsSync(wt), 'worktree made');
  await K.api('POST', `/api/agents/${a.id}/stop`);
  await until(async () => !(await K.agent('Mover')).live, 10000, 'stopped');

  const moved = `${repo}-moved`;
  fs.renameSync(repo, moved);
  const s = await K.state();
  assert.equal(s.projects.find((x) => x.id === p.id).missing, true, 'shown as missing');
  // Starting an agent or writing an event must not re-create the old folder.
  await K.api('POST', `/api/agents/${a.id}/start`);
  await until(async () => (await K.agent('Mover')).status === 'error', 10000, 'start fails');
  assert.match((await K.agent('Mover')).lastError, /missing/);
  assert.ok(!fs.existsSync(repo), 'the old folder was not re-created');

  fs.writeFileSync(path.join(moved, 'a-file.txt'), 'x');
  for (const [dir, why] of [['', /full path/], [`${moved}-nope`, /not found/], [REPO, /already the project "features"/], [path.join(moved, 'a-file.txt'), /not a folder/]]) {
    const r = await K.api('POST', `/api/projects/${p.id}/relocate`, { path: dir });
    assert.equal(r.status, 400, dir); assert.match(r.body.error, why);
  }
  const r = await K.api('POST', `/api/projects/${p.id}/relocate`, { path: moved });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after = await K.state();
  const p2 = after.projects.find((x) => x.id === p.id);
  assert.equal(p2.path, moved); assert.ok(!p2.missing);
  const m = after.agents.find((x) => x.id === a.id);
  assert.equal(m.cwd, path.join(moved, '.keelfleet', 'worktrees', 'mover'), 'agent folder follows the project');
  // git knows the worktree's new place: both sides of the link were repaired.
  assert.match(git(moved, 'worktree', 'list'), new RegExp(`${moved.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.keelfleet/worktrees/mover`));
  assert.equal(git(m.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'keelfleet/mover');
  assert.ok(after.events.some((e) => e.text.includes(`moved from ${repo} to ${moved}`)));
  await K.api('POST', `/api/agents/${a.id}/start`);
  await until(async () => (await K.agent('Mover')).live, 15000, 'starts again in the new place');
  await K.api('POST', `/api/agents/${a.id}/stop`);
  await until(async () => !(await K.agent('Mover')).live, 10000, 'stopped again');
});

test('clean up: leftover worktrees, agent branches and logs are listed and deleted on request; nothing else can be named', async () => {
  const repo = makeRepo('keelfleet-clean-');
  const p = (await K.api('POST', '/api/projects', { path: repo, name: 'cleaner' })).body;
  const keep = (await K.api('POST', '/api/agents', { projectId: p.id, name: 'Keeper', engine: 'custom', command: 'sleep 120' })).body;
  const gone = (await K.api('POST', '/api/agents', { projectId: p.id, name: 'Gone', engine: 'custom', command: 'sleep 120' })).body;
  await until(async () => { const s = await K.state(); return [keep.id, gone.id].every((id) => s.agents.find((x) => x.id === id).live); }, 15000, 'both running');
  const goneWt = path.join(repo, '.keelfleet', 'worktrees', 'gone');
  // Removing an agent and keeping its work leaves its worktree and branch; an older version left a log behind.
  assert.equal((await K.api('POST', `/api/agents/${gone.id}/remove`, { deleteWork: false })).status, 200);
  git(repo, 'branch', 'keelfleet/merged-one');
  git(repo, 'branch', 'feature/mine');
  fs.writeFileSync(path.join(K.DATA, 'logs', 'deadbeef0001.log'), 'old output');

  const l = await until(async () => { const r = (await K.api('GET', `/api/projects/${p.id}/leftovers`)).body; return r.worktrees && r.worktrees.length ? r : null; }, 10000, 'leftovers');
  assert.deepEqual(l.worktrees.map((w) => w.path), [goneWt]);
  assert.equal(l.worktrees[0].branch, 'keelfleet/gone');
  assert.deepEqual(l.branches.map((b) => b.name), ['keelfleet/gone', 'keelfleet/merged-one']);
  assert.equal(l.branches.find((b) => b.name === 'keelfleet/merged-one').merged, true);
  assert.ok(!l.branches.some((b) => b.name === 'keelfleet/keeper'), 'a current agent\'s branch is never a leftover');
  assert.ok(l.logs.files >= 1);

  const r = await K.api('POST', `/api/projects/${p.id}/cleanup`, {
    worktrees: [goneWt, path.join(repo, '.keelfleet', 'worktrees', 'keeper'), '/etc'],
    branches: ['keelfleet/gone', 'keelfleet/merged-one', 'feature/mine', 'main', 'keelfleet/keeper'],
    logs: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.worktrees, [goneWt]);
  assert.deepEqual(r.body.branches.sort(), ['keelfleet/gone', 'keelfleet/merged-one']);
  assert.ok(r.body.logs >= 1);
  assert.ok(!fs.existsSync(goneWt));
  assert.ok(fs.existsSync(path.join(repo, '.keelfleet', 'worktrees', 'keeper')), 'a current agent\'s worktree is kept');
  const branches = git(repo, 'branch', '--format=%(refname:short)').split('\n');
  for (const b of ['main', 'feature/mine', 'keelfleet/keeper']) assert.ok(branches.includes(b), `${b} kept`);
  assert.ok(!fs.existsSync(path.join(K.DATA, 'logs', 'deadbeef0001.log')));
  assert.ok(fs.existsSync(path.join(K.DATA, 'logs', `${keep.id}.log`)), 'a current agent\'s log is kept');
  const empty = (await K.api('GET', `/api/projects/${p.id}/leftovers`)).body;
  assert.equal(empty.worktrees.length + empty.branches.length, 0);
});

test('removing a project can also delete its agents\' worktrees and branches; its files stay', async () => {
  const repo = makeRepo('keelfleet-rmwork-');
  const p = (await K.api('POST', '/api/projects', { path: repo, name: 'rmwork' })).body;
  const a = (await K.api('POST', '/api/agents', { projectId: p.id, name: 'Worker', engine: 'custom', command: 'sleep 120' })).body;
  await until(async () => (await K.state()).agents.find((x) => x.id === a.id).live, 15000, 'running');
  const wt = path.join(repo, '.keelfleet', 'worktrees', 'worker');
  assert.ok(fs.existsSync(wt));
  assert.equal((await K.api('DELETE', `/api/projects/${p.id}`, { removeWork: true })).status, 200);
  await until(() => !fs.existsSync(wt), 10000, 'worktree removed');
  await until(() => !git(repo, 'branch', '--format=%(refname:short)').split('\n').includes('keelfleet/worker'), 10000, 'branch removed');
  assert.ok(fs.existsSync(path.join(repo, '.keelfleet', 'memory.md')), 'the project\'s own files stay');
});

test('a server started with a project whose folder is gone starts, shows it missing and never re-creates it', async () => {
  const DATA = fs.mkdtempSync(path.join(TMP, 'keelfleet-data-'));
  const here = makeRepo('keelfleet-here-'); const gone = path.join(TMP, `keelfleet-gone-${process.pid}-${Date.now()}`);
  fs.writeFileSync(path.join(DATA, 'state.json'), JSON.stringify({ projects: [
    { id: 'p1', name: 'here', path: here, policy: { route: 'captain' } }, { id: 'p2', name: 'gone', path: gone, policy: { route: 'captain' } }], agents: [], tasks: [], events: [] }));
  const K2 = await startServer({ data: DATA });
  try {
    const s = await K2.state();
    assert.deepEqual(s.projects.map((p) => [p.name, !!p.missing]), [['here', false], ['gone', true]]);
    assert.equal((await K2.api('PATCH', '/api/projects/p2', { name: 'gone too' })).status, 200, 'an event about it is logged without touching the disk');
    assert.ok(!fs.existsSync(gone), 'the missing folder was not re-created');
  } finally { await K2.stop(); }
});
