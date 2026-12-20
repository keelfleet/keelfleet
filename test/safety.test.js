// End-to-end tests for undoing deletes (tasks, removed projects) and for backups, download and restore of
// Keelfleet's state. Own server (test/harness.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, until } = require('./harness');

let K, REPO, PID;
test.before(async () => {
  REPO = makeRepo();
  K = await startServer();
  PID = (await K.api('POST', '/api/projects', { path: REPO, name: 'safety' })).body.id;
});
test.after(() => K && K.stop());

test('undo a task delete: it comes back to "to do", still assigned; the browser never sees trash data', async () => {
  const a = (await K.api('POST', '/api/agents', { projectId: PID, name: 'Builder', engine: 'custom', command: 'sleep 300' })).body;
  const t = (await K.api('POST', '/api/tasks', { projectId: PID, title: 'Fix the login page', detail: 'Keep the old URL', agentId: a.id })).body;
  await K.api('POST', `/api/tasks/${t.id}/comments`, { text: 'remember the redirect' });
  const del = await K.api('DELETE', `/api/tasks/${t.id}`);
  assert.equal(del.status, 200); assert.ok(del.body.undo, 'an undo id');
  let s = await K.state();
  assert.ok(!s.tasks.some((x) => x.id === t.id));
  const item = s.trash.find((x) => x.id === del.body.undo);
  assert.deepEqual([item.kind, item.label, item.projectId], ['task', 'Fix the login page', PID]);
  assert.equal(item.data, undefined, 'no data in the snapshot');
  const r = await K.api('POST', `/api/trash/${del.body.undo}/restore`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  s = await K.state();
  const back = s.tasks.find((x) => x.id === t.id);
  assert.deepEqual([back.status, back.agentId, back.detail], ['todo', a.id, 'Keep the old URL']);
  assert.equal(back.comments[0].text, 'remember the redirect');
  assert.ok(!s.trash.some((x) => x.id === del.body.undo), 'out of the trash');
  assert.ok(s.events.some((e) => /You brought back "Fix the login page" \(to do/.test(e.text)));
  assert.equal((await K.api('POST', `/api/trash/${del.body.undo}/restore`)).status, 404, 'only once');
});

test('undo removing a project: teammates (stopped, with new tokens), tasks and lessons come back; a deleted folder can\'t', async () => {
  const repo = makeRepo('keelfleet-undo-');
  const p = (await K.api('POST', '/api/projects', { path: repo, name: 'comeback' })).body;
  const a = (await K.api('POST', '/api/agents', { projectId: p.id, name: 'Helper', engine: 'custom', command: 'sleep 300' })).body;
  await until(async () => (await K.agent('Helper')).live, 15000, 'running');
  const t = (await K.api('POST', '/api/tasks', { projectId: p.id, title: 'Ship it' })).body;
  const oldToken = K.agentToken(a.id);
  const del = await K.api('DELETE', `/api/projects/${p.id}`, {});
  assert.equal(del.status, 200); assert.ok(del.body.undo);
  await until(async () => !(await K.state()).agents.some((x) => x.id === a.id), 5000, 'agent gone');
  // the same folder added again blocks the undo, with a reason
  const again = (await K.api('POST', '/api/projects', { path: repo, name: 'squatter' })).body;
  let r = await K.api('POST', `/api/trash/${del.body.undo}/restore`);
  assert.equal(r.status, 409); assert.match(r.body.error, /now the project "squatter"/);
  await K.api('DELETE', `/api/projects/${again.id}`, {});
  r = await K.api('POST', `/api/trash/${del.body.undo}/restore`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = await K.state();
  assert.ok(s.projects.some((x) => x.id === p.id && x.name === 'comeback'));
  const back = s.agents.find((x) => x.id === a.id);
  assert.equal(back.status, 'stopped'); assert.ok(!back.live);
  assert.ok(s.tasks.some((x) => x.id === t.id));
  const newToken = K.agentToken(a.id);
  assert.ok(newToken && newToken !== oldToken, 'a new token');
  assert.equal((await K.crew(back, { cmd: 'note', text: 'back again' })).status, 200, 'crew works for it');
  // removing with the folder deleted: nothing to undo
  const gone = makeRepo('keelfleet-undo-gone-');
  const g = (await K.api('POST', '/api/projects', { path: gone, name: 'goner' })).body;
  const d2 = await K.api('DELETE', `/api/projects/${g.id}`, { deleteFiles: true, confirmName: 'goner' });
  assert.equal(d2.status, 200); assert.equal(d2.body.undo, null);
});

test('backups: take one, restore it (agents stop, a safety copy is kept), and restore the safety copy back', async () => {
  const before = (await K.api('POST', '/api/backups')).body.name;
  assert.match(before, /^state-.*\.json$/);
  const t = (await K.api('POST', '/api/tasks', { projectId: PID, title: 'Made after the backup' })).body;
  const helper = (await K.state()).agents.find((x) => x.name === 'Builder');
  await K.api('POST', `/api/agents/${helper.id}/start`);
  await until(async () => (await K.agent('Builder')).live, 15000, 'Builder running');
  const list = (await K.api('GET', '/api/backups')).body;
  assert.ok(list.some((b) => b.name === before && b.size > 0 && b.at > 0));

  let r = await K.api('POST', '/api/restore', { backup: before });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.safety, /^state-.*\.json$/);
  let s = await K.state();
  assert.ok(!s.tasks.some((x) => x.id === t.id), 'the task made after the backup is gone');
  assert.ok(s.agents.every((x) => !x.live), 'every agent stopped');
  assert.ok(s.events.some((e) => e.text.includes(`restored from the backup ${before}`)));
  r = await K.api('POST', '/api/restore', { backup: r.body.safety });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  s = await K.state();
  assert.ok(s.tasks.some((x) => x.id === t.id), 'the safety copy brings it back');
});

test('download a copy and restore from it; bad input is refused and changes nothing', async () => {
  const res = await fetch(`${K.U}/api/export`, { headers: { 'x-keelfleet-token': K.H } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition'), /attachment; filename="keelfleet-state-\d{4}-\d\d-\d\d\.json"/);
  const copy = await res.json();
  assert.equal(copy.keelfleetExport, 1);
  const tokens = JSON.parse(fs.readFileSync(path.join(K.DATA, 'agent-tokens.json'), 'utf8'));
  const text = JSON.stringify(copy);
  for (const tok of Object.values(tokens)) assert.ok(!text.includes(tok), 'no agent token in the copy');
  assert.ok(!text.includes(K.H), 'no access token in the copy');

  const t = (await K.api('POST', '/api/tasks', { projectId: PID, title: 'Not in the copy' })).body;
  for (const [body, why] of [[{ state: { hello: 1 } }, /not Keelfleet state/], [{ backup: '../token' }, /Not a backup name/], [{}, /not Keelfleet state/]]) {
    const r = await K.api('POST', '/api/restore', body);
    assert.equal(r.status, 400, JSON.stringify(body)); assert.match(r.body.error, why);
  }
  assert.ok((await K.state()).tasks.some((x) => x.id === t.id), 'a refused restore changes nothing');
  const unauth = await fetch(`${K.U}/api/restore`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: copy }) });
  assert.equal(unauth.status, 401);
  const r = await K.api('POST', '/api/restore', { state: copy });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = await K.state();
  assert.ok(!s.tasks.some((x) => x.id === t.id));
  assert.ok(s.events.some((e) => e.text.includes('restored from a downloaded copy')));
});

test('Recently deleted: "Delete now" removes an item for good; the snapshot lists a removed project with its folder', async () => {
  const t = (await K.api('POST', '/api/tasks', { projectId: PID, title: 'Gone for good' })).body;
  const del = await K.api('DELETE', `/api/tasks/${t.id}`);
  const other = makeRepo();
  const p2 = (await K.api('POST', '/api/projects', { path: other, name: 'other' })).body;
  const pdel = await K.api('DELETE', `/api/projects/${p2.id}`, {});
  let s = await K.state();
  const pitem = s.trash.find((x) => x.id === pdel.body.undo);
  assert.equal(fs.realpathSync(pitem.path), fs.realpathSync(other), 'a removed project shows its folder');
  assert.equal(pitem.data, undefined);
  const r = await K.api('DELETE', `/api/trash/${del.body.undo}`);
  assert.equal(r.status, 200);
  s = await K.state();
  assert.ok(!s.trash.some((x) => x.id === del.body.undo), 'out of the trash');
  assert.ok(s.trash.some((x) => x.id === pdel.body.undo), 'the other item stays');
  assert.ok(s.events.some((e) => e.text === 'You deleted task "Gone for good" for good'));
  assert.equal((await K.api('POST', `/api/trash/${del.body.undo}/restore`)).status, 404, 'nothing to restore');
  assert.equal((await K.api('DELETE', `/api/trash/${del.body.undo}`)).status, 404);
  assert.equal((await K.api('DELETE', `/api/trash/${pdel.body.undo}`)).status, 200);
});
