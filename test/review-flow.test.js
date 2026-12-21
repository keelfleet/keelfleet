// End-to-end tests for the pre-release review. Each has a server of its own, with fakes instead of
// the AI CLIs. The ids are historical (see CONTRIBUTING.md).
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { WebSocket } = require('ws');
const { startServer, makeRepo, git, until, sleep } = require('./harness'); const { lacks } = require('./can');

const { ROOT, FAKE, tmp, now, claude, ok, open, saved, raw, wsOpen } = require('./review-kit');

test.describe('the pre-launch review, end to end', { concurrency: 4 }, () => {
  test('W1, W2, W6, W9: no token, another site or another name gets nothing, however the address is written', async (t) => {
    const { K, PID } = await open(t); const tok = { 'x-keelfleet-token': K.H };
    for (const p of ['/api/state', '/API/state', '/Api/state/', '/aPi/backups']) assert.equal((await raw(K, 'GET', p)).status, 401, p);
    for (const p of ['/API/agents', '/api/AGENTS']) assert.equal((await raw(K, 'POST', p, {}, JSON.stringify({ projectId: PID, name: 'Evil', engine: 'custom', command: 'id' }))).status, 401, p);
    assert.equal((await K.state()).agents.length, 0);
    assert.equal((await raw(K, 'GET', '/api/state', { ...tok, host: 'evil.example' })).status, 403, 'DNS rebinding'); assert.equal((await raw(K, 'GET', '/', { host: 'evil.example' })).status, 403);
    assert.equal((await raw(K, 'POST', `/api/projects/${PID}/pause`, { ...tok, origin: 'http://evil.example' }, '{}')).status, 403);
    assert.equal((await raw(K, 'GET', '/api/state', { ...tok, host: `localhost:${K.PORT}` })).status, 200);
    const page = await raw(K, 'GET', '/'); assert.equal(page.status, 200); assert.equal(page.headers['x-frame-options'], 'DENY'); assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/); assert.equal(page.headers['referrer-policy'], 'no-referrer'); assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.equal((await wsOpen(K, K.H, { origin: 'http://evil.example' })).open, false); assert.equal((await wsOpen(K, K.H, { headers: { host: 'evil.example' } })).open, false);
    const { ws } = await wsOpen(K); const gone = new Promise((r) => ws.on('close', r)); ws.send('x'.repeat(1.1e6)); await Promise.race([gone, sleep(5000).then(() => { throw new Error('a message of 1.1 MB was accepted'); })]); assert.equal((await K.api('GET', '/api/state')).status, 200, 'a message that is too big ends that connection only');
    const broken = await wsOpen(K); const over = new Promise((r) => broken.ws.on('close', r)); broken.ws._socket.write(Buffer.from([0xff, 0xff, 0, 0, 0, 0])); await Promise.race([over, sleep(5000).then(() => { throw new Error('a malformed message was accepted'); })]); assert.equal((await K.api('GET', '/api/state')).status, 200, 'nor does a malformed one'); assert.ok(!(await K.state()).events.some((e) => /unexpected error/.test(e.text)));
  });
  test('W1: every route of the API needs the dashboard\'s token, in every spelling', async (t) => {
    const { K, T } = await open(t, { team: { Dev: 'developer' } }); const js = (d) => fs.readdirSync(path.join(ROOT, d), { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && e.name.endsWith('.js')).map((e) => path.join(e.parentPath, e.name));
    const src = [path.join(ROOT, 'server.js'), ...js('lib')].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const routes = [...src.matchAll(/\bapp\.(get|post|put|patch|delete|use)\(\s*(\[[^\]]+\]|'[^']+')/g)].flatMap(([, m, p]) => [...p.matchAll(/'([^']+)'/g)].map((x) => [m === 'use' ? 'POST' : m.toUpperCase(), x[1]])).filter(([, p]) => p.startsWith('/api/') && p !== '/api/crew');
    assert.ok(routes.length > 50, `${routes.length} routes found`); assert.equal((src.match(/\bapp\.(get|post|put|patch|delete|use|all)\([^,]*\/api\//g) || []).length, (src.match(/\bapp\.(get|post|put|patch|delete|use)\(\s*(\['|')\/api\//g) || []).length, 'every route is written in a way this test can read'); assert.ok(!/\bapp\.route\(|express\.Router\(/.test(src), 'routes are declared in one way, so this list is complete');
    const agentToken = JSON.parse(fs.readFileSync(path.join(K.DATA, 'agent-tokens.json'), 'utf8'))[T.Dev.id]; assert.ok(agentToken);
    const spell = { plain: (p) => p, upper: (p) => p.replace('/api', '/API'), mixed: (p) => p.replace(/[a-z]/g, (c, i) => (i % 2 ? c.toUpperCase() : c)), slash: (p) => `${p}/`, slashes: (p) => `${p}//`, double: (p) => `/${p}`, inner: (p) => p.replace('/api/', '/api//'), dot: (p) => `/x/..${p}`, encoded: (p) => p.replace('/api', '/%61pi'), encodedSlash: (p) => p.replace('/api/', '/api%2F'), query: (p) => `${p}?token=${K.H}`, semicolon: (p) => p.replace('/api', '/api;x') };
    const before = JSON.stringify((await K.state()).projects); const bad = [];
    const with_ = { none: {}, wrong: { 'x-keelfleet-token': 'x'.repeat(K.H.length) }, empty: { 'x-keelfleet-token': '' }, agent: { 'x-keelfleet-token': agentToken }, agentOwn: { 'x-keelfleet-agent-token': agentToken } };
    for (const [m, r] of routes) for (const [s, f] of Object.entries(spell)) for (const [who, h] of Object.entries(with_)) {
      if (s !== 'plain' && who !== 'none' && who !== 'agent') continue; const p = f(r.replace(/:\w+/g, 'abc')); const { status } = await raw(K, m, p, h, m === 'GET' ? undefined : '{}');
      if (!(status === 401 || (s === 'dot' && status === 404))) bad.push(`${m} ${p} (${who}): ${status}`);
    }
    assert.deepEqual(bad, []); assert.equal(JSON.stringify((await K.state()).projects), before);
    for (const p of ['/API/state', '/api/state/', '/Api/crew', '/api/crew/']) assert.equal((await raw(K, 'GET', p, { 'x-keelfleet-token': K.H })).status, 404, `${p}: one spelling only`);
    assert.equal((await raw(K, 'POST', '/api/crew', {}, '{"cmd":"tasks"}')).status, 401); assert.equal((await raw(K, 'POST', '/api/crew', { 'x-keelfleet-agent-token': 'nope' }, '{"cmd":"tasks"}')).status, 401);
    for (const q of [null, '', 'wrong', agentToken]) { const { got, open: up } = await wsOpen(K, q, {}, `/ws?token=${K.H}`); // S13: nor does the token count in an address
      assert.equal(up, false, 'W9: refused before there is a connection'); assert.equal(got.length, 0, `WebSocket with ${q || 'no token'}`); }
  });
  test('W2: KEELFLEET_ALLOWED_HOSTS names other addresses', async (t) => { const { K } = await open(t, { env: { KEELFLEET_ALLOWED_HOSTS: 'my-mac.local' } }); assert.equal((await raw(K, 'GET', '/api/state', { host: 'my-mac.local:4777', 'x-keelfleet-token': K.H })).status, 200); });

  test('W5: a plan with a role called "constructor" is refused, and a saved one is repaired', async (t) => {
    const { K, T, PID } = await open(t, { team: { Cap: 'manager' } }); await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Goal', agentId: T.Cap.id })); const r = await K.crew(T.Cap, { cmd: 'propose', text: 'constructor', plan: 'do it', size: 'small' });
    for (const x of (await K.state()).projects[0].teamPlans || []) for (const y of x.roles) assert.notEqual(y.roleKey, 'constructor', JSON.stringify(r.body)); assert.notEqual((await K.api('POST', '/api/agents', { projectId: PID, name: 'X', engine: 'constructor' })).status, 200);
    const data = saved({ agents: [{ id: 'a1', name: 'Cap', roleKey: 'manager', level: 'manager' }], tasks: [] }); const f = path.join(data, 'state.json'); const s = JSON.parse(fs.readFileSync(f, 'utf8')); s.projects[0].teamPlans = [{ id: 'p1', status: 'open', at: 1, by: 'a1', roles: [{ roleKey: 'constructor', name: 'X' }, { roleKey: 'qa', name: 'Y' }] }]; fs.writeFileSync(f, JSON.stringify(s));
    const { K: again } = await open(t, { data }); assert.deepEqual((await again.state()).projects[0].teamPlans[0].roles.map((x) => x.roleKey), ['developer', 'qa']);
  });
  test('W3: the server notes which process works in a folder', async (t) => {
    const { K, T } = await open(t, { team: { Dev: 'developer' } }); const dir = path.join(K.DATA, 'identities'); const mine = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))).find((x) => x.agent === 'Dev');
    assert.ok(Number.isInteger(mine.pid) && mine.pid > 1, JSON.stringify(Object.keys(mine))); process.kill(mine.pid, 0); assert.ok(T.Dev);
  });
  test('W10: a WebSocket can\'t name a file through an agent\'s id', async (t) => {
    const { K } = await open(t, { team: { Dev: 'developer' } }); fs.writeFileSync(path.join(K.DATA, 'other.screen'), JSON.stringify({ data: 'NOT-FOR-YOU' })); fs.mkdirSync(path.join(K.DATA, 'logs'), { recursive: true }); fs.writeFileSync(path.join(K.DATA, 'logs', 'ghost.screen'), JSON.stringify({ data: 'NOT-FOR-YOU' }));
    const { ws, got } = await wsOpen(K); for (const agentId of ['../other', 'ghost', { toString: 'x' }, '__proto__']) ws.send(JSON.stringify({ type: 'attach', agentId })); ws.send(JSON.stringify({ type: 'chat-subscribe', agentId: K.api && (await K.agent('Dev')).id }));
    await until(() => got.some((m) => m.includes('chat-history')), 5000, 'the last message is answered'); await sleep(300); assert.ok(!got.some((m) => /NOT-FOR-YOU|scrollback/.test(m))); assert.equal((await K.api('GET', '/api/state')).status, 200); ws.close();
  });
  // A commit that arrives while the search runs: a stand-in for gitleaks makes it.
  test('memory, notes and the log that an agent turned into links read and change nothing elsewhere', async (t) => {
    const { K, T, PID, REPO, said } = await open(t, { team: { Dev: 'developer' } }); const away = path.join(tmp('kf-away-'), 'secret.md'); fs.writeFileSync(away, '- SECRET5 stays here\n');
    const own = [path.join(REPO, '.keelfleet', 'memory.md'), path.join(REPO, '.keelfleet', 'agents', 'dev.md'), path.join(REPO, '.keelfleet', 'log.md')]; for (const f of own) { assert.ok(fs.existsSync(f), f); fs.rmSync(f); fs.symlinkSync(away, f); }
    const r = await K.crew(T.Dev, { cmd: 'remember', text: 'WRITTEN5' }); assert.equal(r.status, 409); await K.crew(T.Dev, { cmd: 'note', text: 'WRITTEN5' }); assert.equal(fs.readFileSync(away, 'utf8'), '- SECRET5 stays here\n');
    const n = await K.api('GET', `/api/agents/${T.Dev.id}/notes`); assert.ok(!JSON.stringify(n.body).includes('SECRET5')); for (const u of ['memory', 'lessons']) assert.ok(!JSON.stringify((await K.api('GET', `/api/projects/${PID}/${u}`)).body).includes('SECRET5'), u);
    const x = await K.api('POST', '/api/agents', { projectId: PID, name: 'New', roleKey: 'developer', engine: 'claude' }); if (x.status === 200) { await until(async () => (await said(x.body)).length, 15000, 'its brief'); assert.ok(!(await said(x.body)).some((m) => m.includes('SECRET5')), 'nor in a brief'); }
    assert.equal(fs.readFileSync(away, 'utf8'), '- SECRET5 stays here\n', 'nor did the log of what happened since go there');
    const bad = makeRepo(); const there = tmp('kf-away-'); for (const f of ['memory.md', 'lessons.md']) fs.writeFileSync(path.join(there, f), 'x'); fs.symlinkSync(there, path.join(bad, '.keelfleet')); const add = await K.api('POST', '/api/projects', { path: bad, name: 'linked' }); assert.equal(add.status, 400, JSON.stringify(add.body)); assert.ok(!(await K.state()).projects.some((p) => p.name === 'linked'), 'nor is such a project added'); assert.deepEqual(fs.readdirSync(there), ['lessons.md', 'memory.md'], 'and nothing is made there');
  });
  test('an agent whose folder became a link works nowhere else, and nothing is written there', async (t) => {
    const { K, T, PID, REPO } = await open(t, { team: { Dev: 'developer' } }); await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { route: 'human' } })); const out = tmp('kf-home-'); fs.writeFileSync(path.join(out, 'private.txt'), 'x'); const { cwd, id } = T.Dev; fs.renameSync(cwd, `${cwd}-aside`); fs.symlinkSync(out, cwd);
    await ok(K.api('POST', `/api/agents/${id}/send`, { text: `!perm cat ${out}/private.txt` })); const p = await until(async () => (await K.state()).prompts.find((x) => x.status === 'open'), 10000, 'the human is asked'); assert.equal(p.risk, 'high'); await ok(K.api('POST', `/api/prompts/${p.id}/answer`, { option: 'deny' }));
    fs.writeFileSync(path.join(out, '.env'), 'K=1'); await ok(K.api('POST', `/api/agents/${id}/send`, { text: '!perm cat .env' })); await until(async () => (await K.state()).events.some((e) => /\.env file/.test(e.text)), 10000, 'an .env there is not its own, so it is refused'); fs.rmSync(path.join(out, '.env'));
    await ok(K.api('POST', `/api/agents/${id}/stop`)); await until(async () => !(await K.agent('Dev')).live, 10000, 'stopped'); await K.api('POST', `/api/agents/${id}/start`); const x = await until(async () => { const a = await K.agent('Dev'); return a.lastError && !a.live ? a : null; }, 10000, 'it doesn\'t start'); assert.match(x.lastError, /is a link/); assert.deepEqual(fs.readdirSync(out), ['private.txt']); assert.ok(REPO);
    assert.throws(() => require('../lib/skills').place(cwd, '.claude/skills', [{ name: 'abc', version: '1', files: [{ path: 'SKILL.md', data: 'eA==' }] }], [], REPO), /linked folder/);
  });
  test('when git can\'t say whether an agent has uncommitted work, that is said, and nothing is merged', async (t) => {
    const { K, REPO, T, work } = await open(t, { team: { Dev: 'developer' }, env: { KEELFLEET_GIT_LOOK_MS: '800' } }); const a = T.Dev; work(a, 'one.js'); const pipe = path.join(a.cwd, '.gitignore'); execFileSync('mkfifo', [pipe]);
    const r = await K.api('POST', `/api/agents/${a.id}/merge`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /can't tell whether .*isn't an ordinary file/); assert.ok(!fs.existsSync(path.join(REPO, 'one.js')));
    fs.rmSync(pipe); await ok(K.api('POST', `/api/agents/${a.id}/merge`, {})); assert.ok(fs.existsSync(path.join(REPO, 'one.js')));
  });
  test('G23: what was searched is what is merged and pushed; G25, S08: a search that fails merges nothing', async (t) => {
    const bin = path.join(tmp('kf-gl-'), 'gitleaks'); const note = `${bin}.dir`; fs.writeFileSync(bin, `#!/bin/sh\nif [ -f "${note}" ]; then cd "$(cat "${note}")" && rm "${note}" && echo 1 > late.js && git add -A && git -c user.name=t -c user.email=t@t.example commit -q -m late; fi\nif [ -f "${bin}.bad" ]; then exit 3; fi\necho '[]'\n`, { mode: 0o755 });
    const { K, REPO, T, work } = await open(t, { team: { Dev: 'developer' }, env: { KEELFLEET_GITLEAKS: bin } }); const remote = tmp('kf-remote-'); git(remote, 'init', '-q', '--bare'); git(REPO, 'remote', 'add', 'origin', remote);
    const a = T.Dev; const files = (dir, ref) => git(dir, 'ls-tree', '-r', '--name-only', ref).split('\n');
    work(a, 'one.js'); fs.writeFileSync(note, a.cwd); const p = await ok(K.api('POST', `/api/agents/${a.id}/push`, {})); assert.ok(!fs.existsSync(note), 'the late commit was made'); assert.ok(files(remote, p.branch).includes('one.js')); assert.ok(!files(remote, p.branch).includes('late.js'), 'it was not pushed'); assert.equal(git(REPO, 'rev-parse', '--abbrev-ref', `${p.branch}@{upstream}`), `origin/${p.branch}`);
    git(a.cwd, 'rm', '-q', 'late.js'); git(a.cwd, 'commit', '-q', '-m', 'undo'); fs.writeFileSync(note, a.cwd); await ok(K.api('POST', `/api/agents/${a.id}/merge`, {})); assert.ok(!fs.existsSync(note)); assert.ok(files(REPO, 'main').includes('one.js')); assert.ok(!files(REPO, 'main').includes('late.js'), 'it was not merged');
    git(a.cwd, 'rm', '-q', 'late.js'); git(a.cwd, 'commit', '-q', '-m', 'undo'); work(a, 'three.js'); git(REPO, 'checkout', '-q', '-b', 'elsewhere'); fs.writeFileSync(note, a.cwd); await ok(K.api('POST', `/api/agents/${a.id}/merge`, { into: 'main' })); assert.ok(files(REPO, 'main').includes('three.js')); assert.ok(!files(REPO, 'main').includes('late.js'), 'nor into a branch that is not checked out'); git(REPO, 'checkout', '-q', 'main');
    fs.writeFileSync(`${bin}.bad`, ''); work(a, 'two.js'); const r = await K.api('POST', `/api/agents/${a.id}/merge`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /gitleaks is installed but failed.*KEELFLEET_GITLEAKS=off/s); assert.ok(!files(REPO, 'main').includes('two.js'));
    const q = await K.api('POST', `/api/agents/${a.id}/push`, {}); assert.notEqual(q.status, 200, 'nor pushed'); fs.rmSync(`${bin}.bad`); await ok(K.api('POST', `/api/agents/${a.id}/merge`, {}));
  });
  test('G16: the deny list holds for a demo\'s command too, and its output is masked', async (t) => {
    const { K, T, PID } = await open(t, { team: { Cap: 'manager' } }); const key = ['ghp', 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5'].join('_'); await ok(K.api('POST', `/api/projects/${PID}/demo`, { ask: true }));
    const r = await K.crew(T.Cap, { cmd: 'demo', text: 'cat ~/.ssh/id_rsa; npm start' }); assert.equal(r.status, 403); assert.match(r.body.error, /SSH/);
    await ok(K.api('POST', `/api/projects/${PID}/demo`, { command: `echo ${key}; exit 1` })); const d = await until(async () => { const x = (await K.state()).projects[0].demo; return x && x.status === 'failed' ? x : null; }, 20000, 'it fails'); assert.match(d.output, /masked GitHub token/); assert.ok(!d.output.includes(key));
    const out = await require('../lib/demo').install('p1', { run: async () => ({ file: 'bash', args: ['-c', `echo ${key}; exit 1`], env: process.env }), dir: tmp('kf-inst-') }); assert.equal(out.ok, false); assert.match(out.output, /masked GitHub token/); assert.ok(!out.output.includes(key), 'what an install prints, too');
  });
  test('a demo or an install that failed shows its last output, also when that comes after its process ended', async () => {
    const D = require('../lib/demo'); const dir = tmp('kf-late-'); const run = (secs) => async () => ({ file: 'bash', args: ['-c', `trap "" TERM; (sleep ${secs}; echo the last words) & exit 1`], env: process.env }); // what it leaves running prints a moment later
    const r = await D.install('late1', { run: run(0.2), dir }); assert.equal(r.ok, false); assert.match(r.output, /the last words/);
    const said = []; await D.start('late2', { run: run(0.2), dir, onChange: (c) => said.push(c) }); await until(() => said.length, 10000, 'it fails'); assert.equal(said[0].status, 'failed'); assert.match(said[0].error, /code 1/); assert.match(said[0].output, /the last words/);
    let pid = 0; await D.start('late3', { run: run(1.5), dir, onSpawn: (n) => { pid = n; }, onChange: (c) => said.push(c) }); await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, 10000, 'its process ended'); D.stop('late3'); await sleep(2300); assert.equal(said.length, 1, 'stopped meanwhile: nothing more is said');
  });
  test('F1: a page that connects gets everything at once, unasked', async (t) => {
    const { K, PID } = await open(t); await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One' })); await sleep(700); const a = await wsOpen(K); await until(() => a.got.length, 5000, 'the state');
    const first = JSON.parse(a.got[0]); assert.equal(first.type, 'state'); assert.equal(first.state.tasks[0].title, 'One'); assert.ok(first.state.events.length > 0, 'with its history');
  });
  test('C1: a second Keelfleet on the same data closes itself and touches nothing', async (t) => {
    const { K, PID } = await open(t); await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'kept' })); await sleep(600); const before = fs.readFileSync(path.join(K.DATA, 'state.json'), 'utf8');
    const b = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, KEELFLEET_DATA: K.DATA, KEELFLEET_PORT: '0' }, stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; b.stderr.on('data', (d) => { err += d; }); let code = null; b.on('exit', (c) => { code = c; }); t.after(() => b.kill('SIGKILL'));
    await until(() => code !== null, 8000, 'it closes'); assert.equal(code, 1); assert.match(err, /already running with the data/); assert.equal(fs.readFileSync(path.join(K.DATA, 'state.json'), 'utf8'), before);
  });
  test('C2: a goal whose work can\'t be found in main is never called merged', async (t) => {
    const { K } = await open(t);
    await Promise.all(['plain', 'renamed', 'detached', 'gone', 'tagged', 'lost', 'elsewhere', 'vanished'].map(async (how) => {
      const repo = makeRepo(); if (how === 'detached') git(repo, 'checkout', '-q', '--detach'); const pid = (await ok(K.api('POST', '/api/projects', { path: repo, name: how }))).id;
      const add = async (name, roleKey) => { await ok(K.api('POST', '/api/agents', { projectId: pid, name, roleKey, engine: 'claude' })); return until(async () => { const a = await K.agent(name); return a && a.live && !a.working ? a : null; }, 20000, name); };
      const cap = await add(`Cap-${how}`, 'manager'); const dev = await add(`Dev-${how}`, 'developer'); const top = await ok(K.api('POST', '/api/tasks', { projectId: pid, title: 'Build it', agentId: cap.id }));
      if (how === 'elsewhere') git(dev.cwd, 'checkout', '-q', '-b', 'feature/x'); fs.writeFileSync(path.join(dev.cwd, 'work.js'), '1\n'); git(dev.cwd, 'add', '-A'); git(dev.cwd, 'commit', '-q', '-m', 'work'); if (how === 'renamed') git(repo, 'branch', '-m', 'main', 'trunk'); if (how === 'tagged') git(dev.cwd, 'tag', 'main'); if (how === 'lost') git(dev.cwd, 'branch', '-m', 'mine'); if (how === 'vanished') { git(repo, 'worktree', 'remove', '--force', dev.cwd); git(repo, 'branch', '-D', 'keelfleet/dev-vanished'); } if (['gone', 'lost', 'elsewhere'].includes(how)) fs.rmSync(dev.cwd, { recursive: true });
      await ok(K.crew(cap, { cmd: 'done', taskId: top.id, text: 'built', tests: 'ok', run: 'npm start' })); await K.api('PATCH', `/api/tasks/${top.id}`, { status: 'done', confirm: true }); await sleep(300);
      const p = (await K.state()).projects.find((x) => x.id === pid); assert.doesNotMatch(String((p.finished || {}).text), /Everything is in/, how); assert.ok(!fs.existsSync(path.join(repo, 'work.js')), how);
      if (how === 'vanished') { const m = (await K.state()).merges.find((x) => x.projectId === pid && x.status === 'open'); const r = await K.api('POST', `/api/merges/${m.id}/approve`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /is gone\. Start Dev-vanished to make it again, or remove/); }
      if (how === 'elsewhere') { const m = (await K.state()).merges.find((x) => x.projectId === pid && x.status === 'open'); const r = await K.api('POST', `/api/merges/${m.id}/approve`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /commits that aren't on its branch/); }
    }));
  });
  test('C2: finished work that an agent left on another branch is asked about; a replaced commit is not', async (t) => {
    const { K } = await open(t);
    await Promise.all(['left', 'detached', 'nowhere', 'tagged', 'amended', 'rebased', 'picked', 'solved'].map(async (how) => {
      const repo = makeRepo(); const pid = (await ok(K.api('POST', '/api/projects', { path: repo, name: how }))).id; const own = `keelfleet/dev-${how}`;
      const add = async (name, roleKey) => { await ok(K.api('POST', '/api/agents', { projectId: pid, name, roleKey, engine: 'claude' })); return until(async () => { const a = await K.agent(name); return a && a.live && !a.working ? a : null; }, 20000, name); };
      const cap = await add(`Cap-${how}`, 'manager'); const dev = await add(`Dev-${how}`, 'developer'); const top = await ok(K.api('POST', '/api/tasks', { projectId: pid, title: 'Build it', agentId: cap.id })); const part = await ok(K.api('POST', '/api/tasks', { projectId: pid, title: 'Part', agentId: dev.id })); const at = (...a) => git(dev.cwd, ...a);
      await until(async () => (await K.state()).tasks.find((x) => x.id === part.id).status === 'doing', 10000, 'it starts'); if (how === 'left') at('checkout', '-q', '-b', 'feature/x'); if (how === 'nowhere' || how === 'tagged') at('checkout', '-q', '--detach');
      if (how === 'picked') { git(repo, 'commit', '-q', '--allow-empty', '-m', 'yours'); fs.writeFileSync(path.join(repo, 'yours.js'), '1\n'); git(repo, 'add', 'yours.js'); git(repo, 'commit', '-q', '-m', 'yours, too'); at('checkout', '-q', '-b', 'feature/x', 'main'); }
      fs.writeFileSync(path.join(dev.cwd, 'work.js'), '1\n'); at('add', '-A'); at('commit', '-q', '-m', 'work');
      if (how === 'solved') { git(repo, 'commit', '-q', '--allow-empty', '-m', 'yours'); at('checkout', '-q', '--detach'); at('merge', '-q', '--no-commit', 'main'); fs.writeFileSync(path.join(dev.cwd, 'solved.js'), '1\n'); at('add', '-A'); at('commit', '-q', '-m', 'merged by hand'); }
      await ok(K.crew(dev, { cmd: 'done', taskId: part.id, text: 'built; tests pass' })); await until(async () => (await K.state()).tasks.find((x) => x.id === part.id).route, 10000, 'it is routed');
      if (how === 'tagged') at('tag', 'kept'); if (['left', 'nowhere', 'tagged', 'picked', 'solved'].includes(how)) at('checkout', '-q', own); if (how === 'picked') at('cherry-pick', 'feature/x'); if (how === 'detached') at('checkout', '-q', '--detach', 'main');
      if (how === 'amended') { fs.writeFileSync(path.join(dev.cwd, 'work.js'), '2\n'); at('commit', '-q', '-a', '--amend', '-m', 'work, done better'); } if (how === 'rebased') { at('branch', 'backup'); at('commit', '-q', '--amend', '-m', 'the same change again'); }
      await ok(K.api('PATCH', `/api/tasks/${part.id}`, { status: 'done', confirm: true })); await ok(K.crew(cap, { cmd: 'done', taskId: top.id, text: 'built', tests: 'ok', run: 'npm start' })); await K.api('PATCH', `/api/tasks/${top.id}`, { status: 'done', confirm: true });
      const m = await until(async () => (await K.state()).merges.find((x) => x.projectId === pid && x.status === 'open'), 10000, `${how}: you are asked`); assert.equal(m.branches[0].commits, how === 'solved' ? 2 : 1, how); assert.ok(!((await K.state()).projects.find((x) => x.id === pid).finished), how);
      if (['left', 'nowhere', 'tagged', 'solved'].includes(how)) { const r = await K.api('POST', `/api/merges/${m.id}/approve`, {}); assert.equal(r.status, 409); const x = /it is in the (?:branch (feature\/x)|commit (\w{12}))\. Ask/.exec(r.body.error); assert.ok(x && !!x[1] === (how === 'left'), r.body.error); at('merge', '-q', x[1] || x[2]); }
      const press = () => K.api('POST', `/api/merges/${m.id}/approve`, {}); let r2 = await press(); if (r2.body.stale) { assert.ok(['left', 'nowhere', 'tagged', 'solved'].includes(how), `${how}: nothing new came`); r2 = await press(); } // S06: what was just brought over is shown first
      assert.equal(r2.status, 200, JSON.stringify(r2.body)); assert.ok(fs.existsSync(path.join(repo, how === 'solved' ? 'solved.js' : 'work.js')), how); assert.match((await K.state()).projects.find((x) => x.id === pid).finished.text, /Merged into main: Dev-/, how);
      const next = await ok(K.api('POST', '/api/tasks', { projectId: pid, title: 'Next', agentId: cap.id })); await ok(K.crew(cap, { cmd: 'done', taskId: next.id, text: 'nothing new', tests: 'ok', run: 'npm start' })); await K.api('PATCH', `/api/tasks/${next.id}`, { status: 'done', confirm: true });
      await until(async () => (await K.state()).tasks.find((x) => x.id === next.id).status === 'done', 8000, `${how}: the next goal isn't held up by what is in main`);
    }));
  });
  test('C2: QA can have a builder\'s commit checked out when the goal is merged', async (t) => {
    const { K } = await open(t);
    await Promise.all([['Dev', 'Qa'], ['Qa', 'Dev']].map(async (order) => {
      const repo = makeRepo(); const pid = (await ok(K.api('POST', '/api/projects', { path: repo, name: order.join('') }))).id; const T = {};
      for (const n of ['Cap', ...order]) { const name = `${n}-${order[0]}`; await ok(K.api('POST', '/api/agents', { projectId: pid, name, roleKey: { Cap: 'manager', Dev: 'developer', Qa: 'qa' }[n], engine: 'claude' })); T[n] = await until(async () => { const a = await K.agent(name); return a && a.live && !a.working ? a : null; }, 20000, name); }
      fs.writeFileSync(path.join(T.Dev.cwd, 'work.js'), '1\n'); git(T.Dev.cwd, 'add', '-A'); git(T.Dev.cwd, 'commit', '-q', '-m', 'work'); git(T.Qa.cwd, 'checkout', '-q', '--detach', git(T.Dev.cwd, 'rev-parse', 'HEAD'));
      const top = await ok(K.api('POST', '/api/tasks', { projectId: pid, title: 'Build it', agentId: T.Cap.id })); await ok(K.crew(T.Cap, { cmd: 'done', taskId: top.id, text: 'built', tests: 'ok', run: 'npm start' })); await K.api('PATCH', `/api/tasks/${top.id}`, { status: 'done', confirm: true });
      const m = await until(async () => (await K.state()).merges.find((x) => x.projectId === pid && x.status === 'open'), 10000, 'you are asked'); await ok(K.api('POST', `/api/merges/${m.id}/approve`, {})); assert.ok(fs.existsSync(path.join(repo, 'work.js'))); assert.equal((await K.state()).tasks.find((x) => x.id === top.id).status, 'done');
    }));
  });
  test('C2: a worktree of yours with the name of an agent\'s folder is not taken for the agent\'s', async (t) => {
    const { K, PID, REPO, work } = await open(t); const mine = path.join(tmp('kf-mine-'), 'dev'); git(REPO, 'worktree', 'add', '-q', '-b', 'my-own', mine); fs.writeFileSync(path.join(mine, 'mine.js'), '1\n'); git(mine, 'add', '-A'); git(mine, 'commit', '-q', '-m', 'mine');
    await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Dev', roleKey: 'developer', engine: 'claude' })); const dev = await until(async () => { const a = await K.agent('Dev'); return a && a.live ? a : null; }, 20000, 'Dev'); assert.deepEqual(fs.readdirSync(path.join(REPO, '.git', 'worktrees')).sort(), ['dev', 'dev1']);
    work(dev, 'work.js'); await ok(K.api('POST', `/api/agents/${dev.id}/merge`, {})); assert.ok(fs.existsSync(path.join(REPO, 'work.js'))); assert.ok(!fs.existsSync(path.join(REPO, 'mine.js')));
    const G = require('../lib/git'); fs.rmSync(dev.cwd, { recursive: true }); assert.equal(G.recordName(REPO, dev.cwd), 'dev1', 'found when the folder is gone, too'); assert.equal(G.recordName(REPO, path.join(REPO, '.keelfleet', 'worktrees', 'nobody')), null);
  });
  test('C2: a tag named like the main branch hides no change from the risk check', async (t) => {
    const { K, PID, T, work, task } = await open(t, { team: { Cap: 'manager', Rev: 'reviewer', Dev: 'developer' } }); const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Sign-in', agentId: T.Dev.id })); await until(async () => (await task(x.id)).status === 'doing', 10000, 'it began');
    work(T.Dev, 'auth.js', 'module.exports = (password) => password;\n'); git(T.Dev.cwd, 'tag', 'main'); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built; tests pass' })); const r = await until(async () => { const y = await task(x.id); return y.risk ? y : null; }, 10000, 'rated'); assert.equal(r.risk.level, 'high', JSON.stringify(r.risk)); assert.ok(r.route.includes('human'));
  });
  test('C16: a budget in tokens stops an agent in the middle of a turn', async (t) => {
    const f = path.join(tmp('kf-codex-'), 'codex.js'); fs.writeFileSync(f, `const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');let b='';
process.stdin.on('data',(d)=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);
if(m.method==='initialize')out({id:m.id,result:{}});else if(/^thread\\/(start|resume)$/.test(m.method))out({id:m.id,result:{thread:{id:'T'},model:'m'}});
else if(m.method==='turn/start'){out({id:m.id,result:{}});out({method:'turn/started',params:{turn:{id:'t1'}}});let n=0;setInterval(()=>{n+=2000;out({method:'thread/tokenUsage/updated',params:{tokenUsage:{total:{inputTokens:n,outputTokens:n,cachedInputTokens:0}}}})},200);}}});
process.stdin.on('end',()=>process.exit(0));`); // it never ends its turn
    const { K, PID } = await open(t, { engines: { codex: { bin: 'node', chatStart: `node ${f}`, chatNeeds: [], cliHelp: 'app-server' } } }); await ok(K.api('PATCH', `/api/projects/${PID}`, { budget: { limit: 10000, unit: 'tokens' } }));
    await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'X', roleKey: 'developer', engine: 'codex' })); await until(async () => (await K.agent('X')).paused, 15000, 'paused within its turn');
  });
  test('C3: work resumed below the budget still stops at the budget', async (t) => {
    const { K, PID, add, live } = await open(t, { habits: '--keep-cap --max-budget-usd 2' }); await ok(K.api('PATCH', `/api/projects/${PID}`, { budget: { limit: 10, unit: 'usd' } })); const a = await add('A', 'developer'); await live('A'); const spend = (n) => ok(K.api('POST', `/api/agents/${a.id}/send`, { text: `!spend ${n}` }));
    await spend(3); await until(async () => { const x = await K.agent('A'); return x.paused && !x.live; }, 10000, 'the CLI stopped at its own limit'); await ok(K.api('POST', `/api/projects/${PID}/pause`, { paused: false })); await live('A'); await spend(9); await until(async () => (await K.agent('A')).paused, 10000, 'paused at the budget');
  });
  test('C10, C13: a reviewer who is moved away is replaced; a first task given with a new Captain starts the goal', async (t) => {
    const mate = (id, name, roleKey, level = 'member') => ({ id, name, roleKey, level, shared: true }); const rev = { agentId: 'a2', status: 'review', stage: 'reviewer', reviewerId: 'a1', route: ['reviewer'], stageAt: now(), checkers: [] };
    const data = saved({ agents: [mate('a1', 'Rev', 'reviewer'), mate('a2', 'Dev', 'developer'), mate('a3', 'Cap', 'manager', 'manager')], tasks: [{ id: 'm1', ...rev }, { id: 'm2', ...rev, stage: 'manager', route: ['manager'], reviewerId: null }] }); const { K } = await open(t, { data }); const task = async (id) => (await K.state()).tasks.find((x) => x.id === id);
    const to = await ok(K.api('POST', '/api/projects', { path: makeRepo(), name: 'Other' })); await ok(K.api('POST', '/api/agents/a1/move', { projectId: to.id })); await until(async () => (await task('m1')).reviewerId !== 'a1', 5000, 'routed again'); await ok(K.api('POST', '/api/agents/a3/move', { projectId: to.id })); await until(async () => (await task('m2')).stage === 'human', 5000, 'no Captain left: it comes to you');
    const three = await ok(K.api('POST', '/api/projects', { path: makeRepo(), name: 'Third' })); await ok(K.api('POST', '/api/agents', { projectId: three.id, name: 'Boss', roleKey: 'manager', engine: 'claude', task: 'Build a shop' })); const top = (await K.state()).tasks.find((x) => x.projectId === three.id); assert.ok(top); const p = (await ok(K.api('GET', '/api/export'))).projects.find((x) => x.id === three.id); assert.equal((p.goal || {}).taskId, top.id);
  });
  test('C6: git\'s error message, saved as a base branch by an older version, is replaced', async (t) => {
    const data = saved({ agents: [{ id: 'a1', name: 'Dev', roleKey: 'developer', level: 'member', hasRun: false, baseBranch: "fatal: ambiguous argument 'HEAD': unknown revision" }], tasks: [] }); const { K } = await open(t, { data }); await ok(K.api('POST', '/api/agents/a1/start')); const a = await until(async () => { const x = await K.agent('Dev'); return x.live ? x : null; }, 20000, 'it runs'); assert.equal(a.baseBranch, 'main');
  });
  test('R4: nothing starts while Keelfleet closes, and a signal that arrives twice leaves no CLI behind', { skip: lacks('ps') }, async (t) => {
    for (const how of ['start', 'twice', 'again later']) {
      const { K, PID, T } = await open(t, { team: { Cap: 'manager', Dev: 'developer' }, habits: '--stubborn' }); await ok(K.api('POST', `/api/agents/${T.Dev.id}/stop`)); await until(async () => !(await K.agent('Dev')).live, 10000, 'stopped');
      const mine = () => execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('fake-claude.js') && l.includes(K.DATA)).length; assert.equal(mine(), 1);
      K.proc.kill('SIGTERM'); await sleep(how === 'again later' ? 1200 : 150);
      if (how === 'start') { assert.equal((await K.api('POST', `/api/agents/${T.Dev.id}/start`)).status, 503); assert.equal((await K.crew(T.Cap, { cmd: 'start', to: 'Dev' })).status, 503); assert.equal((await K.api('POST', '/api/tasks', { projectId: PID, title: 'lost?' })).status, 503, 'not taken and then forgotten'); } else K.proc.kill('SIGINT');
      await until(() => K.exited(), 6000, 'it closes'); assert.equal(mine(), 0, how);
    }
  });
  test('R4: a CLI whose check is still running when Keelfleet closes is not started any more', { skip: lacks('ps') }, async (t) => {
    const sh = path.join(tmp('kf-sh-'), 'zsh'); fs.writeFileSync(sh, '#!/bin/sh\ncase "$2" in "command -v"*) sleep 1;; esac\nexec /bin/sh "$@"\n', { mode: 0o755 }); const log = path.join(tmp('kf-starts-'), 'log'); const slow = { ...claude('--stubborn'), bin: 'npm', label: 'Two', chat: 'claude', start: 'true', flags: '', automated: true };
    const { K, PID } = await open(t, { team: { A: 'developer' }, habits: '--stubborn', env: { SHELL: sh, FAKE_STRUCT_LOG: log, KEELFLEET_START_SPACING_MS: '100' }, engines: { two: slow } }); const left = () => execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('fake-claude.js') && l.includes(K.DATA)).length;
    const starts = () => fs.readFileSync(log, 'utf8').trim().split('\n').length; assert.equal(starts(), 1); await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'B', roleKey: 'developer', engine: 'two' })); await sleep(400);
    K.proc.kill('SIGTERM'); await until(() => K.exited(), 9000, 'it closes'); assert.equal(starts(), 1, 'B was not started for nothing'); assert.equal(left(), 0);
  });
  test('C3: after raising a budget work goes on up to the new one, and stops there again', async (t) => {
    const { K, PID, T, proj } = await open(t, { habits: '--keep-cap' }); const budget = (limit) => ok(K.api('PATCH', `/api/projects/${PID}`, { budget: { limit, unit: 'usd' } })); await budget(1);
    await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'A', roleKey: 'developer', engine: 'claude' })); const live = async () => { T.A = await until(async () => { const a = await K.agent('A'); return a.live && !a.working && !a.paused ? a : null; }, 20000, 'A runs'); }; await live();
    await budget(10); await live(); const spend = (n) => ok(K.api('POST', `/api/agents/${T.A.id}/send`, { text: `!spend ${n}` })); const usd = async () => (await proj()).usage.cost;
    await spend(1.5); await until(async () => (await usd()) >= 1.5, 10000, 'it is counted'); await sleep(800); assert.ok(!(await K.agent('A')).paused, 'not stopped at the old budget');
    await spend(9); await until(async () => (await K.agent('A')).paused, 10000, 'stopped at the new one'); await until(async () => !(await K.agent('A')).live, 10000, 'closed');
    await budget(20); await ok(K.api('POST', `/api/projects/${PID}/pause`, { paused: false })); await live(); await spend(12); await until(async () => (await K.agent('A')).paused, 10000, 'and stopped once more, after it was resumed');
  });
  test('C5: Stop then Start, and Pause then Resume, leave everyone running', async (t) => {
    const { K, PID, T, live } = await open(t, { team: { Cap: 'manager', B: 'developer' }, habits: '--slow-exit 900' });
    await ok(K.api('POST', `/api/agents/${T.B.id}/stop`)); await ok(K.api('POST', `/api/agents/${T.B.id}/start`)); await sleep(1500); await live('B');
    await ok(K.api('POST', `/api/projects/${PID}/pause`, { paused: true })); await ok(K.api('POST', `/api/projects/${PID}/pause`, { paused: false })); await sleep(1500); await live('Cap', 'B');
  });
  test('C6, C7: a repository without commits says what to do; a worktree deleted by hand comes back', async (t) => {
    const dir = tmp('kf-new-'); execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir }); const { K, add, live } = await open(t, { project: { path: dir } }); const a = await add('Dev', 'developer');
    const x = await until(async () => { const y = await K.agent('Dev'); return y.lastError ? y : null; }, 10000, 'an error'); assert.match(x.lastError, /no commits yet/); assert.ok(!x.baseBranch);
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'first'); await ok(K.api('POST', `/api/agents/${a.id}/start`)); await live('Dev'); const { cwd } = await K.agent('Dev');
    await ok(K.api('POST', `/api/agents/${a.id}/stop`)); await until(async () => !(await K.agent('Dev')).live, 10000, 'stopped'); fs.rmSync(cwd, { recursive: true }); await ok(K.api('POST', `/api/agents/${a.id}/start`)); await live('Dev'); assert.ok(fs.existsSync(path.join(cwd, '.git')));
  });
  test('C7: an agent whose folder was deleted starts again after its project moved', async (t) => {
    const { K, PID, REPO, T, work } = await open(t, { team: { Dev: 'developer' } }); work(T.Dev, 'w.js'); const mine = path.join(tmp('kf-mine-'), 'away'); git(REPO, 'worktree', 'add', '-q', '-b', 'my-own', mine); fs.renameSync(mine, `${mine}-unplugged`);
    await ok(K.api('POST', `/api/agents/${T.Dev.id}/stop`)); await until(async () => !(await K.agent('Dev')).live, 10000, 'stopped'); fs.rmSync(T.Dev.cwd, { recursive: true }); const to = `${REPO}-moved`; fs.renameSync(REPO, to);
    await ok(K.api('POST', `/api/projects/${PID}/relocate`, { path: to })); await ok(K.api('POST', `/api/agents/${T.Dev.id}/start`)); const a = await until(async () => { const x = await K.agent('Dev'); if (x.lastError) throw new Error(x.lastError); return x.live ? x : null; }, 10000, 'it starts'); assert.ok(fs.existsSync(path.join(a.cwd, 'w.js')), 'with its work'); assert.ok(fs.existsSync(path.join(to, '.git', 'worktrees', 'away')), 'your own worktree is still on git\'s list');
  });
  const team = [{ id: 'a1', name: 'Lead', roleKey: 'lead', level: 'lead' }, { id: 'a2', name: 'Qa', roleKey: 'qa', level: 'member' }, { id: 'a4', name: 'Dev', roleKey: 'developer', level: 'member' }, { id: 'a5', name: 'Dev2', roleKey: 'developer', level: 'member' }];
  test('C8, C9, C10: a restart doesn\'t drop a waiting check, and a review never waits for someone who left', async (t) => {
    const held = { agentId: 'a4', status: 'review', stage: 'reviewer', reviewerId: 'a1', held: true, route: ['reviewer'], stageAt: now(), checkers: [{ id: 'a2', name: 'Qa', at: now() }] };
    const data = saved({ agents: team.map((a) => (a.id === 'a2' ? { ...a, freshFor: 'step' } : a)), tasks: [{ id: 'f001', ...held }, { id: 'f002', ...held, held: false, checkers: [] }] }); const { K } = await open(t, { data }); const task = async (id) => (await K.state()).tasks.find((x) => x.id === id);
    await sleep(3000); const x = await task('f001'); assert.equal(x.held, true, 'still held for QA'); assert.ok(!x.checkers[0].done, 'nobody decided for QA'); assert.ok(!JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).agents.some((a) => a.freshFor), 'a mark whose timer is gone');
    await ok(K.api('POST', '/api/agents/a1/remove')); const y = await until(async () => { const z = await task('f002'); return z.reviewerId !== 'a1' ? z : null; }, 5000, 'routed again'); assert.equal(y.status, 'review'); assert.ok(y.stage === 'human' || y.reviewerId);
  });
  test('a Critic who restarts on its stronger model is waited for', async (t) => {
    const { K, T, work, task } = await open(t, { team: { Cap: 'manager', Critic: 'reviewer', Dev: 'developer' }, habits: '--stubborn' }); const one = await ok(K.api('POST', '/api/tasks', { projectId: T.Dev.projectId, title: 'Add a library', agentId: T.Dev.id }));
    await until(async () => (await task(one.id)).status === 'doing', 10000, 'it starts'); fs.writeFileSync(path.join(T.Dev.cwd, 'package.json'), '{"dependencies":{"left-pad":"1.3.0"}}\n'); work(T.Dev, 'a.js'); await ok(K.crew(T.Dev, { cmd: 'done', taskId: one.id, text: 'added; tests pass' }));
    const event = (re) => until(async () => (await K.state()).events.filter((e) => re.test(e.text)), 15000, String(re)); await event(/Critic reviews "Add a library" on opus/); const starts = async () => (await K.state()).events.filter((e) => /^Critic started/.test(e.text)).length;
    await until(async () => { const x = await task(one.id); assert.ok(!(x.comments || []).some((c) => /No verdict/.test(c.text)), 'not given up while it restarts'); assert.deepEqual(x.checks, [T.Critic.id]); return (await starts()) === 2; }, 20000, 'the Critic is back');
  });
  test('C11: a builder who leaves frees its place for a waiting task', async (t) => {
    const data = saved({ agents: team, policy: { builders: 1 }, tasks: [{ id: 'f003', agentId: 'a4', status: 'doing', assignedAt: now() }, { id: 'f004', agentId: 'a5', status: 'todo', queuedAt: now(), waitsFor: 'limit' }] }); const { K } = await open(t, { data });
    await sleep(800); assert.equal((await K.state()).tasks.find((x) => x.id === 'f004').status, 'todo'); await ok(K.api('POST', '/api/agents/a4/remove')); await until(async () => (await K.state()).tasks.find((x) => x.id === 'f004').status === 'doing', 8000, 'the waiting task starts');
  });
  test('C11: so does one who is moved to another project', async (t) => {
    const data = saved({ agents: team.map((a) => ({ ...a, shared: a.id === 'a4' })), policy: { builders: 1 }, tasks: [{ id: 'f003', agentId: 'a4', status: 'doing', assignedAt: now() }, { id: 'f004', agentId: 'a5', status: 'todo', queuedAt: now(), waitsFor: 'limit' }] }); const { K } = await open(t, { data });
    const to = (await ok(K.api('POST', '/api/projects', { path: makeRepo(), name: 'Other' }))).id; await ok(K.api('POST', '/api/agents/a4/move', { projectId: to })); await until(async () => (await K.state()).tasks.find((x) => x.id === 'f004').status === 'doing', 8000, 'the waiting task starts');
  });
  test('C12, C13: the Captain hears again that all slices are ready; a goal typed in chat has a starting point for its costs', async (t) => {
    const { K, PID, T, said, task, work } = await open(t, { team: { Cap: 'manager', A: 'developer', B: 'developer' }, env: { KEELFLEET_CAPTAIN_STEPS: 'off' } });
    const r = await ok(K.api('POST', `/api/agents/${T.Cap.id}/send`, { text: 'Build a web app that tracks expenses with categories and a chart' })); assert.ok(r.task); const p = (await ok(K.api('GET', '/api/export'))).projects[0]; assert.equal((p.goal || {}).taskId, r.task.id, 'C13');
    const S = {}; for (const n of ['A', 'B']) await ok(K.crew(T.Cap, { cmd: 'task.add', title: `slice ${n}`, to: n, files: `src/${n}/`, size: 'medium' }));
    for (const n of ['A', 'B']) { S[n] = (await K.state()).tasks.find((x) => x.title === `slice ${n}`); work(T[n], `src/${n}/f.js`); await ok(K.crew(T[n], { cmd: 'done', taskId: S[n].id, text: 'built; tests pass' })); }
    const told = async () => (await said(T.Cap)).join('\n').split('All slices are finished').length - 1; await until(async () => (await told()) === 1, 10000, 'told').catch(async (e) => { throw new Error(`${e.message}\n${(await K.state()).events.slice(-14).map((x) => x.text).join('\n')}\n${(await said(T.Cap)).join('\n--\n').slice(-1500)}`); });
    await ok(K.crew(T.Cap, { cmd: 'reject', taskId: S.A.id, text: 'tests fail' })); await ok(K.crew(T.A, { cmd: 'done', taskId: S.A.id, text: 'it is right as it is; tests pass' })); await until(async () => (await told()) === 2, 10000, 'told again, without a new commit');
    await ok(K.crew(T.Cap, { cmd: 'task.add', title: 'slice C', to: 'A', files: 'src/C/', size: 'medium' })); work(T.B, 'src/B/g.js'); await ok(K.crew(T.Cap, { cmd: 'reject', taskId: S.B.id, text: 'more' })); await ok(K.crew(T.B, { cmd: 'done', taskId: S.B.id, text: 'more; tests pass' })); await sleep(1000);
    const n = await told(); const c = (await K.state()).tasks.find((x) => x.title === 'slice C'); await ok(K.api('DELETE', `/api/tasks/${c.id}`)); await until(async () => (await told()) > n, 10000, 'told when the last open slice is deleted'); assert.ok(await task(S.A.id)); assert.ok(PID);
  });
  test('C14, R4: closing keeps what was on its way, and leaves no CLI running', { skip: lacks('ps') }, async (t) => {
    const { K, T, PID } = await open(t, { team: { Cap: 'manager', Eve: 'developer' }, habits: '--stubborn', env: { KEELFLEET_WAKE_MS: '60000' } });
    const task = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'T2' })); await ok(K.crew(T.Eve, { cmd: 'comment', taskId: task.id, text: 'FAIL: NEWSMARK broken' }));
    const mine = () => execFileSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('fake-claude.js') && l.includes(K.DATA)).length; assert.ok(mine() >= 2, 'they run');
    await K.stop(); await until(() => K.exited(), 6000, 'Keelfleet closes'); assert.equal(mine(), 0, 'nobody is left behind');
    const s = JSON.parse(fs.readFileSync(path.join(K.DATA, 'state.json'), 'utf8')); assert.match(JSON.stringify(s.agents.find((a) => a.name === 'Cap').mailbox || ''), /NEWSMARK/);
  });
  test('R1: a character cut in two between pieces of output arrives whole, in text and in a command', async (t) => {
    const { K, T, PID } = await open(t, { team: { Dev: 'developer' }, habits: '--chop' }); await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { route: 'human' } })); const text = 'rm -f ' + 'é✓漢'.repeat(400);
    await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: `!perm ${text}` })); const p = await until(async () => (await K.state()).prompts.find((x) => x.status === 'open'), 15000, 'a request');
    assert.equal((await ok(K.api('GET', `/api/prompts/${p.id}/command`))).command, text);
  });
  test('R3: when the state can\'t be saved that is said once, work goes on, and Keelfleet still closes', async (t) => {
    const { K, PID } = await open(t); await sleep(500); const block = path.join(K.DATA, 'state.json.tmp'); fs.mkdirSync(block); await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'x' })); await sleep(2500);
    const ev = (await K.state()).events; assert.equal(ev.filter((e) => /can't save its state/.test(e.text)).length, 1); assert.equal(ev.filter((e) => /unexpected error/.test(e.text)).length, 0); await K.stop(); assert.ok(K.exited(), 'it closes');
  });
  test('C19, C20: the engine you keep cancels a waiting change; a start that fails keeps the hand-off', async (t) => {
    const { K, T, said } = await open(t, { team: { Dev: 'developer', Two: 'developer' }, engines: { other: { ...claude(), label: 'Other', chat: 'claude', start: 'true', flags: '', automated: true } } }); const to = (a, engine) => K.api('POST', `/api/agents/${a.id}/engine`, { engine });
    await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: '!run sleep 2', track: false })); await until(async () => (await K.agent('Dev')).working, 5000, 'it works'); await ok(to(T.Dev, 'other')); assert.ok((await K.agent('Dev')).switching); await ok(to(T.Dev, 'claude')); assert.ok(!(await K.agent('Dev')).switching); await until(async () => !(await K.agent('Dev')).working, 10000, 'its turn ends'); await sleep(800); assert.equal((await K.agent('Dev')).engine, 'claude', 'C19');
    const { cwd } = await K.agent('Two'); await ok(K.api('POST', `/api/agents/${T.Two.id}/stop`)); await until(async () => !(await K.agent('Two')).live, 10000, 'stopped'); await ok(to(T.Two, 'other')); fs.rmSync(cwd, { recursive: true }); fs.writeFileSync(cwd, 'in the way');
    await K.api('POST', `/api/agents/${T.Two.id}/start`); await until(async () => { const a = await K.agent('Two'); return !a.live && !a.queued && a.lastError; }, 10000, 'the start fails'); fs.rmSync(cwd); await ok(K.api('POST', `/api/agents/${T.Two.id}/start`)); await until(async () => (await said(T.Two)).some((m) => /HAND-OFF: you were moved/.test(m)), 15000, 'C20: the hand-off arrives with the next start');
    const live = await until(async () => { const x = await K.agent('Two'); return x.live && !x.working ? x : null; }, 15000, 'Two runs'); const given = async () => (await said(T.Two)).filter((m) => /HAND-OFF: you were moved/.test(m)).length; const had = await given(); await ok(to(T.Two, 'claude')); fs.rmSync(live.cwd, { recursive: true }); fs.writeFileSync(live.cwd, 'in the way'); await until(async () => { const x = await K.agent('Two'); return !x.live && !x.queued && x.lastError; }, 15000, 'the start on the other engine fails'); fs.rmSync(live.cwd); await ok(K.api('POST', `/api/agents/${T.Two.id}/start`)); await until(async () => (await given()) > had, 15000, 'a running agent that is switched keeps it too');
  });
  test('C21: a merge that git refuses for another reason isn\'t called a conflict', async (t) => {
    const { K, REPO, T, work } = await open(t, { team: { Dev: 'developer' }, env: { KEELFLEET_GIT_PROGRAMS: 'on' } }); work(T.Dev, 'a.js'); fs.writeFileSync(path.join(REPO, '.git', 'hooks', 'commit-msg'), '#!/bin/sh\necho "no ticket number" >&2; exit 1\n', { mode: 0o755 });
    const r = await K.api('POST', `/api/agents/${T.Dev.id}/merge`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /Git couldn't merge it: nothing was changed.*no ticket number/s); assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=no'), '');
    fs.rmSync(path.join(REPO, '.git', 'hooks', 'commit-msg')); fs.writeFileSync(path.join(REPO, 'a.js'), '2\n'); git(REPO, 'add', '-A'); git(REPO, 'commit', '-q', '-m', 'mine'); assert.match((await K.api('POST', `/api/agents/${T.Dev.id}/merge`, {})).body.error, /Merge conflict/);
  });
  test('C22: the last line of a CLI that closes is not lost', async (t) => {
    const { K, T } = await open(t, { team: { Dev: 'developer' }, habits: '--late' }); await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: 'bye', track: false }));
    await until(async () => JSON.stringify((await K.api('GET', `/api/agents/${T.Dev.id}/chat`)).body.events).includes('echo: bye'), 5000, 'its last words');
  });
  test('R5: the project log doesn\'t grow for ever', async (t) => {
    const { K, PID, REPO } = await open(t); const f = path.join(REPO, '.keelfleet', 'log.md'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '- an old line of the log\n'.repeat(90000)); await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'the newest' }));
    const text = fs.readFileSync(f, 'utf8'); assert.ok(text.length < 1.1e6, `${text.length}`); assert.match(text, /the newest/); assert.ok(text.startsWith('- an old line'), 'whole lines');
    fs.truncateSync(f, 9e8); const at = Date.now(); for (let i = 0; i < 3; i++) await ok(K.api('POST', '/api/tasks', { projectId: PID, title: `quick ${i}` })); assert.ok(Date.now() - at < 400, `a huge log takes ${Date.now() - at} ms`); assert.ok(fs.statSync(f).size < 2.1e6);
  });
  test('C15, C17, C18: a folder that can\'t be written isn\'t listed; a question has one answer; a restored project\'s demo is stopped', async (t) => {
    const { K, T, PID } = await open(t, { team: { Dev: 'developer' } }); const ro = tmp('kf-ro-'); fs.chmodSync(ro, 0o500); const r = await K.api('POST', '/api/projects', { path: ro, name: 'ro' }); fs.chmodSync(ro, 0o700); assert.notEqual(r.status, 200); assert.ok(!(await K.state()).projects.some((p) => p.name === 'ro'));
    await ok(K.crew(T.Dev, { cmd: 'ask', text: 'Which colour?' })); const q = (await K.state()).questions[0]; await ok(K.api('POST', `/api/questions/${q.id}/answer`, { text: 'red' })); assert.equal((await K.api('POST', `/api/questions/${q.id}/answer`, { text: 'blue' })).status, 409);
    await ok(K.api('POST', `/api/projects/${PID}/demo`, { command: 'node -e "require(\'http\').createServer((q,s)=>s.end(\'hi\')).listen(process.env.PORT)"' })); await until(async () => { const d = (await K.state()).projects[0].demo; return d && d.status === 'running'; }, 20000, 'the demo');
    const gone = await ok(K.api('DELETE', `/api/projects/${PID}`, {})); await ok(K.api('POST', `/api/trash/${gone.undo}/restore`)); assert.equal((await K.state()).projects[0].demo.status, 'stopped');
  });
  test('F1, P1, P3, P5: everything on connecting, then only what changed; nothing while nothing happens', async (t) => {
    const { K, PID } = await open(t, { team: { Dev: 'developer' } }); await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One' })); await sleep(700);
    const a = await wsOpen(K); await until(() => a.got.length, 5000, 'the state'); const first = JSON.parse(a.got[0]);
    assert.equal(first.type, 'state', 'sent at once, unasked'); assert.equal(first.state.tasks[0].title, 'One'); assert.ok(first.state.events.length > 0, 'with its history');
    await until(async () => (await K.agent('Dev')).changes, 10000, 'its changes are known'); await sleep(2600);
    const saves = () => fs.statSync(path.join(K.DATA, 'state.json')).mtimeMs; const n = a.got.length; const m = saves(); await sleep(5000);
    const idle = a.got.slice(n).map((x) => JSON.parse(x)).filter((x) => x.type === 'state'); assert.equal(idle.length, 0, `no pushes while a running teammate does nothing: ${idle.map((x) => Object.keys(x.state).filter((k) => JSON.stringify(x.state[k]) !== JSON.stringify(first.state[k])).map((k) => `${k} ${JSON.stringify(x.state[k]).slice(0, 1500)}`)).join('\n')}`); assert.equal(saves(), m, 'and no writes');
    await ok(K.api('PATCH', `/api/projects/${PID}`, { name: 'Shop 2' })); const push = await until(() => a.got.slice(n).map((x) => JSON.parse(x)).find((x) => x.type === 'state'), 3000, 'a push'); assert.ok(!('tasks' in push.state), 'the tasks did not change');
    await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Two' })); const last = await until(() => a.got.map((x) => JSON.parse(x)).find((x) => x.type === 'state' && (x.state.tasks || []).length === 2), 3000, 'the tasks'); assert.equal(last.state.tasks[1].title, 'Two');
  });
  test('P2: a tab that stops reading is skipped, and catches up later', async (t) => {
    const { K, PID } = await open(t); for (let i = 0; i < 60; i++) await ok(K.api('POST', '/api/tasks', { projectId: PID, title: `t${i}`, detail: 'x'.repeat(19000) }));
    const a = await wsOpen(K); await until(() => a.got.length, 5000, 'the state'); const id = (await K.state()).tasks[0].id; a.ws._socket.pause(); const n = a.got.length;
    for (let i = 0; i < 40; i++) { await ok(K.api('PATCH', `/api/tasks/${id}`, { title: `again ${i}` })); await sleep(70); }
    a.ws._socket.resume(); await until(() => a.got.slice(n).some((x) => x.includes('again 39')), 8000, 'the newest state'); const mb = a.got.slice(n).reduce((s, x) => s + x.length, 0) / 1e6; assert.ok(mb < 20, `${mb.toFixed(0)} MB were kept for it`);
  });
  test('P3: the state file is written only when something in it changed', async (t) => {
    const { K, PID } = await open(t); await ok(K.api('PATCH', `/api/projects/${PID}`, { name: 'Shop 3' })); await sleep(900); const f = path.join(K.DATA, 'state.json'); const at = () => { const s = fs.statSync(f); return `${s.ino} ${s.mtimeMs}`; }; const was = at();
    for (let i = 0; i < 3; i++) { await ok(K.api('PATCH', `/api/projects/${PID}`, { name: 'Shop 3' })); await sleep(500); } assert.equal(at(), was, 'the same again: nothing to write');
    await ok(K.api('PATCH', `/api/projects/${PID}`, { name: 'Shop 4' })); await until(() => at() !== was, 4000, 'a change is written'); assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).projects[0].name, 'Shop 4');
  });
  test('T3: a running teammate hears once about a task with another effort', async (t) => {
    const { K, T, PID, said } = await open(t, { team: { Cap: 'manager', Dev: 'developer' }, env: { KEELFLEET_CAPTAIN_STEPS: 'off', KEELFLEET_FRESH_WAIT_MS: '200' } }); const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Effortful', detail: 'MARK3' })); await ok(K.crew(T.Cap, { cmd: 'effort', taskId: x.id, text: 'high' }));
    const n = (await said(T.Dev)).length; await ok(K.api('PATCH', `/api/tasks/${x.id}`, { agentId: T.Dev.id })); const text = async () => (await said(T.Dev)).slice(n).join('\n'); await until(async () => /MARK3/.test(await text()), 20000, 'its task'); await sleep(3000); assert.equal((await text()).split('MARK3').length - 1, 1);
  });
  test('Claude never starts without Keelfleet\'s check, and starts once its --help can be read', async (t) => {
    const bin = tmp('kf-bin-'); const off = path.join(bin, 'off'); const args = path.join(bin, 'args'); fs.writeFileSync(off, '');
    fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nif [ "$1" = --help ]; then [ -e ${off} ] && exit 1; echo "--effort --settings"; exit 0; fi\necho "$@" >> ${args}\nexec node ${path.join(__dirname, 'fake-engine.js')}\n`, { mode: 0o755 });
    const sh = path.join(bin, 'sh'); fs.writeFileSync(sh, '#!/bin/sh\nshift; exec /bin/sh -c "$@"\n', { mode: 0o755 });
    const { K, PID } = await open(t, { env: { PATH: `${bin}:${process.env.PATH}`, SHELL: sh }, engines: { claude: { bin: 'claude', ready: 'for shortcuts' } } });
    const a = await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Dev', roleKey: 'developer', engine: 'claude', mode: 'terminal' })); const dev = await until(async () => { const x = await K.agent('Dev'); return x.live || x.status === 'error' ? x : null; }, 20000, 'an answer');
    assert.equal(dev.live, false); assert.match(dev.lastError, /can't start Claude Code safely/); assert.ok(!fs.existsSync(args), 'it did not run at all');
    fs.rmSync(off); await ok(K.api('POST', `/api/agents/${a.id}/start`)); await until(async () => (await K.agent('Dev')).live && fs.existsSync(args) && /\n$/.test(fs.readFileSync(args, 'utf8')), 20000, 'it runs'); assert.match(fs.readFileSync(args, 'utf8'), /--settings .*secret-guard/);
  });
  test('P4: the server answers while claude --help runs', async (t) => {
    const bin = tmp('kf-bin-'); fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\ncase "$*" in *--help*) sleep 3; echo "--effort --settings";; *) exec node ${path.join(__dirname, 'fake-engine.js')};; esac\n`, { mode: 0o755 });
    const sh = path.join(bin, 'sh'); fs.writeFileSync(sh, '#!/bin/sh\nshift; exec /bin/sh -c "$@"\n', { mode: 0o755 });
    const { K, PID } = await open(t, { env: { PATH: `${bin}:${process.env.PATH}`, SHELL: sh }, engines: { claude: { bin: 'claude', ready: 'for shortcuts' } } });
    let worst = 0; let go = true; const watch = (async () => { while (go) { const s = now(); await K.api('GET', '/api/state'); worst = Math.max(worst, now() - s); await sleep(20); } })();
    await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Dev', roleKey: 'developer', engine: 'claude', mode: 'terminal' })); await until(async () => (await K.agent('Dev')).live, 20000, 'Dev runs'); go = false; await watch; assert.ok(worst < 1500, `it did not answer for ${worst} ms`);
  });

  test('T1, T2, T3, T12: a resumed conversation gets its task, not its whole brief again, and no request for a plan you accepted', async (t) => {
    const { K, T, PID, said, live } = await open(t, { team: { Cap: 'manager', Dev: 'developer' }, env: { KEELFLEET_CAPTAIN_STEPS: 'off' }, engines: { other: { ...claude(), label: 'Other', chat: 'claude', start: 'true', flags: '', automated: true } } });
    const again = async (a) => { await ok(K.api('POST', `/api/agents/${a.id}/stop`)); await until(async () => !(await K.agent(a.name)).live, 10000, 'stopped'); }; const full = /Read only files inside your own folder/;
    await again(T.Dev); let n = (await said(T.Dev)).length; const task = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Add a footer.', detail: 'Small and grey.', agentId: T.Dev.id })); await ok(K.api('POST', `/api/agents/${T.Dev.id}/start`)); await live('Dev');
    let text = await until(async () => (await said(T.Dev)).slice(n).join('\n') || null, 10000, 'its task'); assert.match(text, /Add a footer\. Details: Small and grey\. Work only/); assert.doesNotMatch(text, full); assert.ok(text.length < 900, `${text.length} characters`); assert.equal(text.split(task.id).length - 1, 1, 'once');
    await again(T.Dev); await ok(K.api('POST', `/api/agents/${T.Dev.id}/role`, { roleKey: 'developer', level: 'member', purpose: 'Only CSS' })); await ok(K.api('DELETE', `/api/tasks/${task.id}`)); n = (await said(T.Dev)).length; await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Add a header', agentId: T.Dev.id })); await ok(K.api('POST', `/api/agents/${T.Dev.id}/start`)); await live('Dev'); assert.match((await said(T.Dev)).slice(n).join('\n'), full, 'the whole brief once its role changed');
    const top = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Expense tracker', agentId: T.Cap.id })); await live('Cap'); await ok(K.crew(T.Cap, { cmd: 'propose', text: 'Dev', plan: 'Dev builds it', size: 'small' })); const x = (await K.state()).projects[0].teamPlans.at(-1);
    await ok(K.api('POST', `/api/projects/${PID}/plans/${x.id}`, { accept: true })); await live('Cap'); n = (await said(T.Cap)).length; await ok(K.api('POST', `/api/agents/${T.Cap.id}/engine`, { engine: 'other' }));
    text = await until(async () => (await said(T.Cap)).slice(n).find((m) => m.includes(`top-level task (id ${top.id})`)), 15000, 'its goal, in a new conversation'); assert.match(text, /accepted your plan/); assert.doesNotMatch(text, /first crew propose/);
  });
  test('T4, T5: QA is told what the task asked for, and a refusal says why', async (t) => {
    const { K, T, PID, said, work } = await open(t, { team: { Cap: 'manager', Dev: 'developer', Qa: 'qa' }, env: { KEELFLEET_FRESH_WAIT_MS: '200', KEELFLEET_CHECK_QUIET_MS: '60000' } });
    const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Sign in', detail: 'Lock the account after CRITERIA7 tries.', agentId: T.Dev.id })); work(T.Dev, 'auth/login.js', 'const crypto = require("crypto");\nmodule.exports = (p) => crypto.createHmac("sha256", "k").update(p);\n'); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built; tests pass' }));
    const ask = await until(async () => (await said(T.Qa)).find((m) => m.includes(x.id) && /CRITERIA7/.test(m)), 15000, 'QA hears what was asked'); assert.match(ask, /git checkout --detach [0-9a-f]{40}/);
    await ok(K.api('POST', `/api/agents/${T.Dev.id}/send`, { text: '!perm python3 tool.py', track: false })); const p = await until(async () => (await K.state()).prompts.find((y) => y.status === 'open' && y.routedTo === 'captain'), 15000, 'a request'); await ok(K.crew(T.Cap, { cmd: 'deny', requestId: p.id, text: 'use WHY9 instead' }));
    await until(async () => JSON.stringify((await K.api('GET', `/api/agents/${T.Dev.id}/chat`)).body.events).includes('WHY9'), 10000, 'the reason reaches it');
  });
  test('T6, T7: a reviewer that starts again hears only what to review; a question to the human waits for the Captain\'s next turn', async (t) => {
    const { K, T, PID, said, work } = await open(t, { team: { Cap: 'manager', Dev: 'developer', Crit: 'reviewer' }, env: { KEELFLEET_FRESH_WAIT_MS: '200', KEELFLEET_CAPTAIN_STEPS: 'off' } }); const n = (await said(T.Crit)).length;
    const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Sign in', detail: 'With a password', agentId: T.Dev.id })); work(T.Dev, 'auth/login.js', 'const crypto = require("crypto");\nmodule.exports = (p) => crypto.createHmac("sha256", "k").update(p);\n'); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built; tests pass' }));
    const text = await until(async () => (await said(T.Crit)).slice(n).find((m) => m.includes(x.id)), 15000, 'the review'); assert.doesNotMatch(text, /wait for a task/, 'T6');
    const before = (await said(T.Cap)).length; await ok(K.crew(T.Dev, { cmd: 'ask', text: 'Which QUESTION7?' })); await sleep(1500); assert.ok(!(await said(T.Cap)).slice(before).some((m) => /QUESTION7/.test(m)), 'T7: no turn for it'); await ok(K.api('POST', `/api/agents/${T.Cap.id}/send`, { text: 'hello', track: false })); await until(async () => (await K.api('GET', `/api/agents/${T.Cap.id}/chat`)).body.events.some((e) => /QUESTION7/.test(e.text || '')), 10000, 'it hears with the next message');
  });
  test('Q12: only the Captain starts, stops and restarts teammates, never itself, another manager or a paused one', async (t) => {
    const { K, T, live } = await open(t, { team: { Cap: 'manager', Dev: 'developer', Crit: 'reviewer' }, env: { KEELFLEET_CAPTAIN_STEPS: 'off' } }); const crew = async (a, cmd, to) => { const r = await K.crew(a, { cmd, to, text: 'REASON12' }); return [r.status, JSON.stringify(r.body)]; };
    for (const cmd of ['start', 'stop', 'restart']) { assert.equal((await crew(T.Dev, cmd, 'Crit'))[0], 403, cmd); assert.equal((await crew(T.Cap, cmd, 'Cap'))[0], 403, `${cmd} itself`); assert.equal((await crew(T.Cap, cmd, 'Nobody'))[0], 404, cmd); assert.equal((await crew(T.Cap, cmd, ''))[0], 400, cmd); }
    let r = await crew(T.Cap, 'start', 'Dev'); assert.equal(r[0], 200); assert.match(r[1], /already running/);
    r = await crew(T.Cap, 'stop', 'Dev'); assert.equal(r[0], 200, r[1]); await until(async () => !(await K.agent('Dev')).live, 10000, 'stopped'); assert.match((await crew(T.Cap, 'stop', 'Dev'))[1], /already stopped/);
    r = await crew(T.Cap, 'start', 'Dev'); assert.equal(r[0], 200, r[1]); await live('Dev');
    const was = (await K.agent('Dev')).lastStartedAt; r = await crew(T.Cap, 'restart', 'Dev'); assert.equal(r[0], 200, r[1]); await until(async () => { const a = await K.agent('Dev'); return a.live && a.lastStartedAt > was; }, 15000, 'restarted'); assert.equal((await crew(T.Cap, 'restart', 'Dev'))[0] >= 400, true, 'not twice in a row');
    assert.ok((await K.state()).events.some((e) => /Cap stopped Dev: "REASON12"/.test(e.text)), 'with who and why in the log');
    await ok(K.api('POST', `/api/agents/${T.Crit.id}/pause`, {})); assert.equal((await crew(T.Cap, 'start', 'Crit'))[0], 409, 'a paused one');
  });
  test('C2: what git can\'t answer is asked about, and nothing is merged until it can', async (t) => {
    const bin = tmp('kf-git-'); const off = path.join(bin, 'off'); const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ -e ${off} ]; then case "$*" in *"%(refname) %(objectname) refs/heads") echo "fatal: no" >&2; exit 128;; esac; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
    const { K, T, PID, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: { PATH: `${bin}:${process.env.PATH}` } }); const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Part', agentId: T.Dev.id })); work(T.Dev, 'work.js');
    fs.writeFileSync(off, ''); await ok(K.crew(T.Dev, { cmd: 'done', taskId: x.id, text: 'built; tests pass' })); await K.api('PATCH', `/api/tasks/${x.id}`, { status: 'done', confirm: true });
    const m = await until(async () => (await K.state()).merges.find((y) => y.status === 'open'), 15000, 'you are asked'); assert.equal(m.branches[0].commits, null);
    const r = await K.api('POST', `/api/merges/${m.id}/approve`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /can't tell/); assert.ok(!fs.existsSync(path.join(REPO, 'work.js')));
    fs.rmSync(off); await ok(K.api('POST', `/api/merges/${m.id}/approve`, {})); assert.ok(fs.existsSync(path.join(REPO, 'work.js')));
  });
  test('P9: a stopped teammate\'s branch is looked at less often', async (t) => {
    const bin = tmp('kf-git-'); const log = path.join(bin, 'log'); const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(); fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$@" >> ${log}\nexec ${real} "$@"\n`, { mode: 0o755 });
    const { K, T, work } = await open(t, { team: { Dev: 'developer' }, env: { PATH: `${bin}:${process.env.PATH}`, KEELFLEET_REST_MS: '8000' } }); work(T.Dev, 'a.js'); await until(async () => ((await K.agent('Dev')).changes || {}).commits === 1, 12000, 'its commit is seen'); await ok(K.api('POST', `/api/agents/${T.Dev.id}/stop`)); await until(async () => !(await K.agent('Dev')).live, 10000, 'stopped'); await sleep(5500);
    const n = () => fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.includes('worktrees/dev status')).length; const was = n(); await sleep(15500); assert.ok(n() - was <= 2, /* at most every 8 seconds, also when the last look found nothing new */ `${n() - was} looks in 15 seconds`);
  });
  test('T8, T11: a waiting task for an idle teammate wakes the Captain at once; a first brief says each rule once', async (t) => {
    const { K, T, PID, said } = await open(t, { team: { Cap: 'manager', A: 'developer', B: 'developer' }, env: { KEELFLEET_CAPTAIN_STEPS: 'off' } }); const first = (await said(T.A))[0];
    for (const x of [/KEELFLEET_SCRATCH is/, /Read only files inside/, /sleep/]) assert.equal(first.split(x).length, 2, `${x} once`); assert.ok(first.length < 2650, `${first.length} characters`);
    await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Goal', agentId: T.Cap.id })); await ok(K.crew(T.Cap, { cmd: 'propose', text: 'A, B', plan: '1. x', size: 'medium' })); const x = (await K.state()).projects[0].teamPlans.at(-1); await ok(K.api('POST', `/api/projects/${PID}/plans/${x.id}`, { accept: true }));
    await ok(K.crew(T.Cap, { cmd: 'task.add', title: 'slice A', to: 'A', files: 'src/a/', size: 'medium' })); await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Nobody has this' }));
    await until(async () => (await said(T.Cap)).some((m) => /B \([^\n]* has no task, while/.test(m)), 15000, 'the Captain hears at once');
  });

  // P8: git work no longer blocks the server, so other things happen in between. A git of our own does something just before a
  // chosen command runs: when, a part of that command; act, what to do then; every: not only the first time.
  const slowGit = () => {
    const dir = tmp('kf-git-'); const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim(); const f = (n) => path.join(dir, n);
    fs.writeFileSync(f('git'), `#!/bin/sh\nif [ -f "${f('when')}" ]; then w=$(cat "${f('when')}"); case "$*" in *"$w"*) [ -f "${f('every')}" ] || rm -f "${f('when')}"; touch "${f('hit')}"; PATH="${path.dirname(real)}:$PATH" sh "${f('act')}" >/dev/null 2>&1;; esac; fi\nexec "${real}" "$@"\n`, { mode: 0o755 });
    return { env: { PATH: `${dir}:${process.env.PATH}` }, at: (when, act, every = false) => { for (const n of ['hit', 'every', 'when']) fs.rmSync(f(n), { force: true }); fs.writeFileSync(f('act'), act); if (every) fs.writeFileSync(f('every'), ''); fs.writeFileSync(f('when'), when); }, hit: () => until(() => fs.existsSync(f('hit')), 10000, 'git got there'), off: () => fs.rmSync(f('when'), { force: true }) };
  };
  const commitIn = (dir, f) => `cd "${dir}" && echo 1 > ${f} && git add ${f} && git -c user.name=t -c user.email=t@t.example commit -q -m ${f}`;
  test('P8: the server answers while a task is finished, its branch is merged and its changes are shown', async (t) => {
    const g = slowGit(); const { K, T, PID, REPO, work } = await open(t, { team: { Dev: 'developer', Crit: 'reviewer' }, env: g.env }); const a = T.Dev;
    const free = async (what, job) => { await g.hit(); let worst = 0; let over = false; job.then(() => { over = true; }); let n = 0; while (!over) { const t0 = now(); await ok(K.api('GET', '/api/state')); worst = Math.max(worst, now() - t0); n++; } assert.ok(n > 3 && worst < 700, `${what}: ${n} answers, the slowest after ${worst} ms`); return job; };
    const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One', agentId: a.id })); work(a, 'one.js');
    g.at('--numstat', 'sleep 1.5'); const r = await ok(free('finishing', K.crew(a, { cmd: 'done', text: 'done' }))); assert.match(r.message, /waiting for|approved automatically/, 'the answer still says where the task is'); assert.ok(x.id);
    g.at('merge -q --ff-only', 'sleep 1.5'); await ok(free('merging', K.api('POST', `/api/agents/${a.id}/merge`, {}))); assert.ok(fs.existsSync(path.join(REPO, 'one.js')));
    work(a, 'two.js'); g.at('--no-color', 'sleep 1.5'); await ok(free('showing', K.api('GET', `/api/agents/${a.id}/changes`)));
  });
  test('P8: a commit made while a task is looked at is part of what is rated, or the task is rated as unseen', async (t) => {
    const g = slowGit(); const { K, T, PID, work, task } = await open(t, { team: { Dev: 'developer', Crit: 'reviewer' }, env: g.env }); const a = T.Dev;
    const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One', agentId: a.id })); work(a, 'one.js');
    g.at('--numstat', commitIn(a.cwd, 'late.js')); await ok(K.crew(a, { cmd: 'done', text: 'done' })); let y = await task(x.id); assert.equal(y.commit, git(a.cwd, 'rev-parse', 'HEAD')); assert.deepEqual(y.files.sort(), ['late.js', 'one.js']);
    await ok(K.api('PATCH', `/api/tasks/${x.id}`, { status: 'doing', note: 'again' })); g.at('--numstat', commitIn(a.cwd, 'x$$.js'), true); await ok(K.crew(a, { cmd: 'done', text: 'done' })); g.off(); y = await task(x.id);
    assert.equal(y.risk.level, 'high'); assert.match(y.risk.reasons.join(), /couldn't see what changed/); assert.equal(y.status, 'review');
  });
  test('P8: a task taken back, or its teammate removed, while it is looked at stays as it is', async (t) => {
    const g = slowGit(); const { K, T, PID, work, task } = await open(t, { team: { Dev: 'developer', Two: 'developer', Crit: 'reviewer' }, env: g.env });
    const give = async (a) => { const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: `For ${a.name}`, agentId: a.id })); work(a, `${a.slug}.js`); g.at('--numstat', 'sleep 1'); const d = K.crew(a, { cmd: 'done', text: 'done' }); await g.hit(); return { x, d }; };
    const one = await give(T.Dev); await ok(K.api('PATCH', `/api/tasks/${one.x.id}`, { status: 'doing', note: 'not yet' })); await one.d; assert.equal((await task(one.x.id)).status, 'doing'); assert.ok(!(await task(one.x.id)).risk);
    const two = await give(T.Two); await ok(K.api('POST', `/api/agents/${T.Two.id}/remove`, {})); await two.d; const y = await task(two.x.id); assert.equal(y.status, 'todo'); assert.ok(!y.risk); assert.ok(!(await K.state()).events.some((e) => /unexpected error|Risk check failed/.test(e.text)));
  });
  test('P8: finishing and merging in one project take turns, and both are whole', async (t) => {
    const g = slowGit(); const { K, T, PID, REPO, work, task } = await open(t, { team: { Dev: 'developer', Mate: 'developer', Crit: 'reviewer' }, env: g.env });
    const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One', agentId: T.Dev.id })); work(T.Dev, 'one.js'); work(T.Mate, 'mate.js'); g.at('merge -q --ff-only', 'sleep 4');
    const m = K.api('POST', `/api/agents/${T.Mate.id}/merge`, {}); await g.hit(); let first = false; m.then(() => { first = true; }); const early = []; const after = (r, what) => r.then(() => { if (!first) early.push(what); }); const d = K.crew(T.Dev, { cmd: 'done', text: 'done' }); const both = K.api('POST', `/api/agents/${T.Dev.id}/merge`, {}); after(d, 'finished'); after(both, 'merged');
    for (const until = now() + 2500; now() < until;) { assert.ok(!(await task(x.id)).risk, 'not looked at before the merge is over'); assert.ok(!fs.existsSync(path.join(REPO, 'one.js'))); await sleep(100); } assert.deepEqual(early, []); await ok(m); await ok(d); await ok(both);
    const y = await task(x.id); assert.equal(y.commit, git(T.Dev.cwd, 'rev-parse', 'HEAD')); assert.deepEqual(y.files, ['one.js']); for (const f of ['one.js', 'mate.js']) assert.ok(fs.existsSync(path.join(REPO, f)), f);
    assert.equal(git(REPO, 'status', '--porcelain', '--', '.', ':(exclude).keelfleet'), ''); assert.equal(git(REPO, 'rev-list', '--merges', '--count', 'HEAD'), '2');
    const said = (await K.state()).events.map((e) => e.text); assert.ok(said.findIndex((s) => /Merged Mate's/.test(s)) < said.findIndex((s) => /"One" is .* risk/.test(s)) === (said.findIndex((s) => /Merged Mate's/.test(s)) < said.findIndex((s) => /Merged Dev's/.test(s))), 'in the order they were asked for');
  });
  test('P8: two approvals at once merge once, and one after another merge both', async (t) => {
    const g = slowGit(); const { K, T, PID, REPO, work, task } = await open(t, { team: { Cap: 'manager', Dev: 'developer' }, env: { ...g.env, KEELFLEET_CAPTAIN_STEPS: 'off' } }); const merges = () => Number(git(REPO, 'rev-list', '--merges', '--count', 'HEAD'));
    const goal = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Goal', agentId: T.Cap.id })); work(T.Cap, 'cap.js'); await ok(K.crew(T.Cap, { cmd: 'done', text: 'built', tests: 'ok', run: 'x' }));
    const yes = () => K.api('PATCH', `/api/tasks/${goal.id}`, { status: 'done', merge: true, confirm: true }); g.at('merge -q --ff-only', 'sleep 1'); const r = await Promise.all([yes(), yes()]); assert.deepEqual(r.map((x) => x.status), [200, 200], JSON.stringify(r.map((x) => x.body))); assert.equal(merges(), 1); assert.equal((await task(goal.id)).status, 'done'); assert.equal((await K.state()).events.filter((e) => /Destination reached/.test(e.text)).length, 1);
    const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Two', agentId: T.Dev.id })); work(T.Dev, 'two.js'); await ok(K.crew(T.Dev, { cmd: 'done', text: 'done' })); await ok(K.api('PATCH', `/api/tasks/${x.id}`, { status: 'done', confirm: true })); await ok(K.crew(T.Cap, { cmd: 'merge', taskId: x.id }));
    const m = await until(async () => (await K.state()).merges.find((y) => y.status === 'open'), 10000, 'the request'); g.at('merge -q --ff-only', 'sleep 1'); const twice = await Promise.all([0, 1].map(() => K.api('POST', `/api/merges/${m.id}/approve`, {}))); assert.deepEqual(twice.map((y) => y.status).sort(), [200, 409]); assert.match(twice.find((y) => y.status === 409).body.error, /decided already/); assert.equal(merges(), 2);
  });
  test('P8: closing in the middle of a merge leaves nothing behind, and the next start can merge there', async (t) => {
    for (const kill of ['SIGTERM', 'SIGKILL']) {
      const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: { KEELFLEET_GIT_PROGRAMS: 'on' } }); git(REPO, 'branch', 'next'); work(T.Dev, 'one.js'); const was = git(REPO, 'rev-parse', 'next'); const hook = path.join(REPO, '.git', 'hooks', 'pre-merge-commit'); fs.writeFileSync(hook, `#!/bin/sh\ntouch ${hook}.hit\nsleep 12\n`, { mode: 0o755 });
      const m = K.api('POST', `/api/agents/${T.Dev.id}/merge`, { into: 'next' }).catch(() => ({ status: 0 })); await until(() => fs.existsSync(`${hook}.hit`), 10000, 'the merge'); const gone = new Promise((r) => K.proc.once('exit', r)); const at = now(); K.proc.kill(kill); await gone; await m; assert.ok(now() - at < 11000, `${now() - at} ms`);
      const left = () => fs.readdirSync(path.join(REPO, '.keelfleet')).filter((n) => n.startsWith('merge-')); if (kill === 'SIGTERM') assert.deepEqual(left(), [], 'it cleans up before it ends'); fs.rmSync(hook); const K2 = await startServer({ data: K.DATA, engines: { claude: claude() } }); t.after(() => K2.stop()); assert.deepEqual(left(), []);
      assert.equal(git(REPO, 'rev-parse', 'next'), was); await ok(K2.api('POST', `/api/agents/${T.Dev.id}/merge`, { into: 'next' })); assert.ok(git(REPO, 'ls-tree', '--name-only', 'next').includes('one.js'));
    }
  });
  test('P8: a merge that met another commit or branch than the one looked at is taken back', async (t) => {
    const g = slowGit(); const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: g.env }); work(T.Dev, 'one.js'); const merge = (into) => K.api('POST', `/api/agents/${T.Dev.id}/merge`, into ? { into } : {}); const main = () => git(REPO, 'rev-parse', 'main');
    g.at('merge -q --ff-only', commitIn(REPO, 'mine.js')); let r = await merge(); assert.equal(r.status, 409); assert.match(r.body.error, /main changed while Keelfleet looked/); assert.ok(fs.existsSync(path.join(REPO, 'mine.js')), 'your commit stays'); assert.ok(!fs.existsSync(path.join(REPO, 'one.js'))); assert.equal(git(REPO, 'rev-list', '--merges', '--count', 'main'), '0');
    const was = main(); g.at('merge -q --ff-only', `git -C "${REPO}" switch -q -c other`); r = await merge(); assert.equal(r.status, 409); assert.equal(main(), was); assert.equal(git(REPO, 'rev-parse', 'other'), was, 'nor is it in the branch you switched to'); assert.equal(git(REPO, 'status', '--porcelain', '--', '.', ':(exclude).keelfleet'), ''); git(REPO, 'switch', '-q', 'main');
    await ok(merge()); assert.ok(fs.existsSync(path.join(REPO, 'one.js'))); assert.equal(git(REPO, 'rev-parse', 'main^1'), was); git(REPO, 'branch', 'next', was); await ok(merge('next')); assert.equal(git(REPO, 'rev-parse', 'next^1'), was); await ok(merge('next'));
  });
  test('P8: a merge that fails leaves what you had staged, and says what is true', async (t) => {
    const g = slowGit(); const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: g.env }); const f = path.join(REPO, '.claude', 'settings.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}\n'); git(REPO, 'add', '-f', '.claude/settings.json'); git(REPO, 'commit', '-qm', 'settings');
    work(T.Dev, 'one.js'); const merge = async () => { const r = await K.api('POST', `/api/agents/${T.Dev.id}/merge`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /nothing was changed/); return r.body.error; };
    fs.writeFileSync(f, '{"mine":1}\n'); git(REPO, 'add', '-f', '.claude/settings.json'); await merge(); assert.equal(fs.readFileSync(f, 'utf8'), '{"mine":1}\n'); assert.equal(git(REPO, 'diff', '--cached', '--name-only'), '.claude/settings.json', 'still staged');
    git(REPO, 'reset', '-q', '--hard'); const keep = ['README.md', 'fresh.txt']; g.at('merge -q --ff-only', `cd "${REPO}" && echo new >> README.md && echo fresh > fresh.txt && git add README.md fresh.txt`); await ok(K.api('POST', `/api/agents/${T.Dev.id}/merge`, {})); // staged at the last moment: it stays yours, staged and not in the merge
    assert.equal(git(REPO, 'ls-tree', '--name-only', 'HEAD', 'fresh.txt'), '');
    assert.equal(git(REPO, 'diff', '--cached', '--name-only'), keep.join('\n')); assert.match(fs.readFileSync(path.join(REPO, 'README.md'), 'utf8'), /new/); git(REPO, 'reset', '-q', '--hard');
    fs.writeFileSync(path.join(REPO, 'clash.js'), 'yours\n'); git(REPO, 'add', 'clash.js'); git(REPO, 'commit', '-qm', 'yours'); work(T.Dev, 'clash.js'); fs.writeFileSync(f, '{"mine":1}\n'); assert.match(await merge(), /Merge conflict/); assert.equal(fs.readFileSync(f, 'utf8'), '{"mine":1}\n', 'changed, not staged'); assert.equal(execFileSync('git', ['-C', REPO, 'status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }), ' M .claude/settings.json\n', 'and nothing else'); git(REPO, 'reset', '-q', '--hard');
  });
  test('P8: an older merge of yours is never taken back for Keelfleet\'s', async (t) => {
    const g = slowGit(); const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: g.env }); work(T.Dev, 'one.js'); git(REPO, 'switch', '-q', '-c', 'mine'); git(REPO, 'merge', '-q', '--no-ff', '-m', 'my merge', 'keelfleet/dev'); const was = git(REPO, 'rev-parse', 'mine'); git(REPO, 'switch', '-q', 'main');
    g.at('merge -q --ff-only', `git -C "${REPO}" switch -q mine`); const r = await K.api('POST', `/api/agents/${T.Dev.id}/merge`, { into: 'main' }); assert.equal(r.status, 409, JSON.stringify(r.body)); assert.match(r.body.error, /nothing was merged/); assert.equal(git(REPO, 'rev-parse', 'mine'), was);
  });
  test('P8: closing in the middle of a merge of several branches starts no other one', async (t) => {
    const g = slowGit(); const { K, T, REPO, PID, work } = await open(t, { team: { Cap: 'manager', Dev: 'developer', Mate: 'developer' }, env: g.env }); work(T.Dev, 'one.js'); work(T.Mate, 'two.js');
    const top = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Both', agentId: T.Cap.id })); await K.api('PATCH', `/api/tasks/${top.id}`, { status: 'done', confirm: true }); const m = await until(async () => (await K.state()).merges.find((x) => x.status === 'open' && x.branches.length === 2), 15000, 'the question');
    g.at('merge -q --ff-only', 'sleep 3'); const r = K.api('POST', `/api/merges/${m.id}/approve`, {}).catch(() => null); await g.hit(); const gone = new Promise((x) => K.proc.once('exit', x)); K.proc.kill('SIGTERM'); await gone; await r;
    assert.equal(git(REPO, 'rev-list', '--merges', '--count', 'main'), '1', 'the one that was running ends'); assert.equal(git(REPO, 'status', '--porcelain', '--untracked-files=no'), '');
  });
  test('P8: a merge that takes too long and is stopped leaves the project folder clean', async (t) => {
    const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: { KEELFLEET_GIT_CHANGE_MS: '2500', KEELFLEET_GIT_PROGRAMS: 'on' } }); work(T.Dev, 'one.js'); const hook = path.join(REPO, '.git', 'hooks', 'pre-merge-commit'); fs.writeFileSync(hook, '#!/bin/sh\nsleep 8\n', { mode: 0o755 });
    const r = await K.api('POST', `/api/agents/${T.Dev.id}/merge`, {}); assert.equal(r.status, 409); assert.match(r.body.error, /nothing was changed/); assert.equal(git(REPO, 'status', '--porcelain', '--', '.', ':(exclude).keelfleet'), '');
    fs.writeFileSync(hook, '#!/bin/sh\necho mine > mine.txt; git add mine.txt\nsleep 8\n', { mode: 0o755 }); const r2 = await K.api('POST', `/api/agents/${T.Dev.id}/merge`, {}); assert.equal(r2.status, 409); assert.match(r2.body.error, /it left changes/); // something of yours, staged while it ran
    assert.equal(fs.readFileSync(path.join(REPO, 'mine.txt'), 'utf8'), 'mine\n'); assert.match(git(REPO, 'diff', '--cached', '--name-only'), /mine\.txt/); git(REPO, 'reset', '-q', '--hard'); fs.rmSync(hook); await ok(K.api('POST', `/api/agents/${T.Dev.id}/merge`, {})); assert.ok(fs.existsSync(path.join(REPO, 'one.js')));
  });
  test('P8: a task given to the Captain and approved in one request is approved', async (t) => {
    const { K, T, PID, task } = await open(t, { team: { Cap: 'manager' } }); const x = await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'One' })); await ok(K.api('PATCH', `/api/tasks/${x.id}`, { agentId: T.Cap.id, status: 'done' })); assert.equal((await task(x.id)).status, 'done');
  });
  test('P8: a new teammate with a removed one\'s name keeps its work, also when the removal has to wait', async (t) => {
    const g = slowGit(); const { K, T, REPO, add, live, work } = await open(t, { team: { Dev: 'developer', Mate: 'developer' }, env: g.env }); const old = T.Dev; work(old, 'old.js'); work(T.Mate, 'mate.js');
    g.at('merge -q --ff-only', 'sleep 6'); const m = K.api('POST', `/api/agents/${T.Mate.id}/merge`, {}); await g.hit(); await ok(K.api('POST', `/api/agents/${old.id}/remove`, { deleteWork: true })); await add('Dev', 'developer'); await live('Dev'); work(T.Dev, 'new.js'); await ok(m);
    await until(() => !fs.existsSync(old.cwd) && !git(REPO, 'branch', '--list', 'keelfleet/dev'), 10000, 'the old folder and branch go'); assert.notEqual(T.Dev.cwd, old.cwd); assert.ok(fs.existsSync(path.join(T.Dev.cwd, 'new.js'))); assert.ok(git(T.Dev.cwd, 'log', '--oneline', '-1').includes('new.js'));
  });
  test('P8: a teammate that moved to another project while its merge waited in line isn\'t merged', async (t) => {
    const g = slowGit(); const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer', Mate: 'developer' }, env: g.env }); work(T.Dev, 'one.js'); work(T.Mate, 'mate.js');
    const other = await ok(K.api('POST', '/api/projects', { path: makeRepo(), name: 'Other' })); await ok(K.api('POST', `/api/agents/${T.Dev.id}/share`, { shared: true }));
    g.at('merge -q --ff-only', 'sleep 2'); const first = K.api('POST', `/api/agents/${T.Mate.id}/merge`, {}); await g.hit(); const second = K.api('POST', `/api/agents/${T.Dev.id}/merge`, {}); await sleep(200); await ok(K.api('POST', `/api/agents/${T.Dev.id}/move`, { projectId: other.id }));
    await ok(first); const r = await second; assert.equal(r.status, 409, JSON.stringify(r.body)); assert.match(r.body.error, /no longer in this project/); assert.ok(fs.existsSync(path.join(REPO, 'mate.js'))); assert.ok(!fs.existsSync(path.join(REPO, 'one.js')));
  });
  test('P8: what is merged is what was searched, also when somebody commits meanwhile', async (t) => {
    const g = slowGit(); const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: g.env }); const a = T.Dev; const merge = (into) => K.api('POST', `/api/agents/${a.id}/merge`, into ? { into } : {}); const has = (f, ref = 'HEAD') => git(REPO, 'ls-tree', '-r', '--name-only', ref).split('\n').includes(f);
    work(a, 'one.js'); g.at('--remerge-diff', commitIn(REPO, 'mine.js')); let r = await merge(); assert.equal(r.status, 409); assert.match(r.body.error, /changed while Keelfleet looked/); assert.ok(has('mine.js') && !has('one.js')); await ok(merge()); assert.ok(has('one.js'));
    work(a, 'two.js'); g.at('--remerge-diff', commitIn(a.cwd, 'late.js')); await ok(merge()); assert.ok(has('two.js')); assert.ok(!has('late.js'), 'nobody searched that one');
    git(REPO, 'branch', 'next'); g.at('update-ref', `cd "${REPO}" && git branch -f next HEAD~1`); r = await merge('next'); assert.equal(r.status, 409); assert.match(r.body.error, /changed while/); assert.equal(git(REPO, 'worktree', 'list').split('\n').filter((l) => /merge-/.test(l)).length, 0, 'nothing is left behind'); await ok(merge('next')); assert.ok(has('late.js', 'next'));
  });
  test('P8: a slice sent back while the slices are merged stops the integration', async (t) => {
    const g = slowGit(); const { K, T, PID, work, task } = await open(t, { team: { Cap: 'manager', A: 'developer', B: 'developer' }, env: { ...g.env, KEELFLEET_CAPTAIN_STEPS: 'off' } });
    await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Goal', agentId: T.Cap.id })); const ids = {}; for (const n of ['A', 'B']) { await ok(K.crew(T.Cap, { cmd: 'task.add', title: `slice ${n}`, to: n, files: `src/${n.toLowerCase()}/`, size: 'medium' })); ids[n] = (await K.state()).tasks.find((x) => x.title === `slice ${n}`).id; }
    for (const n of ['A', 'B']) { work(T[n], `src/${n.toLowerCase()}/x.js`); await ok(K.crew(T[n], { cmd: 'done', text: 'done' })); assert.equal((await task(ids[n])).stage, 'integrate', n); }
    g.at('merge --no-ff', 'sleep 1'); const r = K.crew(T.Cap, { cmd: 'integrate' }); await g.hit(); await ok(K.api('PATCH', `/api/tasks/${ids.A}`, { status: 'doing', note: 'one more thing' })); const x = await r; assert.equal(x.status, 409, JSON.stringify(x.body)); assert.match(x.body.error, /changed while the slices were merged/);
    assert.equal((await task(ids.A)).status, 'doing'); assert.equal((await task(ids.B)).stage, 'integrate'); assert.ok(!(await K.state()).tasks.some((y) => y.integration)); work(T.A, 'src/a/y.js'); await ok(K.crew(T.A, { cmd: 'done', text: 'again' })); await ok(K.crew(T.Cap, { cmd: 'integrate' })); assert.ok(fs.existsSync(path.join(T.Cap.cwd, 'src/a/y.js')));
  });
  test('P8: closing Keelfleet lets a merge that is running end first', async (t) => {
    const g = slowGit(); const { K, T, REPO, work } = await open(t, { team: { Dev: 'developer' }, env: g.env }); work(T.Dev, 'one.js'); git(REPO, 'branch', 'next'); g.at('update-ref', 'sleep 1'); const r = K.api('POST', `/api/agents/${T.Dev.id}/merge`, { into: 'next' }).catch(() => null); await g.hit(); await K.stop(); await r;
    assert.ok(git(REPO, 'ls-tree', '-r', '--name-only', 'next').split('\n').includes('one.js')); assert.ok(!fs.readdirSync(path.join(REPO, '.keelfleet')).some((f) => f.startsWith('merge-')));
  });
});
