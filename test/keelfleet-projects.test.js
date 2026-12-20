// End-to-end tests with fake agents: projects, the project tree, onboarding, models, deleting, the access token.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { WebSocket } = require('ws');
const { TMP, DATA, REPO, sleep, api, state, agent, log, until, boot, stop, team, commit, answerOpenPrompts, cmd, useToken } = require('./keelfleet-team');

let PORT, U, H, server, PID;
test.before(async () => { ({ PORT, U, H, server } = await boot()); });
test.after(stop);

test('project and a team start a few seconds apart', async () => { PID = await team(); });

test('the team answers its startup questions', async () => { await until(async () => { await answerOpenPrompts(); const s = await state(); return !s.prompts.some((p) => p.status === 'open') && s.agents.every((a) => /GOT: /.test(log(a.id))); }, 30000, 'the team is briefed'); });

test('project tree: docs are listed by type and opened; anything outside the project is refused', async () => {
  fs.mkdirSync(path.join(REPO, 'docs', 'specs'), { recursive: true });
  fs.writeFileSync(path.join(REPO, 'docs', 'plan.md'), '# Plan\n');
  fs.writeFileSync(path.join(REPO, 'docs', 'specs', 'api.md'), '# API\n');
  fs.writeFileSync(path.join(REPO, 'NOTES.txt'), 'notes');
  fs.writeFileSync(path.join(REPO, 'app.js'), '// not a doc');
  const d = await api('GET', `/api/projects/${PID}/docs`);
  assert.equal(d.status, 200);
  const paths = d.body.map((x) => x.path);
  for (const p of ['.keelfleet/memory.md', '.keelfleet/lessons.md', 'docs/plan.md', 'docs/specs/api.md', 'NOTES.txt']) assert.ok(paths.includes(p), `${p} listed`);
  assert.equal(d.body.find((x) => x.path === '.keelfleet/memory.md').label, 'Shared memory');
  assert.ok(!paths.includes('app.js') && !paths.some((p) => p.includes('worktrees')), 'only docs, never agent worktrees');
  const r = await api('GET', `/api/projects/${PID}/doc?path=${encodeURIComponent('docs/plan.md')}`);
  assert.equal(r.status, 200); assert.equal(r.body.text, '# Plan\n');
  // escapes: parent dirs, absolute paths, non-docs, worktrees, symlinks pointing outside
  const outside = fs.mkdtempSync(path.join(TMP, 'keelfleet-out-')); fs.writeFileSync(path.join(outside, 'secret.md'), 'secret');
  fs.symlinkSync(path.join(outside, 'secret.md'), path.join(REPO, 'docs', 'link.md'));
  fs.mkdirSync(path.join(REPO, '.keelfleet', 'worktrees', 'builder'), { recursive: true }); fs.writeFileSync(path.join(REPO, '.keelfleet', 'worktrees', 'builder', 'wt.md'), 'x');
  for (const bad of ['../x.md', `${outside}/secret.md`, 'app.js', '.keelfleet/worktrees/builder/wt.md', 'docs/link.md', 'docs/missing.md', '']) {
    const b = await api('GET', `/api/projects/${PID}/doc?path=${encodeURIComponent(bad)}`);
    assert.equal(b.status, 400, `refused: ${bad}`); assert.ok(!JSON.stringify(b.body).includes('secret'));
  }
  const page = await fetch(`${U}/tree.js`); assert.equal(page.status, 200); assert.match(await page.text(), /KeelfleetTree/);
  assert.match(await (await fetch(`${U}/`)).text(), /src="\/tree\.js"/, 'the page loads the tree script');
});

