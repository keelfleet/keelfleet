// End-to-end tests for shared work (Part G) with fake CLIs and real git branches: slices built at once, the warning
// about files with two owners, the integration and its conflicts, no review of one's own work, the one event about an
// idle teammate, and proposals for one more. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, git, until, sleep, GIT_ENV } = require('./harness');

const CLAUDE = { bin: 'node', chatStart: `node ${path.join(__dirname, 'fake-structured.js')} -p {flags}`, cliHelp: '--effort --strict-mcp-config --tools --settings --model' };
let K, PID, REPO, TOP; const T = {};
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const no = async (p, status, re) => { const r = await p; assert.equal(r.status, status, JSON.stringify(r.body)); assert.match(r.body.error, re); };
const heard = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events.filter((e) => e.type === 'message' && e.role !== 'agent').map((e) => e.text).join('\n====\n');
const hears = (a, re) => until(async () => re.test(await heard(a)), 15000, `${a.name} hears ${re}`);
const times = async (a, re) => ((await heard(a)).match(new RegExp(re.source, 'g')) || []).length;
const tasks = async () => (await K.state()).tasks; const task = async (id) => (await tasks()).find((t) => t.id === id); const titled = async (t) => (await tasks()).find((x) => x.title === t && x.status !== 'cancelled');
const agents = async () => (await K.state()).agents; const calm = () => until(async () => (await agents()).every((a) => !a.working && !a.queued), 20000, 'everyone calm');
const write = (a, files, msg) => { for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(a.cwd, f)), { recursive: true }); fs.writeFileSync(path.join(a.cwd, f), text); } if (msg) for (const x of [['add', '-A'], ['commit', '-qm', msg]]) execFileSync('git', x, { cwd: a.cwd, env: { ...process.env, ...GIT_ENV } }); };
const slice = (to, title, files, more = {}) => K.crew(T.Captain, { cmd: 'task.add', to, title, files, ...more });
const done = (a, text = 'built; tests pass', more = {}) => K.crew(a, { cmd: 'done', text, ...more });
// QA tests each slice by itself as soon as it is finished (H8).
const tested = async (title) => { const t = await titled(title); await ok(K.crew(T.QA, { cmd: 'comment', taskId: t.id, text: 'PASS: ran its tests. No tests: src/api/a.js' })); };
const refresh = async () => { for (const a of await agents()) if (T[a.name]) T[a.name] = a; };
const plan = async (size) => { await ok(K.crew(T.Captain, { cmd: 'propose', text: 'Builder', plan: '1. x', size })); const p = (await K.state()).projects.find((x) => x.id === PID).teamPlans.at(-1); await ok(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: true })); };
const proposal = async () => (await K.state()).projects.find((x) => x.id === PID).teamPlans.find((x) => x.status === 'open');

test.before(async () => {
  REPO = makeRepo(); fs.writeFileSync(path.join(REPO, 'README.md'), 'start\n'); execFileSync('git', ['add', '-A'], { cwd: REPO }); execFileSync('git', ['commit', '-qm', 'readme'], { cwd: REPO, env: { ...process.env, ...GIT_ENV } });
  K = await startServer({ engines: { claude: CLAUDE }, env: { KEELFLEET_WAKE_MS: '200', KEELFLEET_CHECK_QUIET_MS: '60000', KEELFLEET_FRESH_WAIT_MS: '3000' } });
  PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'shared' }))).id;
  for (const [name, roleKey] of [['Captain', 'manager'], ['Architect', 'lead'], ['Critic', 'reviewer'], ['Builder', 'developer'], ['QA', 'qa']]) T[name] = await ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey }));
  await until(async () => (await agents()).every((a) => a.live), 30000, 'all up'); await calm(); await refresh();
  TOP = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Bookmarks app', agentId: T.Captain.id })); await calm();
});
test.after(() => K && K.stop());

