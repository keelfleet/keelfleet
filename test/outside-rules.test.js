// The outside final review (KF-F01 to KF-F11), what can be tested without a server. Every secret here is made up.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const { makeRepo, git, TMP } = require('./harness');

const lib = (n) => require(`../lib/${n}`); const tmp = (p) => fs.mkdtempSync(path.join(TMP, p)); const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const commit = (d, files, m = 'x') => { for (const [f, text] of Object.entries(files)) put(path.join(d, f), text); git(d, 'add', '-A'); git(d, 'commit', '-qm', m); };

test('KF-F01: looking at a demo\'s packages deletes nothing, and a link instead of them is neither followed nor kept', async () => {
  const DEMO = lib('demo'); const repo = makeRepo(); const scratch = path.join(repo, '.keelfleet', 'tmp'); const far = tmp('kf-far-'); const mine = ['.cache', '.vite', '.vite-temp'].map((c) => put(path.join(far, c, 'sentinel'), 'mine'));
  DEMO.prepare(repo, scratch, 'main'); const mods = path.join(scratch, '.demo', 'node_modules'); fs.symlinkSync(far, mods);
  assert.equal(await DEMO.packagesMark(mods), null); for (const f of mine) assert.equal(fs.readFileSync(f, 'utf8'), 'mine', 'after the look');
  DEMO.prepare(repo, scratch, 'main', true); for (const f of mine) assert.ok(fs.existsSync(f), 'after the next demo was prepared'); assert.ok(!fs.existsSync(mods), 'and the link is gone');
  fs.mkdirSync(mods); for (const c of ['.cache', '.vite']) fs.symlinkSync(path.join(far, c), path.join(mods, c)); await DEMO.packagesMark(mods); DEMO.prepare(repo, scratch, 'main', true); for (const f of mine) assert.ok(fs.existsSync(f), 'caches that are links');
});
test('KF-F01: a program that keeps swapping the folder for a link while it is looked at and prepared reaches nothing outside', async () => {
  const DEMO = lib('demo'); const repo = makeRepo(); commit(repo, { 'package.json': '{"dependencies":{"a":"1"}}', 'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/a': { version: '1.0.0' } } }) });
  const scratch = path.join(repo, '.keelfleet', 'tmp'); const far = tmp('kf-far-'); const { need } = DEMO.prepare(repo, scratch, 'main'); DEMO.installed(scratch, need); const mods = path.join(scratch, '.demo', 'node_modules');
  const swap = spawn(process.execPath, ['-e', `const fs = require('fs'); const [m, far] = process.argv.slice(1); const t = (f) => { try { f(); } catch { /* busy */ } };
    process.send('on'); const end = Date.now() + 20000; const rest = (ms) => { const e = performance.now() + ms; while (performance.now() < e); }; while (Date.now() < end) { t(() => fs.mkdirSync(m)); t(() => fs.mkdirSync(m + '/.cache')); rest(Math.random()); t(() => fs.renameSync(m, m + '.away')); t(() => fs.symlinkSync(far, m)); rest(Math.random() * 2); t(() => fs.unlinkSync(m)); t(() => fs.renameSync(m + '.away', m)); }`, mods, far], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  try {
    await new Promise((r, no) => { swap.once('message', r); swap.once('exit', () => no(new Error('the swapper ended'))); }); const end = Date.now() + 2500; let n = 0;
    while (Date.now() < end) {
      for (const c of ['.cache', '.vite', '.vite-temp']) put(path.join(far, c, 'sentinel'), 'mine');
      await DEMO.packagesMark(mods); try { DEMO.prepare(repo, scratch, 'main', true); } catch (e) { assert.match(e.message, /link|demo|checkout/i); } n++;
      for (const c of ['.cache', '.vite', '.vite-temp']) assert.ok(fs.existsSync(path.join(far, c, 'sentinel')), `${c}, round ${n}`);
    }
    assert.ok(n > 3);
  } finally { swap.kill('SIGKILL'); }
});
test('KF-F01: before a demo\'s folder is looked at, everything the last one started has ended', async () => {
  const DEMO = lib('demo'); const dir = tmp('kf-demo-'); let pid = 0; const run = () => ({ file: process.execPath, args: ['-e', 'process.on("SIGTERM", () => {}); require("http").createServer((q, s) => s.end()).listen(process.env.PORT, "127.0.0.1")'], env: process.env });
  await new Promise((resolve, reject) => { DEMO.start('halted', { run: (port) => ({ ...run(), env: { ...process.env, PORT: String(port) } }), dir, onSpawn: (p) => { pid = p; }, onChange: (c) => (c.status === 'running' ? resolve() : reject(new Error(c.error))) }); });
  try { await DEMO.halt('halted'); assert.throws(() => process.kill(-pid, 0), /ESRCH/); } finally { try { process.kill(-pid, 'SIGKILL'); } catch { /* ended, as it should */ } }
});
test('KF-F02: node_modules as a link to a folder outside the app is refused, also when a branch brought it', () => {
  const DEMO = lib('demo'); const far = tmp('kf-far-'); put(path.join(far, 'id_marker'), 'MARK'); const repo = makeRepo(); fs.symlinkSync(far, path.join(repo, 'node_modules')); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'packages');
  assert.throws(() => DEMO.prepare(repo, path.join(repo, '.keelfleet', 'tmp'), 'main'), /node_modules in .* is a link to .*outside the app's own folder/); fs.rmSync(path.join(repo, 'node_modules')); put(path.join(repo, 'packages/x'), '1'); fs.symlinkSync('packages', path.join(repo, 'node_modules')); git(repo, 'add', 'packages', 'node_modules'); git(repo, 'commit', '-qm', 'inside');
  assert.ok(DEMO.prepare(repo, path.join(repo, '.keelfleet', 'tmp'), 'main').dir, 'a link that stays inside is the project\'s own business');
});
test('KF-F05: a token with terminal codes inside it is blanked, as a whole and in pieces; the codes around it stay', () => {
  const MASK = lib('mask'); const codes = ['\x1b[31m', '\x1b[0m', '\x1b[38;5;196m', '\x1b[K', '\x1b[1C', '\x1b]0;title\x07', '\x1b(B', '\x1b[5;9H']; const left = (t) => /a1B2a1B2/.test(t.replace(/[^A-Za-z0-9]/g, ''));
  for (const c of codes) for (let i = 1; i < TOKEN.length; i += 3) {
    const text = `a ${TOKEN.slice(0, i)}${c}${TOKEN.slice(i)} b`; const where = JSON.stringify([c, i]); assert.ok(!left(MASK.mask(text)), where); assert.ok(MASK.find(text).length, where);
    for (const size of [1, 7, 40]) { const s = MASK.stream(); let out = ''; for (let j = 0; j < text.length; j += size) { out += s.push(text.slice(j, j + size)); if (s.waiting) out += s.flush(); } assert.ok(!left(out + s.end()), `${where} in pieces of ${size}`); }
  }
  const key = `-----BEGIN \x1b[1mPRIVATE KEY-----\n${'MIIB'.repeat(20)}\n-----END PRIVATE\x1b[0m KEY-----`; assert.ok(!/MIIB/.test(MASK.mask(`x ${key} y`))); assert.equal(MASK.mask(`\x1b[32mok\x1b[0m 12 passed`), '\x1b[32mok\x1b[0m 12 passed'); assert.match(MASK.mask(`\x1b[32m${TOKEN}\x1b[0m`), /^\x1b\[32m\[masked GitHub token\]\x1b\[0m$/);
  MASK.learn(['my-odd-secret-1a2b3c']); assert.ok(!/1a2b3c/.test(MASK.mask('my-odd-\x1b[7msecret-1a2b3c')));
});
test('KF-F05: text with many codes, or none, isn\'t slow to look through', () => {
  const MASK = lib('mask'); for (const line of ['\x1b[32mok\x1b[0m test/a.js: 12 passed \x1b[2K\r\n', 'ok test/a.js: 12 passed\n', '\x1b[', '-----BEGIN ']) { const big = line.repeat(Math.ceil(1e6 / line.length)); const t = process.cpuUsage(); MASK.mask(big); const s = MASK.stream(); for (let i = 0; i < big.length; i += 4000) s.push(big.slice(i, i + 4000)); s.end(); assert.ok(process.cpuUsage(t).user / 1000 < 3000, JSON.stringify(line)); }
});
test('KF-F06: scripts shown to an approver are blanked before they are cut; one somewhere else is named, not read', () => {
  const REQ = lib('requests'); const CMD = lib('cmdrisk'); const d = fs.realpathSync(tmp('kf-scr-')); put(path.join(d, 'own/a.js'), `const t = "${TOKEN}";\n`); put(path.join(d, 'own/long.js'), `${'x'.repeat(39990)}${TOKEN}`); put(path.join(d, 'other/b.js'), 'console.log("theirs")');
  const opts = { cwd: path.join(d, 'own'), roots: [path.join(d, 'own')], read: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } }, inside: CMD.insideAny }; const text = REQ.scriptsText(REQ.scriptsIn(`node a.js long.js ${d}/other/b.js`, opts));
  assert.ok(!/a1B2/.test(text) && !/ghp_/.test(text), 'neither whole nor half'); assert.match(text, /masked GitHub token/); assert.match(text, /other\/b\.js \(not shown/); assert.ok(!text.includes('theirs'));
  assert.ok(!REQ.askText({ approver: 'A', agent: 'B', role: 'r', project: 'p', command: `x ${TOKEN}`, why: TOKEN, nonce: 'n' }).includes(TOKEN));
});
test('KF-F07: every path a branch adds is looked at, also when no line of the file is: empty, renamed, another mode, in a merge', () => {
  const scan = (d) => lib('secretscan').scan(d, 'main', 'w', { env: { PATH: '', KEELFLEET_GITLEAKS: 'off' } }).found.map((x) => x.file); const on = (files = {}) => { const d = makeRepo(); if (Object.keys(files).length) commit(d, files); git(d, 'checkout', '-qb', 'w'); return d; }; const name = `notes-${TOKEN}.txt`;
  let d = on(); commit(d, { [name]: '' }); assert.deepEqual(scan(d), ['a file name'], 'empty'); git(d, 'rm', '-q', name); git(d, 'commit', '-qm', 'gone'); assert.deepEqual(scan(d), ['a file name'], 'it stays in the history');
  d = on({ 'a.txt': 'one\ntwo\n' }); git(d, 'mv', 'a.txt', name); git(d, 'commit', '-qm', 'x'); assert.deepEqual(scan(d), ['a file name'], 'only renamed');
  d = on({ [name]: 'x\n' }); fs.chmodSync(path.join(d, name), 0o755); git(d, 'commit', '-qam', 'x'); assert.deepEqual(scan(d), ['a file name'], 'only its mode');
  d = on(); git(d, 'checkout', '-qb', 'o', 'main'); commit(d, { 'o.js': '1\n' }); git(d, 'checkout', '-q', 'w'); commit(d, { 'w.js': '1\n' }); git(d, 'merge', '-q', '--no-commit', '--no-ff', 'o'); put(path.join(d, name), ''); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'merge'); assert.deepEqual(scan(d), ['a file name'], 'added by a merge');
  d = on(); git(d, 'checkout', '-q', 'main'); commit(d, { [name]: '' }); git(d, 'checkout', '-q', 'w'); commit(d, { 'w.js': '1\n' }); git(d, 'merge', '-q', '--no-edit', 'main'); assert.deepEqual(scan(d), [], 'what main has already isn\'t news');
  d = on({ [name]: '' }); git(d, 'rm', '-q', name); git(d, 'commit', '-qm', 'x'); assert.deepEqual(scan(d), [], 'taking it away is no find');
});
test('KF-F08: no variable gets to an agent by beginning with KEELFLEET_, and Keelfleet\'s own come from the server only', () => {
  const ENV = lib('agentenv'); const env = { PATH: '/bin', KEELFLEET_CUSTOM_SECRET: 'x', KEELFLEET_FOO: TOKEN, KEELFLEET_DB_PASSWORD: 'x', KEELFLEET_PORT: '1', KEELFLEET_TOKEN: 'x', KEELFLEET_AGENT_TOKEN: 'from your shell' };
  assert.deepEqual(ENV.forAgent(env).env, { PATH: '/bin' }); assert.deepEqual(ENV.forAgent(env, ['KEELFLEET_CUSTOM_SECRET', 'KEELFLEET_FOO']).env, { PATH: '/bin' }, 'nor by name'); assert.deepEqual(ENV.scrub(env).env, { PATH: '/bin', KEELFLEET_PORT: '1' });
  const text = ENV.cleanText({ KEELFLEET_AGENT_TOKEN: 'mine', KEELFLEET_FOO: 'x' }, ['KEELFLEET_AGENT_TOKEN']); assert.equal(text, 'unset KEELFLEET_FOO;'); assert.match(ENV.parseAllow('KEELFLEET_FOO').error, /own variables/);
});
test('KF-F09: the proxy refuses this computer\'s own addresses, whatever they look like, and connects to the address it checked', async () => {
  const PROXY = lib('sandboxproxy'); const far = net.createServer((s) => s.pipe(s)); await new Promise((r) => far.listen(0, '127.0.0.1', r)); const dialled = []; let asked = 0; let own = ['203.0.114.7', '2a01:db8::5'];
  const names = { 'good.io': ['93.184.216.34'], 'me.io': ['203.0.114.7'], 'six.io': ['2a01:db8:0:0::5'], 'mapped.io': ['::ffff:203.0.114.7'], 'both.io': ['93.184.216.34', '203.0.114.7'], 'nat.io': ['64:ff9b::7f00:1'], 'old.io': ['::127.0.0.1'] };
  const x = await PROXY.openProxy({ hosts: Object.keys(names), interfaces: () => ({ en0: own.map((address) => ({ address })) }), lookup: (h, o, cb) => { asked++; cb(null, names[h].map((address) => ({ address, family: net.isIP(address) }))); }, connect: (port, ip, cb) => { dialled.push(`${ip}:${port}`); return net.connect(far.address().port, '127.0.0.1', cb); } });
  const say = (t) => new Promise((resolve) => { let got = ''; const s = net.connect(x.port, '127.0.0.1', () => s.write(`CONNECT ${t} HTTP/1.1\r\n\r\n`)); s.on('data', (d) => { got += d; s.destroy(); }); s.on('close', () => resolve(got)); s.on('error', () => resolve(got)); });
  try {
    for (const h of Object.keys(names).slice(1)) assert.match(await say(`${h}:443`), /403/, h); assert.match(await say('good.io:8443'), /403/, 'another port'); assert.deepEqual(dialled, []); asked = 0;
    assert.match(await say('good.io:443'), /200/); assert.deepEqual(dialled, ['93.184.216.34:443']); assert.equal(asked, 1, 'the name is looked up once, so the answer can\'t change in between'); own = ['93.184.216.34']; assert.match(await say('good.io:443'), /403/, 'asked anew each time');
  } finally { x.close(); far.close(); }
  for (const a of Object.values(require('os').networkInterfaces()).flat()) assert.ok(PROXY.inside(a.address) || PROXY.ownAddress(a.address), a.address);
});
test('KF-F10: an agent in a loop is held back, its teammates aren\'t, and it goes on at a steady pace', () => {
  const Q = lib('quota'); const q = Q.createQuota(); let t = 1e12; let taken = 0; let last = null; for (let i = 0; i < 36000; i++, t += 100) { const r = q.take('loop', 'p', 'note', t); if (r) last = r; else taken++; } // an hour, ten a second
  assert.ok(taken >= 1000 && taken <= 120 + 3600, `${taken} in an hour`); assert.match(last.error, /too often.*Nothing was saved.*End your turn/); assert.ok(last.wait > 0); assert.equal(q.take('calm', 'p', 'note', t), null, 'a teammate'); assert.equal(q.take('loop', 'p', 'tasks', t), null, 'reading has its own');
  for (let d = 0; d < 3 * 1440; d++, t += 60000) for (let i = 0; i < 100; i++) if (!q.take('loop', 'p', 'note', t)) taken++; assert.ok(taken < 120 + 3600 + 3000 * 4, `${taken} in three days`);
  const many = Q.createQuota(); let n = 0; for (let a = 0; a < 50; a++) for (let i = 0; i < 120; i++) if (!many.take(`a${a}`, 'p', 'note', t)) n++; assert.equal(n, 600, 'all of a project together'); assert.equal(many.take('z', 'other', 'note', t), null, 'another project'); q.drop('loop'); assert.equal(q.take('loop', 'p', 'note', t), null);
});
test('KF-F10: what waits or is kept has a limit, and a verdict still gets through when others filled the comments', () => {
  const Q = lib('quota'); const of = (n, x) => Array.from({ length: n }, (_, i) => ({ text: `t${i}`, ...x })); assert.equal(Q.askError(of(9, { agentId: 'a' }), 'a', 'new'), null); assert.match(Q.askError(of(10, { agentId: 'a' }), 'a', 'new'), /10 questions of yours wait/); assert.match(Q.askError(of(2, { agentId: 'a' }), 'a', 't1'), /asked exactly this/); assert.equal(Q.askError(of(10, { agentId: 'a' }), 'b', 'new'), null); assert.match(Q.askError(of(50, {}), 'b', 'new'), /this team/);
  assert.match(Q.learnError(of(20, { agentId: 'a' }), 'a'), /20 lessons/); assert.match(Q.commentError({ comments: of(100, { byId: 'a' }) }, 'a', 'x'), /100 comments/); const full = { comments: of(300, { byId: 'x' }) }; assert.match(Q.commentError(full, 'b', 'x'), /aren't taken/); assert.equal(Q.commentError(full, 'qa', 'FAIL: x', 'fail'), null);
  assert.match(Q.commentError({ comments: [{ byId: 'x', text: 'y'.repeat(400e3) }] }, 'b', 'x'), /aren't taken/); assert.match(Q.taskError(of(200)), /200 tasks/); assert.equal(Q.taskError(of(3)), null); assert.match(Q.fileError(999990, 20, 1e6, 'Your notes file'), /is full/); assert.equal(Q.fileError(10, 20, 1e6, 'x'), null);
});
test('KF-F03: an agent may put one commit in its own folder and go back without asking; anything looser is asked about', () => {
  const C = lib('cmdrisk'); const repo = fs.realpathSync(makeRepo()); const d = path.join(repo, '.keelfleet/worktrees/qa'); git(repo, 'worktree', 'add', '-q', '-b', 'keelfleet/qa', d); const sha = git(repo, 'rev-parse', 'HEAD');
  const rate = (c, more = {}) => C.assessCommand(c, { cwd: d, cwdRoot: d, roots: [d, path.join(repo, '.keelfleet')], project: repo, sure: true, branch: 'keelfleet/qa', env: {}, ...more }).level; const see = () => { for (const c of [`git checkout --detach ${sha}`, `git switch --detach ${sha.slice(0, 12)}`, 'git switch keelfleet/qa']) assert.equal(rate(c), 'safe', c); };
  see(); git(d, 'checkout', '-q', '--detach', sha); see(); assert.notEqual(rate('git commit -qm x'), 'safe', 'but no commits there'); git(d, 'checkout', '-q', '-b', 'else'); assert.notEqual(rate(`git checkout --detach ${sha}`), 'safe', 'on a branch that isn\'t its own'); git(d, 'checkout', '-q', 'keelfleet/qa');
  for (const c of ['git checkout --detach main', `git checkout -f --detach ${sha}`, `git checkout ${sha} -- .`, `git checkout --detach ${sha} && rm -rf ../x`]) assert.notEqual(rate(c), 'safe', c); assert.notEqual(rate(`git checkout --detach ${sha}`, { branch: undefined }), 'safe', 'in a shared folder');
});
test('R-NPM: an agent is told to run an install itself, so it becomes a permission request; a question that orders one is not sent', () => {
  const { asksToInstall } = lib('captain'); const R = lib('roles');
  for (const [t, c] of [['Could you run `npm install` in the project folder? I can\'t.', 'npm install'], ['Please run npm ci for me', 'npm ci'], ['I need better-sqlite3. Can you execute pnpm add better-sqlite3?', 'pnpm add better-sqlite3'], ['The human needs to: please run pip install flask, then answer here', 'pip install'], ['Tests need packages.\nnpm install has to be run on your machine', 'npm install']]) assert.equal(asksToInstall(t), c, t);
  for (const t of ['Which database do you want?', 'Should I run npm install or pnpm install?', 'npm install failed with ENOSPC. What now?', 'Do you want left-pad as a dependency?', 'Could you run the app and look at the header?', 'May I add zod with npm install zod? You said no new packages.']) assert.equal(asksToInstall(t), null, t);
  for (const k of Object.keys(R.ROLES)) assert.match(R.roleBrief(k, { name: 'X', playbookPath: 'a', lessons: 'b' }), /Installs.*run them yourself.*permission request.*never ask them to run/s, k); assert.match(lib('help').topicText('requests'), /npm install.*run the command yourself|run the command yourself \(npm install/s);
  const v = lib('cmdrisk').assessCommand('npm install', { cwd: TMP, cwdRoot: TMP, roots: [TMP], project: TMP, env: {} }); assert.equal(v.level, 'high', 'which goes to you');
});