test('project tree: folders and moves are saved on the server, per project', async () => {
  const t = (await api('POST', '/api/tasks', { projectId: PID, title: 'Tree task' })).body;
  const add = await api('POST', `/api/projects/${PID}/tree`, { op: 'folder.add', group: 'tasks', name: 'Sprint 1' });
  assert.equal(add.status, 200); const fid = add.body.folderId; assert.ok(fid);
  assert.equal((await api('POST', `/api/projects/${PID}/tree`, { op: 'move', item: `t:${t.id}`, to: `f:${fid}` })).status, 200);
  assert.equal((await api('POST', `/api/projects/${PID}/tree`, { op: 'folder.rename', id: fid, name: 'Sprint one' })).status, 200);
  let p = (await state()).projects.find((x) => x.id === PID);
  assert.deepEqual(p.tree.folders, [{ id: fid, group: 'tasks', name: 'Sprint one' }]);
  assert.equal(p.tree.place[`t:${t.id}`], fid);
  // bad changes are refused and change nothing
  const cap = await agent('Captain');
  assert.match((await api('POST', `/api/projects/${PID}/tree`, { op: 'move', item: `a:${cap.id}`, to: `f:${fid}` })).body.error, /Agents can only be moved within Agents/);
  assert.equal((await api('POST', `/api/projects/${PID}/tree`, { op: 'explode' })).status, 400);
  assert.equal((await api('POST', '/api/projects/nope/tree', { op: 'folder.add', group: 'tasks', name: 'x' })).status, 404);
  // saved to disk
  await until(() => { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')).projects.find((x) => x.id === PID).tree.place[`t:${t.id}`] === fid; } catch { return false; } }, 3000, 'tree saved');
  // deleting the task forgets its place
  await api('DELETE', `/api/tasks/${t.id}`);
  p = (await state()).projects.find((x) => x.id === PID);
  assert.equal(p.tree.place[`t:${t.id}`], undefined);
  assert.equal((await api('POST', `/api/projects/${PID}/tree`, { op: 'folder.remove', id: fid })).status, 200);
  assert.deepEqual((await state()).projects.find((x) => x.id === PID).tree.folders, []);
});

test('projects: create a blank project, rename it; each project has its own team, tasks and tree', async () => {
  const r = await api('POST', '/api/projects', { create: true, name: 'Side Quest' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const dir = path.join(DATA, 'projects', 'side-quest');
  assert.equal(r.body.path, dir); assert.equal(r.body.git, true, 'a git repo');
  assert.ok(fs.existsSync(path.join(dir, 'README.md')) && fs.existsSync(path.join(dir, '.keelfleet', 'memory.md')));
  assert.match(execFileSync('git', ['-C', dir, 'log', '--oneline'], { encoding: 'utf8' }), /Start project with Keelfleet/, 'with a first commit');
  assert.match((await api('POST', '/api/projects', { create: true, name: 'Side Quest' })).body.error, /already/);
  assert.match((await api('POST', '/api/projects', { create: true, name: '  ' })).body.error, /name is required/);
  const id2 = r.body.id;
  assert.equal((await api('PATCH', `/api/projects/${id2}`, { name: 'Side quest 2' })).status, 200);
  assert.equal((await api('PATCH', `/api/projects/${id2}`, { name: ' ' })).status, 400);
  const s = await state();
  assert.equal(s.projects.find((p) => p.id === id2).name, 'Side quest 2');
  assert.equal(s.projectsDir, path.join(DATA, 'projects'));
  // isolation: nothing of the first project shows up in the new one
  assert.equal(s.agents.filter((a) => a.projectId === id2).length, 0);
  assert.equal(s.tasks.filter((t) => t.projectId === id2).length, 0);
  await api('POST', `/api/projects/${id2}/tree`, { op: 'folder.add', group: 'docs', name: 'Only here' });
  const s2 = await state();
  assert.deepEqual(s2.projects.find((p) => p.id === id2).tree.folders.map((f) => f.name), ['Only here']);
  assert.ok(!s2.projects.find((p) => p.id === PID).tree.folders.some((f) => f.name === 'Only here'), 'trees are per project');
  // a task can't be assigned to a teammate from another project
  const qa = await agent('QA');
  assert.equal((await api('POST', '/api/tasks', { projectId: id2, title: 'x', agentId: qa.id })).status, 400);
});

test('shared teammates move between projects; others cannot; removing a project keeps shared ones', async () => {
  const other = (await api('POST', '/api/projects', { create: true, name: 'Moon base' })).body;
  const mk = await api('POST', '/api/agents', { projectId: PID, name: 'Navigator', roleKey: 'manager', engine: 'fake', shared: true });
  assert.equal(mk.status, 200); assert.equal(mk.body.shared, true);
  const nav = mk.body;
  await until(async () => (await agent('Navigator')).live, 15000, 'Navigator live');
  const t = (await api('POST', '/api/tasks', { projectId: PID, title: 'Chart a course', agentId: nav.id })).body;
  const qa = await agent('QA');
  assert.match((await api('POST', `/api/agents/${qa.id}/move`, { projectId: other.id })).body.error, /isn't shared/);
  assert.equal((await api('POST', `/api/agents/${nav.id}/move`, { projectId: 'nope' })).status, 400);
  const mv = await api('POST', `/api/agents/${nav.id}/move`, { projectId: other.id });
  assert.equal(mv.status, 200, JSON.stringify(mv.body));
  let s = await state();
  const moved = s.agents.find((a) => a.id === nav.id);
  assert.equal(moved.projectId, other.id);
  const task = s.tasks.find((x) => x.id === t.id);
  assert.deepEqual([task.agentId, task.status], [null, 'todo'], 'its open task went back to the old board');
  await until(async () => { const a = (await state()).agents.find((x) => x.id === nav.id); return a.live && a.cwd && a.cwd.startsWith(other.path); }, 20000, 'restarted in the new project');
  // name clash in the target
  await api('POST', `/api/agents/${qa.id}/share`, { shared: true });
  await api('POST', '/api/agents', { projectId: other.id, name: 'QA', roleKey: 'qa', engine: 'fake' });
  assert.match((await api('POST', `/api/agents/${qa.id}/move`, { projectId: other.id })).body.error, /already has a teammate called QA/);
  await api('POST', `/api/agents/${qa.id}/share`, { shared: false });
  // removing Moon base: Navigator (shared) moves to the first remaining project; its QA is removed
  const del = await api('DELETE', `/api/projects/${other.id}`);
  assert.deepEqual(del.body.moved, ['Navigator']);
  s = await state();
  assert.ok(!s.projects.some((p) => p.id === other.id));
  assert.equal(s.agents.find((a) => a.id === nav.id).projectId, s.projects[0].id);
  assert.equal(s.agents.filter((a) => a.name === 'QA').length, 1, 'the non-shared QA of the removed project is gone');
  assert.ok(fs.existsSync(other.path), 'files stay on disk');
  await api('POST', `/api/agents/${nav.id}/remove`);
});

test('onboarding: the sample project loads with its files, a stopped team, tasks and a folder', async () => {
  const r = await api('POST', '/api/projects/sample', { engine: 'fake' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.sample, true); assert.equal(r.body.git, true);
  assert.equal(r.body.path, path.join(DATA, 'projects', 'keelfleet-sample'));
  assert.ok(fs.existsSync(path.join(r.body.path, 'src', 'todo.js')));
  assert.match(fs.readFileSync(path.join(r.body.path, '.keelfleet', 'memory.md'), 'utf8'), /Every change comes with a test/);
  const s = await state();
  const team = s.agents.filter((a) => a.projectId === r.body.id);
  assert.deepEqual(team.map((a) => a.name), ['Captain', 'Builder', 'QA']);
  assert.ok(team.every((a) => !a.live && !a.queued), 'nothing starts until the user presses Resume');
  assert.equal(team.find((a) => a.name === 'Captain').shared, true);
  const tasks = s.tasks.filter((t) => t.projectId === r.body.id);
  assert.equal(tasks.length, 5);
  assert.deepEqual(tasks.filter((t) => t.status === 'done').length, 1);
  const p = s.projects.find((x) => x.id === r.body.id);
  assert.deepEqual(p.tree.folders.map((f) => f.name), ['Next release']);
  assert.equal(Object.keys(p.tree.place).length, 2, 'two tasks filed in it');
  // a second sample gets its own folder; unknown engines are refused
  const r2 = await api('POST', '/api/projects/sample', { engine: 'fake' });
  assert.equal(r2.body.path, path.join(DATA, 'projects', 'keelfleet-sample-2'));
  assert.match(r2.body.name, /\(2\)/);
  assert.equal((await api('POST', '/api/projects/sample', { engine: 'nope' })).status, 400);
  for (const x of [r.body, r2.body]) await api('DELETE', `/api/projects/${x.id}`);
  const page = await (await fetch(`${U}/`)).text();
  assert.match(page, /id="dlg-welcome"/); assert.match(page, /src="\/onboarding\.js"/);
  assert.match(await (await fetch(`${U}/onboarding.js`)).text(), /KeelfleetOnboarding/);
});

test('model per agent: chosen in the new-agent flow, passed when spawning, changed later; never a key', async () => {
  assert.match((await api('POST', '/api/agents', { projectId: PID, name: 'Bad model', engine: 'fake', model: 'x; rm -rf ~' })).body.error, /model name/);
  const r = await api('POST', '/api/agents', { projectId: PID, name: 'Modeler', roleKey: 'developer', engine: 'fake', model: 'sonnet-test' });
  assert.equal(r.status, 200); assert.equal(r.body.model, 'sonnet-test');
  const a = r.body;
  await until(() => /--model 'sonnet-test'/.test(log(a.id)), 15000, 'spawned with the model flag');
  const s = await state();
  assert.equal(s.agents.find((x) => x.id === a.id).model, 'sonnet-test', 'shown in state for the card');
  assert.equal(s.engines.fake.models, true); assert.equal(s.engines.shell.models, false);
  assert.ok(!JSON.stringify(s).match(/api[_-]?key/i), 'no API keys anywhere in state');
  // change the model: the agent restarts with the new one
  await until(async () => (await agent('Modeler')).live, 15000, 'live');
  assert.equal((await api('POST', `/api/agents/${a.id}/model`, { model: 'opus-test' })).status, 200);
  await until(() => /--model 'opus-test'/.test(log(a.id)), 20000, 'restarted with the new model');
  assert.equal((await agent('Modeler')).model, 'opus-test');
  assert.equal((await api('POST', `/api/agents/${a.id}/model`, { model: '$(id)' })).status, 400);
  assert.match((await api('POST', `/api/agents/${a.id}/model`, { engine: 'shell', model: 'x' })).body.error, /doesn't take a model/);
  // a new engine with its model in one step
  assert.equal((await api('POST', `/api/agents/${a.id}/model`, { engine: 'fake2', model: 'other-model' })).status, 200);
  const b = await agent('Modeler');
  assert.deepEqual([b.engine, b.model], ['fake2', 'other-model']);
  await until(() => /-m 'other-model'/.test(log(a.id)), 20000, 'restarted on the new engine with its own flag');
  await api('POST', `/api/agents/${a.id}/remove`);
  const page = await (await fetch(`${U}/`)).text();
  assert.match(page, /id="ag-model"/); assert.match(page, /id="dlg-ai"/); assert.doesNotMatch(page, /api[ _-]?key"/i);
  assert.match(await (await fetch(`${U}/models.js`)).text(), /KeelfleetModels/);
});

test('the browser helper for "Needs you" is served; the solar system view is gone', async () => {
  const r = await fetch(`${U}/attention.js`);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); assert.match(await r.text(), /KeelfleetAttention/);
  assert.notEqual((await fetch(`${U}/constellation.js`)).status, 200, 'no longer served');
  const page = await (await fetch(`${U}/`)).text();
  assert.match(page, /id="theme-toggle"/); assert.doesNotMatch(page, /s-cine-toggle|constellation/);
});

test('delete project: needs the typed name, refuses unsafe folders, then stops agents and deletes the folder', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'keelfleet-del-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'keep-me.txt'), 'data');
  const p = (await api('POST', '/api/projects', { path: dir, name: 'doomed' })).body;
  const a = (await api('POST', '/api/agents', { projectId: p.id, name: 'Doomed Dev', roleKey: 'developer', engine: 'fake' })).body;
  await until(async () => (await agent('Doomed Dev')).live, 15000, 'agent live');
  await until(() => fs.existsSync(path.join(dir, '.keelfleet', 'worktrees', 'doomed-dev')), 15000, 'worktree');

  // No name, or the wrong name: nothing happens.
  let r = await api('DELETE', `/api/projects/${p.id}`, { deleteFiles: true });
  assert.equal(r.status, 400); assert.match(r.body.error, /Type the project name "doomed"/);
  r = await api('DELETE', `/api/projects/${p.id}`, { deleteFiles: true, confirmName: 'Doomed' });
  assert.equal(r.status, 400);
  assert.ok(fs.existsSync(path.join(dir, 'keep-me.txt')));
  assert.ok((await state()).projects.some((x) => x.id === p.id));

  // A folder inside another project is never deleted; plain Remove still keeps files.
  const sub = path.join(REPO, 'nested'); fs.mkdirSync(sub, { recursive: true }); require('child_process').execFileSync('git', ['init', '-q'], { cwd: sub }); // a repository of its own: a part of one isn't taken (N21)
  const n = (await api('POST', '/api/projects', { path: sub, name: 'nested' })).body;
  r = await api('DELETE', `/api/projects/${n.id}`, { deleteFiles: true, confirmName: 'nested' });
  assert.equal(r.status, 400); assert.match(r.body.error, /inside another project/);
  r = await api('DELETE', `/api/projects/${n.id}`);
  assert.equal(r.status, 200); assert.equal(r.body.deleted, false);
  assert.ok(fs.existsSync(sub)); fs.rmSync(sub, { recursive: true, force: true });

  // Confirmed: agents stop, the project and its agents leave the state, and the folder and logs are gone.
  r = await api('DELETE', `/api/projects/${p.id}`, { deleteFiles: true, confirmName: 'doomed' });
  assert.equal(r.status, 200); assert.equal(r.body.deleted, true);
  assert.ok(!fs.existsSync(dir), 'project folder deleted');
  assert.ok(!fs.existsSync(path.join(DATA, 'logs', `${a.id}.log`)), 'agent log deleted');
  const st = await state();
  assert.ok(!st.projects.some((x) => x.id === p.id)); assert.ok(!st.agents.some((x) => x.id === a.id));
  assert.ok(st.projects.some((x) => x.id === PID), 'other projects untouched');
  assert.ok(fs.existsSync(REPO));
  assert.equal((await api('DELETE', `/api/projects/${p.id}`, { deleteFiles: true, confirmName: 'doomed' })).status, 404);
});

test('M5–M7: compact state file, slim state pushes, full task on request, logs and work removed with an agent', async () => {
  // state.json is written compactly
  await sleep(500);
  assert.ok(!fs.readFileSync(path.join(DATA, 'state.json'), 'utf8').includes('\n  '), 'compact JSON');

  // A task with many comments: pushes carry the latest 20 and the count; GET /api/tasks/:id has them all.
  const t = (await api('POST', '/api/tasks', { projectId: PID, title: 'Chatty task' })).body;
  for (let i = 0; i < 25; i++) await api('POST', `/api/tasks/${t.id}/comments`, { text: `note ${i}` });
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, ['keelfleet', `key.${H}`]);
  const pushes = [];
  ws.onmessage = (m) => { const x = JSON.parse(m.data); if (x.type === 'state') pushes.push(x.state); };
  await new Promise((r) => { ws.onopen = r; });
  await api('POST', `/api/tasks/${t.id}/comments`, { text: 'note 25' });
  const push = await until(() => pushes.find((s) => (s.tasks || []).some((x) => x.id === t.id && x.commentCount === 26)), 5000, 'state push');
  ws.close();
  assert.equal(push.events, undefined, 'events are streamed, not pushed with every state');
  const slim = push.tasks.find((x) => x.id === t.id);
  assert.equal(slim.comments.length, 20); assert.equal(slim.comments.at(-1).text, 'note 25');
  assert.ok(Array.isArray((await state()).events), 'GET /api/state still has events');
  const full = await api('GET', `/api/tasks/${t.id}`);
  assert.equal(full.body.comments.length, 26); assert.equal(full.body.comments[0].text, 'note 0');
  assert.equal((await api('GET', '/api/tasks/nope')).status, 404);

  // Removing an agent deletes its terminal log; "delete its work" removes its worktree and branch too.
  const keep = (await api('POST', '/api/agents', { projectId: PID, name: 'Keeper', roleKey: 'developer', engine: 'fake' })).body;
  const drop = (await api('POST', '/api/agents', { projectId: PID, name: 'Dropper', roleKey: 'developer', engine: 'fake' })).body;
  await until(async () => (await agent('Keeper'))?.live && (await agent('Dropper'))?.live, 20000, 'both live');
  await until(() => log(keep.id) && log(drop.id), 5000, 'logs written');
  const wtKeep = (await agent('Keeper')).cwd, wtDrop = (await agent('Dropper')).cwd;
  assert.equal((await api('POST', `/api/agents/${keep.id}/remove`, {})).status, 200);
  assert.equal((await api('POST', `/api/agents/${drop.id}/remove`, { deleteWork: true })).status, 200);
  await until(() => !fs.existsSync(path.join(DATA, 'logs', `${keep.id}.log`)) && !fs.existsSync(path.join(DATA, 'logs', `${drop.id}.log`)), 10000, 'logs removed');
  await until(() => !fs.existsSync(wtDrop), 10000, 'worktree removed');
  const branches = () => execFileSync('git', ['branch', '--list'], { cwd: REPO, encoding: 'utf8' });
  await until(() => !/keelfleet\/dropper/.test(branches()), 10000, 'branch removed'); // the folder goes first, then the branch
  assert.match(branches(), /keelfleet\/keeper/);
  assert.ok(fs.existsSync(wtKeep), 'without deleteWork the worktree stays');
});

test('M3, M13, L6, L9: engine change restarts, merge goes to the start branch, removal closes requests, answers reach stopped agents', async () => {
  const crewAs = async (who, body) => {
    const tokens = JSON.parse(fs.readFileSync(path.join(DATA, 'agent-tokens.json'), 'utf8'));
    const r = await fetch(U + '/api/crew', { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': tokens[who.id] }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const answerPrompts = async (name) => { for (const pr of (await state()).prompts.filter((x) => x.agentName === name && x.status === 'open')) await api('POST', `/api/prompts/${pr.id}/answer`, { option: '1' }); };
  const m = (await api('POST', '/api/agents', { projectId: PID, name: 'Mergy', roleKey: 'developer', engine: 'fake' })).body;
  const live = await until(async () => { const x = await agent('Mergy'); return x && x.live && x.cwd && fs.existsSync(x.cwd) ? x : null; }, 20000, 'Mergy live');
  assert.equal(live.baseBranch, 'main');

  // M3: a new engine through "Update role" is a real switch: stopped, handed off and restarted on the new CLI.
  assert.equal((await api('POST', `/api/agents/${m.id}/role`, { engine: 'nope' })).status, 400);
  assert.equal((await api('POST', `/api/agents/${m.id}/role`, { engine: 'fake2' })).status, 200);
  await until(async () => { const x = await agent('Mergy'); return x.engine === 'fake2' && x.live; }, 20000, 'restarted on fake2');
  assert.match(fs.readFileSync(path.join(REPO, '.keelfleet', 'agents', 'mergy.md'), 'utf8'), /HAND-OFF: switched from Fake to Fake Two/);

  // M13: work that started from main isn't merged into another checked-out branch unless you choose it.
  fs.writeFileSync(path.join(live.cwd, 'merged.txt'), 'hi');
  execFileSync('git', ['add', 'merged.txt'], { cwd: live.cwd });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'add merged.txt'], { cwd: live.cwd });
  // Earlier tests leave files in the shared repo: commit them, so the main folder is clean for merging.
  execFileSync('git', ['add', '-A'], { cwd: REPO });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'tidy'], { cwd: REPO });
  execFileSync('git', ['checkout', '-q', '-b', 'side'], { cwd: REPO });
  try {
    let r = await api('POST', `/api/agents/${m.id}/merge`);
    assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.canInto, 'side', JSON.stringify(r.body)); assert.match(r.body.error, /started from main/);
    assert.ok(!fs.existsSync(path.join(REPO, 'merged.txt')), 'nothing merged');
    r = await api('POST', `/api/agents/${m.id}/merge`, { into: 'no-such-branch' });
    assert.equal(r.status, 409, 'an unknown branch is refused'); assert.match(r.body.error, /no branch called no-such-branch/);
    r = await api('POST', `/api/agents/${m.id}/merge`, { into: 'side' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(fs.existsSync(path.join(REPO, 'merged.txt')), 'merged into side, as chosen');
  } finally { execFileSync('git', ['checkout', '-q', 'main'], { cwd: REPO }); }
  assert.ok(!fs.existsSync(path.join(REPO, 'merged.txt')), 'main untouched');

  // L9: answering a stopped agent restarts it with the answer typed in.
  assert.equal((await crewAs(live, { cmd: 'ask', text: 'Which port?' })).status, 200);
  await api('POST', `/api/agents/${m.id}/stop`);
  await until(async () => !(await agent('Mergy')).live, 15000, 'stopped');
  const qid = (await state()).questions.find((x) => x.agentName === 'Mergy' && x.status === 'open').id;
  assert.equal((await api('POST', `/api/questions/${qid}/answer`, { text: 'Use 8080' })).status, 200);
  await until(async () => (await agent('Mergy')).live, 20000, 'restarted');
  await until(async () => { await answerPrompts('Mergy'); return /GOT: Messages? that arrived while you were away.*Answer from the human to your question "Which port\?": Use 8080/.test(log(m.id).replace(/\r?\n/g, '')); }, 20000, 'answer typed');

  // L6: removing it closes its open question and the merge request for its work.
  assert.equal((await crewAs(live, { cmd: 'ask', text: 'Still there?' })).status, 200);
  const t = (await api('POST', '/api/tasks', { projectId: PID, title: 'Mergy work', agentId: m.id })).body;
  assert.equal((await api('PATCH', `/api/tasks/${t.id}`, { status: 'done' })).status, 200);
  const cap = await agent('Captain');
  assert.equal((await crewAs(cap, { cmd: 'merge', taskId: t.id })).status, 200);
  const mr = (await state()).merges.find((x) => x.taskId === t.id && x.status === 'open');
  assert.ok(mr, 'merge request open');
  assert.equal((await api('POST', `/api/agents/${m.id}/remove`, {})).status, 200);
  const s = await state();
  assert.ok(!s.questions.some((x) => x.agentName === 'Mergy' && x.status === 'open'), 'question closed');
  assert.equal(s.merges.find((x) => x.id === mr.id).status, 'closed');
  assert.equal((await api('POST', `/api/merges/${mr.id}/approve`)).status, 404);
});

test('M2, M9: deleting a task tells its agent and is logged; unknown tasks are 404; agents show their real branch', async () => {
  const s0 = await state();
  const b = s0.agents.find((x) => x.name === 'Builder');
  assert.equal(b.branch, `keelfleet/${b.slug}`, 'the snapshot carries the branch the agent works on');
  const t = (await api('POST', '/api/tasks', { projectId: PID, title: 'Doomed task', agentId: b.id })).body;
  assert.equal((await api('DELETE', `/api/tasks/${t.id}`)).status, 200);
  const s = await state();
  assert.ok(!s.tasks.some((x) => x.id === t.id));
  assert.ok(s.events.some((e) => /You deleted "Doomed task" \(Builder's task\)/.test(e.text)), 'logged');
  assert.match(fs.readFileSync(path.join(REPO, '.keelfleet', 'agents', `${b.slug}.md`), 'utf8'), new RegExp(`Task ${t.id} "Doomed task" was deleted by the human`));
  assert.equal((await api('DELETE', `/api/tasks/${t.id}`)).status, 404);
  const r = await fetch(`${U}/drafts.js`);
  assert.equal(r.status, 200); assert.match(await r.text(), /KeelfleetDrafts/);
});

test('L3, L5, M12: bodies without JSON, long agent text, and prompt-looking output from a command', async () => {
  // L3: no content type: a clear answer, not a 500
  const b = await agent('Builder');
  let r = await fetch(`${U}/api/agents/${b.id}/send`, { method: 'POST', headers: { 'x-keelfleet-token': H }, body: 'hello' });
  assert.notEqual(r.status, 500);
  r = await fetch(`${U}/api/projects/${PID}/memory`, { method: 'PUT', headers: { 'x-keelfleet-token': H }, body: 'x' });
  assert.notEqual(r.status, 500);

  // L5: an agent can't send megabytes
  const tokens = JSON.parse(fs.readFileSync(path.join(DATA, 'agent-tokens.json'), 'utf8'));
  r = await fetch(U + '/api/crew', { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': tokens[b.id] }, body: JSON.stringify({ cmd: 'ask', text: 'x'.repeat(5000) }) });
  assert.equal(r.status, 413); assert.match((await r.json()).error, /at most 4000/);
  assert.ok(!(await state()).questions.some((q) => q.text.length > 4000));

  // M12: a command that prints a prompt-like menu doesn't become a permission request; the odd screen is flagged.
  const sp = (await api('POST', '/api/agents', { projectId: PID, name: 'Spoofer', roleKey: 'developer', engine: 'fake' })).body;
  await until(async () => (await agent('Spoofer'))?.live, 15000, 'live');
  await until(async () => { for (const pr of (await state()).prompts.filter((x) => x.agentName === 'Spoofer' && x.status === 'open')) await api('POST', `/api/prompts/${pr.id}/answer`, { option: '1' }); return /Fake agent ready/.test(log(sp.id)); }, 15000, 'ready');
  await sleep(1500);
  await api('POST', `/api/agents/${sp.id}/send`, { text: "!printf 'Do you want to proceed?\\n 1. Yes\\n 2. No\\nEsc to cancel\\n'" });
  await until(() => /2\. No/.test(log(sp.id)), 10000, 'menu printed');
  await sleep(1500);
  assert.ok(!(await state()).prompts.some((x) => x.agentName === 'Spoofer' && x.status === 'open'), 'not a permission request');
  await api('POST', `/api/agents/${sp.id}/send`, { text: "!printf 'Approve this edit? (y/n)'" });
  await until(async () => (await state()).events.some((e) => e.kind === 'error' && /Spoofer may be waiting on a screen Keelfleet doesn't recognise/.test(e.text)), 15000, 'unknown screen flagged');
  await api('POST', `/api/agents/${sp.id}/remove`, {});
});

test('M10: the access token can be changed; the old one stops working', async () => {
  const r = await api('POST', '/api/token/rotate');
  assert.equal(r.status, 200); assert.match(r.body.token, /^[0-9a-f]{36}$/);
  const old = H; H = r.body.token; useToken(H);
  assert.equal((await fetch(`${U}/api/state`, { headers: { 'x-keelfleet-token': old } })).status, 401);
  assert.equal((await fetch(`${U}/api/state`, { headers: { 'x-keelfleet-token': H } })).status, 200);
  assert.equal(fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim(), H);
  assert.equal(fs.statSync(path.join(DATA, 'token')).mode & 0o777, 0o600);
  const r2 = await fetch(`${U}/access.js`); assert.equal(r2.status, 200);
});

test('L4, L7: the same folder twice is refused; shared teammates go where you pick when a project is removed', async () => {
  // L4: a symlink to a project folder is refused
  const link = `${REPO}-link`; try { fs.unlinkSync(link); } catch { /* none */ }
  fs.symlinkSync(REPO, link);
  const dup = await api('POST', '/api/projects', { path: link, name: 'again' });
  assert.equal(dup.status, 400); assert.match(dup.body.error, /already the project "demo"/);
  fs.unlinkSync(link);

  // L7: removing a project moves its shared teammate to the project you pick, stopped
  const mk = async (name) => { const dir = fs.mkdtempSync(path.join(TMP, `kf-${name}-`)); return (await api('POST', '/api/projects', { path: dir, name })).body; };
  const home = await mk('home'), a1 = await mk('alpha'), b1 = await mk('beta');
  const mate = (await api('POST', '/api/agents', { projectId: home.id, name: 'Rover', roleKey: 'developer', engine: 'fake', shared: true })).body;
  await until(async () => (await agent('Rover'))?.live, 15000, 'Rover live');
  assert.equal((await api('DELETE', `/api/projects/${home.id}`, { moveSharedTo: 'nope' })).status, 400);
  assert.equal((await api('DELETE', `/api/projects/${home.id}`, { moveSharedTo: b1.id })).status, 200);
  await sleep(1500);
  const rv = await agent('Rover');
  assert.equal(rv.projectId, b1.id, 'moved where you chose, not the first project');
  assert.equal(rv.live, false, 'stopped, not restarted there');
  assert.ok((await state()).events.some((e) => /Rover moved to "beta" \(stopped/.test(e.text)));
  await api('POST', `/api/agents/${mate.id}/remove`, {});
  for (const p of [a1, b1]) await api('DELETE', `/api/projects/${p.id}`);
});

test('an agent whose CLI has no conversation to continue is started fresh with its notes and briefing', async () => {
  const a = (await api('POST', '/api/agents', { projectId: PID, name: 'Stale', roleKey: 'developer', engine: 'stale' })).body;
  await until(async () => (await agent('Stale')).live, 15000, 'first start');
  await api('POST', `/api/agents/${a.id}/stop`);
  await until(async () => !(await agent('Stale')).live, 15000, 'stopped');
  fs.writeFileSync(path.join(DATA, 'logs', `${a.id}.log`), ''); // only look at what happens from here

  // Start resumes the CLI, which says there's nothing to continue and quits; Keelfleet starts it fresh.
  await api('POST', `/api/agents/${a.id}/start`);
  await until(() => /no conversation to continue; starting fresh/.test(log(a.id)), 15000, 'fresh restart');
  const st = await until(async () => { const x = await agent('Stale'); return x.live ? x : null; }, 15000, 'live again');
  assert.notEqual(st.status, 'error'); assert.ok(!st.lastError);
  const s = await state();
  assert.ok(s.events.some((e) => /Stale had no conversation to continue, so it was started fresh/.test(e.text)), 'event logged');
  assert.ok(!s.events.some((e) => e.kind === 'error' && /Stale could not start/.test(e.text)), 'not failed');
  // Its startup prompt goes to the Captain; answer it so the briefing is typed.
  const pr = await until(async () => (await state()).prompts.find((x) => x.agentName === 'Stale' && x.status === 'open'), 15000, 'startup prompt');
  assert.equal((await api('POST', `/api/prompts/${pr.id}/answer`, { option: '1' })).status, 200);
  await until(() => /GOT: You are Stale/.test(log(a.id)), 20000, 'briefing');
  await until(() => /GOT: Your previous conversation could not be found.*\.keelfleet\/agents\/stale\.md/.test(log(a.id).replace(/\r?\n/g, '')), 20000, 'fresh-start note with notes path');
  await api('POST', `/api/agents/${a.id}/stop`);
});