test('G5: a small goal, or one of unknown size, is not split', async () => {
  await no(slice('Builder', 'API', 'src/'), 409, /--size medium/); await plan('small'); await no(slice('Builder', 'API', 'src/', { size: 'large' }), 409, /small/); await plan('medium'); await calm();
});
test('G1, G2, G5: slices go to a developer and an idle lead at once; the Critic and QA are refused; two owners of a file are warned about', async () => {
  for (const x of ['Critic', 'QA']) await no(slice(x, 'API', 'src/'), 409, /can't build a slice/); await no(slice('Builder', 'API', '../x'), 400, /inside the project/);
  await ok(slice('Builder', 'API', 'src/api/, src/db.js')); await until(async () => (await K.state()).events.some((e) => /Architect has no task while work remains/.test(e.text)), 10000, 'the Captain is told'); await calm(); await K.api('POST', `/api/agents/${T.Captain.id}/send`, { text: 'thanks', track: false }); await hears(T.Captain, /Architect \([^\n]* has no task, while/); assert.match((await heard(T.Captain)).split('\n====\n').find((x) => /Architect \([^\n]* has no task, while/.test(x)), /Builder ended its turn|thanks/, 'T8: with other news, not in a turn of its own'); await calm(); await K.api('POST', `/api/agents/${T.Captain.id}/send`, { text: 'thanks again', track: false }); await calm(); await sleep(800); assert.equal(await times(T.Captain, /Architect \([^\n]* no task, while/), 1, 'once (G3)');
  const r = await ok(slice('Architect', 'Web page', 'public/, src/db.js'));
  assert.match(r.message, /WARNING: slice \w+ "API" \(Builder\) claims the same files: src\/db\.js/);
  let a = await titled('API'); let w = await titled('Web page'); assert.deepEqual([a.status, w.status], ['doing', 'doing']); assert.deepEqual(w.clashes[0].files, ['src/db.js']); assert.match(a.detail, /You own only: src\/api\/, src\/db\.js/);
  assert.ok((await K.state()).events.some((e) => /Two open slices claim the same files/.test(e.text)));
  await no(K.api('PATCH', `/api/tasks/${a.id}`, { agentId: T.Critic.id }), 409, /can't build a slice/);
  await ok(K.crew(T.Captain, { cmd: 'cmd', text: `cancel ${w.id}` })); const r2 = await ok(slice('Architect', 'Web page', 'public/')); assert.doesNotMatch(r2.message, /WARNING/); a = await titled('API'); assert.equal(a.clashes, undefined);
});
test('G3, H12: the Captain is never told that the Critic or QA has no task', async () => {
  await calm(); await K.api('POST', `/api/agents/${T.Captain.id}/send`, { text: 'thanks', track: false }); await calm(); await sleep(800);
  assert.equal(await times(T.Captain, /(Critic|QA) \(/), 0, 'the Critic and QA wait by design');
});
test('G6: a finished slice waits for the others, its builder is free, and a file outside it is pointed out', async () => {
  const a = await titled('API'); write(T.Builder, { 'src/api/a.js': '1\n', 'README.md': 'api\n' }); await no(done(T.Builder), 409, /Commit your work first/);
  write(T.Builder, {}, 'api'); const r = await ok(done(T.Builder)); assert.match(r.message, /waits for the other slices/);
  const t = await task(a.id); assert.deepEqual([t.status, t.stage], ['review', 'integrate']); assert.ok(t.comments.some((c) => /outside its slice: README\.md/.test(c.text)));
  for (const x of [T.Critic, T.Captain]) await no(K.crew(x, { cmd: 'approve', taskId: a.id }), 409, /together with the others/);
  await no(K.crew(T.Captain, { cmd: 'integrate' }), 409, /Not finished yet: \w+ "Web page"/); await no(K.crew(T.Builder, { cmd: 'integrate' }), 403, /Only the Captain/);
  await ok(slice('Builder', 'Docs', 'docs/')); assert.equal((await titled('Docs')).status, 'doing', 'the builder goes on'); await ok(K.crew(T.Captain, { cmd: 'cmd', text: `cancel ${(await titled('Docs')).id}` })); await calm();
});
test('G6: a merge conflict is named and goes back to one slice; the rest stays merged, and the fix goes in', async () => {
  write(T.Architect, { 'public/index.html': 'hi\n', 'README.md': 'web\n' }, 'web'); await ok(done(T.Architect));
  await hears(T.QA, /Please test slice \w+ "API" by Builder; the others are still building/); await no(K.crew(T.Captain, { cmd: 'integrate' }), 409, /QA is still testing/); assert.equal(await times(T.Captain, /All slices are finished/), 0);
  await tested('API'); await tested('Web page'); await hears(T.Captain, /All slices are finished and tested: .*Run crew integrate/);
  await no(K.crew(T.Captain, { cmd: 'integrate' }), 409, /"Web page" conflicts in README\.md with "API": sent back to Architect/);
  const w = await titled('Web page'); assert.equal(w.status, 'doing'); assert.ok(!w.failed, 'a conflict is not a failed review'); await hears(T.Architect, /merge conflict in README\.md with Builder's slice "API".*git merge keelfleet\/builder/);
  assert.equal(git(T.Captain.cwd, 'status', '--porcelain', '--untracked-files=no'), '', 'no half merge left'); assert.ok(fs.existsSync(path.join(T.Captain.cwd, 'src/api/a.js')));
  try { git(T.Architect.cwd, 'merge', 'keelfleet/builder'); } catch { /* the conflict */ } write(T.Architect, { 'README.md': 'api and web\n' }, 'merge'); await ok(done(T.Architect)); await tested('Web page');
  const r = await ok(K.crew(T.Captain, { cmd: 'integrate' })); assert.match(r.message, /Merged 2 slices into keelfleet\/captain/); assert.equal(fs.readFileSync(path.join(T.Captain.cwd, 'README.md'), 'utf8'), 'api and web\n');
  assert.deepEqual((await task(w.id)).comments.filter((c) => /outside/.test(c.text)).length > 0, true); assert.equal((await task(w.id)).stage, 'integrated');
});
test('G2, G6: the whole is reviewed once, by someone who built none of it; sending a slice back reopens it', async () => {
  const it = (await tasks()).find((t) => t.integration); assert.deepEqual([...it.builtBy].sort(), [T.Builder.id, T.Architect.id].sort());
  await ok(done(T.Captain, 'all of it; npm test: 4 pass', { taskId: it.id })); let t = await until(async () => { const x = await task(it.id); return x.stage === 'reviewer' ? x : null; }, 10000, 'in review'); assert.equal(t.reviewerId, T.Critic.id, 'not the Architect, who built a part');
  for (const cmd of ['approve', 'reject']) await no(K.crew(T.Architect, { cmd, taskId: it.id, text: 'x' }), 403, /You built a part of this/);
  const w = await titled('Web page'); await ok(K.crew(T.Captain, { cmd: 'reject', taskId: w.id, text: 'the title is missing' })); assert.equal((await task(w.id)).status, 'doing'); assert.equal((await task(it.id)).status, 'doing', 'the whole waits for it');
  write(T.Architect, { 'public/index.html': '<title>hi</title>\n' }, 'title'); await ok(done(T.Architect)); await tested('Web page'); await ok(K.crew(T.Captain, { cmd: 'integrate' })); assert.equal((await tasks()).filter((x) => x.integration).length, 1, 'the same task again');
  await ok(done(T.Captain, 'npm test: 4 pass', { taskId: it.id })); await until(async () => (await task(it.id)).stage === 'reviewer', 10000, 'in review again');
  await until(async () => (await K.crew(T.Critic, { cmd: 'comment', taskId: it.id, text: 'PASS: read it' })).status === 200, 5000, 'verdict'); await no(K.crew(T.Critic, { cmd: 'approve', taskId: it.id }), 409, /QA is still checking/); await ok(K.crew(T.QA, { cmd: 'comment', taskId: it.id, text: 'PASS: the whole app, once. No tests: src/api/a.js' })); await ok(K.crew(T.Critic, { cmd: 'approve', taskId: it.id }));
  const all = await tasks(); assert.equal(all.find((x) => x.id === it.id).status, 'done'); for (const n of ['API', 'Web page']) assert.equal((await titled(n)).status, 'done', n); await hears(T.Captain, /"Integrate "Bookmarks app"" was approved/);
});
test('G5: no more than the number you chose build at once; the next starts when one finishes', async () => {
  assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { policy: { builders: 0 } })).status, 400); await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { builders: 1 } })); await calm(); await plan('large');
  await ok(slice('Builder', 'One', 'a/')); const r = await ok(slice('Architect', 'Two', 'b/')); assert.match(r.message, /fewer than 1 are building/); assert.equal((await titled('Two')).status, 'todo');
  write(T.Builder, { 'a/x.js': '1\n' }, 'a'); await ok(done(T.Builder)); await until(async () => (await titled('Two')).status === 'doing', 8000, 'the next one starts');
  await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { builders: 3 } }));
});
test('G4: one more teammate only when nobody is free, with a cost, and only after Accept', async () => {
  await no(K.crew(T.Captain, { cmd: 'grow', why: 'the search page' }), 409, /Builder is free/); await ok(slice('Builder', 'Three', 'c/')); await ok(slice('Builder', 'Four', 'd/')); await calm();
  await hears(T.Captain, /nobody suitable is free.*crew grow/); await no(K.crew(T.Builder, { cmd: 'grow', why: 'x' }), 403, /Only the Captain/);
  const before = (await agents()).length; const r = await ok(K.crew(T.Captain, { cmd: 'grow', why: 'the search page' })); assert.match(r.message, /Builder 2, a new developer, roughly \$/); let p = await proposal(); assert.equal(p.kind, 'grow'); assert.match(p.estimate, /tokens/);
  assert.equal((await agents()).length, before, 'nobody joined yet'); await no(K.crew(T.Captain, { cmd: 'grow', why: 'again' }), 409, /already waiting/);
  await ok(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: false, note: 'too dear' })); await hears(T.Captain, /said no to Builder 2 joining: too dear/); assert.equal((await agents()).length, before);
  await ok(K.crew(T.Captain, { cmd: 'grow', why: 'the search page' })); p = await proposal(); await ok(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: true }));
  const b2 = (await agents()).find((a) => a.name === 'Builder 2'); assert.deepEqual([b2.projectId, b2.roleKey, b2.live], [PID, 'developer', false]); await hears(T.Captain, /Builder 2 \(Developer\) has joined/);
});
test('G4: an idle shared teammate of another project comes before a new one; a busy one does not move', async () => {
  await ok(slice('Builder 2', 'Five', 'e/')); await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { builders: 5 } }));
  const other = (await ok(K.api('POST', '/api/projects', { path: makeRepo(), name: 'elsewhere' }))).id; const dana = await ok(K.api('POST', '/api/agents', { projectId: other, name: 'Dana', roleKey: 'developer', shared: true })); await until(async () => (await agents()).some((a) => a.id === dana.id && a.live && !a.working), 15000, 'Dana is idle');
  const r = await ok(K.crew(T.Captain, { cmd: 'grow', why: 'more' })); assert.match(r.message, /Dana, an idle shared teammate from "elsewhere"/); const p = await proposal(); assert.equal((await agents()).find((a) => a.id === dana.id).projectId, other, 'still there');
  const busy = await ok(K.api('POST', '/api/tasks', { projectId: other, title: 'Own work', agentId: dana.id })); await no(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: true }), 409, /busy now/);
  await ok(K.api('DELETE', `/api/tasks/${busy.id}`)); await until(async () => !(await agents()).find((a) => a.id === dana.id).working, 10000, 'idle again'); await ok(K.api('POST', `/api/projects/${PID}/plans/${p.id}`, { accept: true }));
  assert.equal((await agents()).find((a) => a.id === dana.id).projectId, PID);
});
