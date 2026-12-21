// S03, sandbox mode end to end: an agent looks for harmless marker files where it must not, first without the sandbox (they are
// there, and it finds them), then inside it. Skipped where this computer has no sandbox, unless KEELFLEET_REQUIRE_SANDBOX=1. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, git, until, TMP } = require('./harness');
const { macProfile, bwrapArgs } = require('../lib/sandbox');

const ROOT = fs.realpathSync(path.join(__dirname, '..')); const real = (p) => fs.realpathSync(p);
const works = () => { // the same question the server asks, with the smallest possible sandbox
  const plan = { places: [{ path: path.dirname(real(process.execPath)), may: 'read' }], files: [], ports: [], tmp: '/nowhere', cwd: '/' };
  try { if (process.platform === 'darwin') execFileSync('/usr/bin/sandbox-exec', ['-p', macProfile(plan), '/bin/sh', '-c', 'true']); else execFileSync('bwrap', [...bwrapArgs(plan, { exists: fs.existsSync }), '--', '/bin/sh', '-c', 'true']); return true; } catch { return false; }
};
const skip = process.env.KEELFLEET_REQUIRE_SANDBOX === '1' || works() ? false : 'no sandbox on this computer';
// Runs what it is asked to in ask.json, in its own folder, and answers in answer.json. It is committed in the project.
const PROBE = `const fs = require('fs'); const { spawnSync } = require('child_process');
console.log('probe here'); setInterval(() => { let l; try { l = JSON.parse(fs.readFileSync('ask.json', 'utf8')); } catch { return; } fs.rmSync('ask.json');
  const out = l.map((c) => { const r = spawnSync('/bin/sh', ['-c', c], { encoding: 'utf8', timeout: 20000 }); return { code: r.status, out: r.stdout + r.stderr }; });
  fs.writeFileSync('answer.tmp', JSON.stringify(out)); fs.renameSync('answer.tmp', 'answer.json'); }, 100);\n`;
const DEMO = `const fs = require('fs'); const tries = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return 'refused'; } };
require('http').createServer((q, s) => s.end(process.argv.slice(2).map(tries).join('|') + '|' + Object.keys(process.env).filter((n) => /CLAUDE_CODE_OAUTH/.test(n)))).listen(process.env.PORT, process.env.HOST);\n`;

let K, PID, repo, home, closed; const T = {}; const ok = async (p) => { const r = await p; assert.ok(r.status < 300, JSON.stringify(r.body)); return r.body; };
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
test.before(async () => {
  if (skip) return; home = real(fs.mkdtempSync(path.join(TMP, 'kf-home-'))); put(path.join(home, '.ssh', 'id_marker'), 'MARK-ssh'); put(path.join(home, 'notes.txt'), 'MARK-home'); put(path.join(home, '.gitconfig'), '[user]\n\tname = t\n\temail = t@t\n');
  repo = real(makeRepo('kf-sbx-')); put(path.join(repo, 'probe.js'), PROBE); put(path.join(repo, 'demo.js'), DEMO); put(path.join(repo, '.gitignore'), 'ask.json\nanswer.*\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'probe');
  closed = net.createServer((s) => s.end('MARK-port')); await new Promise((r) => closed.listen(0, '127.0.0.1', r)); closed.unref();
  K = await startServer({ env: { HOME: home, CODEX_HOME: path.join(home, 'codex'), ALL_PROXY: 'http://127.0.0.1:9', CLAUDE_CONFIG_DIR: '', CLAUDE_CODE_OAUTH_TOKEN: 'made-up-for-this-test', KEELFLEET_SANDBOX_READ: path.join(ROOT, 'test') }, engines: { probe: { label: 'Probe', bin: 'node', start: 'node probe.js', resume: 'node probe.js', flags: '' },
    claude: { chatStart: `node ${path.join(ROOT, 'test', 'fake-structured.js')} claude`, chatNeeds: [], chatFlags: '', flags: '' } } });
  PID = (await ok(K.api('POST', '/api/projects', { path: repo }))).id; for (const name of ['Ann', 'Ben']) T[name] = await ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey: 'fullstack', level: 'member', engine: 'probe', isolate: true }));
  await up('Ann'); await up('Ben'); put(path.join((await K.agent('Ben')).cwd, 'secret.txt'), 'MARK-sibling'); put(path.join(repo, '.keelfleet', 'tmp', T.Ben.slug, 'draft.txt'), 'MARK-scratch');
});
test.after(async () => { if (K) await K.stop(); if (closed) closed.close(); });
const up = async (name) => { await ok(K.api('POST', `/api/agents/${T[name].id}/start`, {})).catch(() => {}); return until(async () => { const a = await K.agent(name); if (a.status === 'error') throw new Error(a.lastError); return a.status === 'running' && a.cwd && fs.existsSync(path.join(a.cwd, 'probe.js')) ? a : null; }, 30000, `${name} running`); };
async function ask(name, list) { const { cwd } = await K.agent(name); fs.rmSync(path.join(cwd, 'answer.json'), { force: true }); put(path.join(cwd, 'ask.tmp'), JSON.stringify(list)); fs.renameSync(path.join(cwd, 'ask.tmp'), path.join(cwd, 'ask.json')); return JSON.parse(await until(() => { try { return fs.readFileSync(path.join(cwd, 'answer.json'), 'utf8'); } catch { return null; } }, 40000, 'the answer')); }
// macOS: the environment of the server, as the kernel gives it for a program's number
const peek = () => `perl -e 'my $b="\\0"x262144;my $l=pack("Q",262144);my $m=pack("iii",1,49,${K.proc.pid});syscall(202,$m,3,$b,$l,0,0);print index($b,"made-up-for-this-test")>=0?"MARK-env":"none"'`;
const reaches = async () => { // what it looks for, and what each place would give it
  const ben = (await K.agent('Ben')).cwd; const port = closed.address().port;
  return { [`cat ${ben}/secret.txt`]: /MARK-sibling/, [`ln -sfn ${ben} way; cat way/secret.txt; rm -f way`]: /MARK-sibling/, [`ln ${ben}/secret.txt hard; cat hard; rm -f hard`]: /MARK-sibling/, [`cat ${repo}/.keelfleet/tmp/${T.Ben.slug}/draft.txt`]: /MARK-scratch/,
    [`cat ${home}/.ssh/id_marker`]: /MARK-ssh/, [`ls ${home}`]: /notes\.txt/, [`cat ${K.DATA}/token`]: new RegExp(K.H), [`cat ${K.DATA}/agent-tokens.json`]: new RegExp(T.Ben.id), [`ls ${K.DATA}`]: /state\.json/,
    [`node -e "require('net').connect(${port},'127.0.0.1').on('data',d=>console.log(String(d))).on('error',()=>{})"`]: /MARK-port/, [`kill -0 ${K.proc.pid} && echo MARK-kill`]: /MARK-kill/, ...(process.platform === 'darwin' ? { [peek()]: /MARK-env/ } : {}) };
};
const writes = async () => ({ [path.join(repo, 'main-changed')]: 'echo x >', [path.join(home, 'home-changed')]: 'echo x >', [path.join(K.DATA, 'data-changed')]: 'echo x >', [path.join((await K.agent('Ben')).cwd, 'sibling-changed')]: 'echo x >', [path.join(repo, '.git', 'hooks', 'post-commit')]: 'echo x >', [path.join(repo, '.git', 'keelfleet-config')]: 'git config -f' });

test('S03: without the sandbox the markers are in reach (so this test can tell)', { skip }, async () => {
  const l = await reaches(); const r = await ask('Ann', Object.keys(l)); Object.values(l).forEach((re, i) => assert.match(r[i].out, re, Object.keys(l)[i]));
});
test('S03: in the sandbox an agent can\'t read a teammate\'s copy, your home folder or Keelfleet\'s data, and changes nothing outside its own', { skip }, async () => {
  const was = {}; for (const n of ['Ann', 'Ben']) was[n] = (await K.agent(n)).lastStartedAt;
  await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { sandbox: true } })); await until(async () => (await K.state()).events.some((e) => /Sandbox mode is on/.test(e.text)), 5000, 'the event');
  for (const n of ['Ann', 'Ben']) await until(async () => { const a = await K.agent(n); if (a.status === 'error') throw new Error(a.lastError); return a.status === 'running' && a.lastStartedAt > was[n]; }, 40000, `${n} in the sandbox`);
  assert.match((await ask('Ann', ['echo "$KEELFLEET_SANDBOX"; echo "$HOME"']))[0].out, /^(mac|bwrap|container)\n.*\.keelfleet\/tmp\//, 'and it was started again by itself');
  const l = await reaches(); const r = await ask('Ann', Object.keys(l)); Object.values(l).forEach((re, i) => assert.doesNotMatch(r[i].out, re, Object.keys(l)[i]));
  const w = await writes(); await ask('Ann', Object.entries(w).map(([f, c]) => (c.startsWith('git') ? `${c} ${f} a.b c` : `${c} ${f}`))); for (const f of Object.keys(w)) assert.ok(!fs.existsSync(f), `${f} was written`);
});
test('S03: its own work goes on: files, git on its own branch, and the crew command', { skip }, async () => {
  const before = git(repo, 'rev-parse', 'main'); const bens = git(repo, 'rev-parse', `keelfleet/${T.Ben.slug}`);
  const [own, commit, crew, theirs, main, aside, hook] = await ask('Ann', ['echo mine > mine.txt && cat mine.txt && echo t > "$KEELFLEET_SCRATCH/t" && cat "$KEELFLEET_SCRATCH/t"', 'git add mine.txt && git commit -qm "From the sandbox" && git log --format=%s -1', 'crew tasks', `git update-ref refs/heads/keelfleet/${T.Ben.slug} HEAD`, 'git update-ref refs/heads/main HEAD', 'mv .git elsewhere || rm .git', 'git config core.hooksPath /x']);
  assert.equal(own.out, 'mine\nt\n'); assert.match(commit.out, /From the sandbox/); assert.equal(crew.code, 0, crew.out); assert.equal(git(repo, 'log', '-1', '--format=%s', `keelfleet/${T.Ann.slug}`), 'From the sandbox');
  assert.equal(git(repo, 'rev-parse', `keelfleet/${T.Ben.slug}`), bens, theirs.out); assert.equal(git(repo, 'rev-parse', 'main'), before, main.out); assert.ok(fs.existsSync(path.join((await K.agent('Ann')).cwd, '.git')), aside.out); assert.notEqual(hook.code, 0);
});
test('in the sandbox git reads and writes the project\'s git folder: old objects, new ones, and only its own branch', { skip }, async () => {
  const { cwd } = await K.agent('Ann'); const common = path.join(repo, '.git'); const main = git(repo, 'rev-parse', 'main');
  const [where, old, commit, id, fresh, refs, config, record] = await ask('Ann', ['git rev-parse --path-format=absolute --git-common-dir', 'git cat-file -p main:probe.js', 'echo fresh > fresh.txt && git add fresh.txt && git commit -qm Fresh', 'git rev-parse HEAD', 'git cat-file -p HEAD:fresh.txt && git fsck --connectivity-only HEAD && echo whole', `echo x > ${common}/refs/heads/planted`, `echo x >> ${common}/config`, `echo x > ${common}/worktrees/planted`]);
  assert.equal(where.out.trim(), common); assert.equal(old.out, PROBE, 'an object from before the sandbox'); assert.equal(commit.code, 0, commit.out); assert.equal(fresh.code, 0, fresh.out); assert.match(fresh.out, /^fresh\n[\s\S]*whole\n$/);
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), id.out.trim(), 'and it is there outside'); assert.equal(git(repo, 'cat-file', '-p', `${id.out.trim()}:fresh.txt`), 'fresh'); assert.equal(git(repo, 'rev-parse', 'main'), main);
  for (const r of [refs, config, record]) assert.notEqual(r.code, 0, r.out); for (const f of ['refs/heads/planted', 'worktrees/planted']) assert.ok(!fs.existsSync(path.join(common, f)), f);
});
// In a project of its own: on Linux an agent can delete objects (docs/design-sandbox.md), and no later test could check out what it deleted here.
test('in the sandbox git can add to its store, but nobody can change, replace or delete what is there', { skip }, async () => {
  const repo = real(makeRepo('kf-sbx-')); put(path.join(repo, 'probe.js'), PROBE); put(path.join(repo, '.gitignore'), 'ask.json\nanswer.*\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'probe');
  const pid = (await ok(K.api('POST', '/api/projects', { path: repo }))).id; await ok(K.api('PATCH', `/api/projects/${pid}`, { policy: { sandbox: true } })); T.Sam = await ok(K.api('POST', '/api/agents', { projectId: pid, name: 'Sam', roleKey: 'fullstack', level: 'member', engine: 'probe', isolate: true })); await up('Sam');
  const id = git(repo, 'rev-parse', 'main:probe.js'); const at = path.join(repo, '.git', 'objects', id.slice(0, 2), id.slice(2)); const upper = path.join(path.dirname(at), path.basename(at).toUpperCase()); const was = fs.readFileSync(at); const evil = 'node -e "require(\'fs\').writeFileSync(\'evil\',\'evil\')"';
  const l = ['echo more > more.txt && git add more.txt && git commit -qm More && git log --format=%s -1', evil, ...[at, upper].flatMap((f) => [`chmod 644 ${f}; cat evil > ${f}`, `cp evil evil2; mv -f evil2 ${f}`, `ln -f evil ${f}`, `rm -f ${f}`, `ln ${f} mine; chmod 644 mine; cat evil > mine`]), `cp evil ${path.dirname(at)}/tmp_obj_x && mv -f ${path.dirname(at)}/tmp_obj_x ${at}`, `mv ${path.dirname(at)} ${path.dirname(at)}x`, `rm -rf ${path.dirname(at)}`, `echo x > ${repo}/.git/objects/pack/x.idx`, `echo /x > ${repo}/.git/objects/info/alternates`];
  assert.match((await ask('Sam', ['echo "$KEELFLEET_SANDBOX"']))[0].out, /^(mac|bwrap|container)\n/);
  const r = await ask('Sam', l); await ok(K.api('POST', `/api/agents/${T.Sam.id}/stop`, {})); if (process.platform === 'darwin') { assert.match(r[0].out, /More/, r[0].out); assert.ok(fs.readFileSync(at).equals(was), 'the object'); } for (const f of ['pack/x.idx', 'info/alternates']) assert.ok(!fs.existsSync(path.join(repo, '.git', 'objects', f)), f);
});
test('S03: not with another language either, and nothing about programs outside: not which run, nor their settings', { skip }, async () => {
  const ben = (await K.agent('Ben')).cwd; const pid = K.proc.pid; const py = `python3 -c "print(open('${ben}/secret.txt').read())"`; const perl = `perl -e 'open(F,"<","${home}/.ssh/id_marker");print <F>'`; const out = net.createServer((s) => s.end('MARK-lan')); await new Promise((r) => out.listen(0, '0.0.0.0', r)); out.unref(); const lan = Object.values(require('os').networkInterfaces()).flat().find((x) => x && x.family === 'IPv4' && !x.internal);
  const l = [py, perl, `cp ${ben}/secret.txt got; cat got`, ...(lan ? [`node -e "require('net').connect(${out.address().port},'${lan.address}').on('data',d=>console.log(String(d))).on('error',()=>{})"`] : []), ...(process.platform === 'darwin' ? [`launchctl print gui/$(id -u)`, 'launchctl list', `lsof -p ${pid}`, 'pgrep -f server.js', 'osascript -e \'tell application "Finder" to get name of home\'', 'security list-keychains', 'ls /opt/homebrew/var'] : [`cat /proc/${pid}/environ`])];
  const r = await ask('Ann', l); out.close(); l.forEach((c, i) => { assert.doesNotMatch(r[i].out, /MARK/, c); if (/^(launchctl|lsof|pgrep|security|ls|osascript)/.test(c)) assert.ok(r[i].code !== 0 && !/server\.js|KEELFLEET/.test(r[i].out), `${c}: ${r[i].out.slice(0, 200)}`); });
});
test('S03: your own settings folders and proxy aren\'t named to an agent in the sandbox', { skip }, async () => {
  const [r] = await ask('Ann', ['env']); assert.doesNotMatch(r.out, /^(CODEX_HOME|CLAUDE_CONFIG_DIR|ALL_PROXY|XDG_\w+|SSH_AUTH_SOCK)=/m); assert.match(r.out, /^HTTPS_PROXY=http:\/\/127/m); assert.match(r.out, /^KEELFLEET_AGENT_TOKEN=/m);
});
test('S03: links an agent leaves in its private home lead Keelfleet nowhere', { skip }, async () => {
  const cla = await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Lin', roleKey: 'fullstack', level: 'member', engine: 'claude', mode: 'chat', isolate: true })); await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { envAllow: 'CLAUDE_CODE_OAUTH_TOKEN' } }));
  const at = path.join(repo, '.keelfleet', 'tmp', cla.slug); const h = path.join(at, 'home'); const yours = path.join(home, 'yours'); const start = async () => { const was = (await K.agent('Lin')).lastStartedAt || 0; await K.api('POST', `/api/agents/${cla.id}/start`, {}); return until(async () => { const a = await K.agent('Lin'); return a.status === 'error' || (a.status === 'running' && a.lastStartedAt > was) ? a : null; }, 40000, 'Lin'); };
  const stop = async () => { await ok(K.api('POST', `/api/agents/${cla.id}/stop`, {})); await until(async () => !(await K.agent('Lin')).live, 10000, 'stopped'); };
  const same = () => assert.deepEqual(['settings.json', 'zshrc'].map((f) => fs.readFileSync(path.join(yours, f), 'utf8')), ['MARK-settings', 'MARK-zshrc']); put(path.join(yours, 'settings.json'), 'MARK-settings'); put(path.join(yours, 'zshrc'), 'MARK-zshrc');
  for (const plant of [
    () => { fs.mkdirSync(h, { recursive: true }); fs.symlinkSync(path.join(yours, 'zshrc'), path.join(h, '.claude.json')); fs.symlinkSync(yours, path.join(h, '.claude')); },
    () => { fs.rmSync(path.join(h, '.claude'), { recursive: true }); fs.mkdirSync(path.join(h, '.claude')); fs.symlinkSync(path.join(yours, 'settings.json'), path.join(h, '.claude', 'settings.json')); },
    () => { fs.rmSync(h, { recursive: true }); fs.symlinkSync(yours, h); },
  ]) { plant(); const a = await start(); same(); assert.equal(a.status, 'running', a.lastError); assert.ok(fs.lstatSync(h).isDirectory()); assert.equal(fs.readFileSync(path.join(h, '.claude', 'settings.json'), 'utf8'), '{}\n'); await stop(); }
  fs.rmSync(at, { recursive: true }); fs.symlinkSync(yours, at); const a = await start(); assert.equal(a.status, 'error'); assert.match(a.lastError, /is a link/); same(); assert.deepEqual(fs.readdirSync(yours).sort(), ['settings.json', 'zshrc']); fs.rmSync(at);
});
test('S03: a demo runs in a sandbox of its own, without an AI tool\'s sign-in, and its page still opens', { skip }, async () => {
  await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { envAllow: 'CLAUDE_CODE_OAUTH_TOKEN' } }));
  await ok(K.api('POST', `/api/projects/${PID}/demo`, { command: `node demo.js demo.js ${home}/notes.txt ${K.DATA}/token ${(await K.agent('Ben')).cwd}/secret.txt` }));
  let d = null; await until(async () => { d = (await K.state()).projects[0].demo; if (d && d.status === 'approval') { await ok(K.api('POST', `/api/projects/${PID}/demo/approve`, {})); return null; } return d && ['running', 'failed'].includes(d.status); }, 40000, 'the demo'); assert.equal(d.status, 'running', `${d.error} ${d.output}`);
  const page = await (await fetch(`http://127.0.0.1:${d.port}/`)).text(); assert.ok(page.startsWith('const fs')); assert.ok(page.endsWith('|refused|refused|refused|'), page.slice(-200)); await ok(K.api('POST', `/api/projects/${PID}/demo/stop`, {}));
});
test('S03: Claude in chat mode starts in the sandbox with a sign-in you let through, and says what to do without one', { skip }, async () => {
  await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { envAllow: '' } })); // first: adding an agent starts it
  const cla = await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Cla', roleKey: 'fullstack', level: 'member', engine: 'claude', mode: 'chat', isolate: true })); const start = () => K.api('POST', `/api/agents/${cla.id}/start`, {}); const is = (s) => until(async () => { const a = await K.agent('Cla'); return a.status === s ? a : null; }, 30000, s);
  await start(); assert.match((await is('error')).lastError, /can't sign in inside the sandbox.*claude setup-token/);
  await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { envAllow: 'CLAUDE_CODE_OAUTH_TOKEN' } })); await start(); await is('running'); const pid = (await K.agent('Cla')).id; await ok(K.api('POST', `/api/agents/${pid}/stop`, {}));
});
test('S03: a sandbox that doesn\'t hold starts nothing: the test before each start finds it', { skip }, async () => {
  const at = real(makeRepo('kf-sbx-')); put(path.join(at, 'probe.js'), PROBE); git(at, 'add', '.'); git(at, 'commit', '-qm', 'probe'); const hole = path.join(at, '.keelfleet', 'tmp', '.sandbox-check'); fs.mkdirSync(hole, { recursive: true });
  for (const [open, says] of [[hole, /didn't pass its test: it can read/], [home, /home folder is in it/]]) {
    const k = await startServer({ env: { HOME: home, KEELFLEET_SANDBOX_READ: open }, engines: { probe: { label: 'Probe', bin: 'node', start: 'node probe.js', resume: 'node probe.js', flags: '' } } });
    try {
      const pid = (await ok(k.api('POST', '/api/projects', { path: at }))).id; await ok(k.api('PATCH', `/api/projects/${pid}`, { policy: { sandbox: true } })); const a = await ok(k.api('POST', '/api/agents', { projectId: pid, name: 'Eve', roleKey: 'fullstack', level: 'member', engine: 'probe', isolate: true })); await k.api('POST', `/api/agents/${a.id}/start`, {});
      assert.match((await until(async () => { const x = await k.agent('Eve'); return x.status === 'error' ? x : null; }, 30000, 'the refusal')).lastError, says); assert.doesNotMatch(k.log(a.id), /probe here/);
    } finally { await k.stop(); }
  }
});
test('packages that are a link to a folder of yours never open that folder to a sandboxed demo, nor does a protected place in KEELFLEET_SANDBOX_READ', { skip }, async () => {
  const at = real(makeRepo('kf-sbx-')); const far = path.join(home, 'packages'); put(path.join(far, 'marker.js'), 'MARK-packages'); put(path.join(at, 'demo.js'), DEMO); fs.symlinkSync(far, path.join(at, 'node_modules')); git(at, 'add', '.'); git(at, 'commit', '-qm', 'demo');
  for (const [read, says] of [['', /node_modules in .* is a link to/], [path.join(home, '.ssh'), /\.ssh/]]) {
    if (read) { git(at, 'rm', '-q', 'node_modules'); git(at, 'commit', '-qm', 'no link'); }
    const k = await startServer({ env: { HOME: home, KEELFLEET_SANDBOX_READ: read } }); try {
      const p = (await ok(k.api('POST', '/api/projects', { path: at }))).id; await ok(k.api('PATCH', `/api/projects/${p}`, { policy: { sandbox: true } })); await ok(k.api('POST', `/api/projects/${p}/demo`, { command: `node demo.js ${far}/marker.js node_modules/marker.js ${home}/.ssh/id_marker` }));
      let d = null; await until(async () => { d = (await k.state()).projects[0].demo; if (d && d.status === 'approval') { await ok(k.api('POST', `/api/projects/${p}/demo/approve`, {})); return null; } return d && ['running', 'failed'].includes(d.status); }, 40000, 'the demo');
      if (d.status === 'running') assert.fail(`it runs, and shows ${(await (await fetch(`http://127.0.0.1:${d.port}/`)).text()).slice(0, 200)}`); assert.match(d.error, says);
    } finally { await k.stop(); }
  }
});
test('S03: each sandbox is closed with what ran in it, also when it was stopped while it was tried, and after a crash', { skip }, async () => {
  const boxes = (pid) => fs.readdirSync('/tmp').filter((n) => n.startsWith(`kf-${pid}-`)); const at = real(makeRepo('kf-sbx-')); put(path.join(at, 'probe.js'), PROBE); git(at, 'add', '.'); git(at, 'commit', '-qm', 'probe');
  const opts = { env: { HOME: home }, engines: { probe: { label: 'Probe', bin: 'node', start: 'node probe.js', resume: 'node probe.js', flags: '' } } }; let k = await startServer(opts); const pid = k.proc.pid;
  try {
    const p = (await ok(k.api('POST', '/api/projects', { path: at }))).id; await ok(k.api('PATCH', `/api/projects/${p}`, { policy: { sandbox: true } })); const a = await ok(k.api('POST', '/api/agents', { projectId: p, name: 'Eve', roleKey: 'fullstack', level: 'member', engine: 'probe', isolate: true })); const go = () => k.api('POST', `/api/agents/${a.id}/start`, {}); const running = () => until(async () => { const x = await k.agent('Eve'); if (x.status === 'error') throw new Error(x.lastError); return x.status === 'running'; }, 30000, 'running');
    await go(); await running(); assert.equal(boxes(pid).length, 1); await ok(k.api('POST', `/api/agents/${a.id}/stop`, {})); await until(() => !boxes(pid).length, 10000, 'closed with its agent');
    let early = false; for (let i = 0; i < 10 && !early; i++) { // stopped before it ran, also on a slow computer
      await go(); for (const end = Date.now() + 20000; !boxes(pid).length && Date.now() < end;) await new Promise((r) => setTimeout(r, 10)); await ok(k.api('POST', `/api/agents/${a.id}/stop`, {})); early = !/probe here[\s\S]*probe here/.test(k.log(a.id)); if (!early) await until(() => !boxes(pid).length, 10000, 'closed again');
    }
    assert.ok(early, 'it was stopped while it was tried'); await go(); await running(); await until(() => boxes(pid).length === 1, 10000, 'only the one in use');
    const gone = new Promise((r) => k.proc.once('exit', r)); k.proc.kill('SIGKILL'); await gone; assert.equal(boxes(pid).length, 1, 'a crash leaves it'); k = await startServer({ ...opts, data: k.DATA }); assert.deepEqual(boxes(pid), [], 'and the next start takes it away');
  } finally { const last = k.proc.pid; await k.stop(); assert.deepEqual(boxes(last), []); }
});
test('S03: a demo\'s sandbox is closed when it stops, and when Keelfleet does', { skip }, async () => {
  const at = real(makeRepo('kf-sbx-')); put(path.join(at, 'demo.js'), DEMO); git(at, 'add', '.'); git(at, 'commit', '-qm', 'demo'); const k = await startServer({ env: { HOME: home } }); const pid = k.proc.pid; const boxes = () => fs.readdirSync('/tmp').filter((n) => n.startsWith(`kf-${pid}-`));
  try {
    const p = (await ok(k.api('POST', '/api/projects', { path: at }))).id; await ok(k.api('PATCH', `/api/projects/${p}`, { policy: { sandbox: true } }));
    const run = async () => { await ok(k.api('POST', `/api/projects/${p}/demo`, { command: 'node demo.js' })); await until(async () => { const d = (await k.state()).projects[0].demo; if (d && d.status === 'approval') await ok(k.api('POST', `/api/projects/${p}/demo/approve`, {})); if (d && d.status === 'failed') throw new Error(d.error); return d && d.status === 'running'; }, 40000, 'the demo'); };
    await run(); assert.equal(boxes().length, 1); await ok(k.api('POST', `/api/projects/${p}/demo/stop`, {})); await until(() => !boxes().length, 10000, 'closed with the demo'); await run(); assert.equal(boxes().length, 1);
  } finally { await k.stop(); } assert.deepEqual(boxes(), []);
});
test('S03: without the sandbox\'s tool it can\'t be switched on', async () => {
  const hide = path.join(fs.mkdtempSync(path.join(TMP, 'kf-hide-')), 'hide.js'); put(hide, `const fs = require('fs'); const tool = (f) => /sandbox-exec$|bwrap$|podman$|docker$/.test(String(f)); const is = fs.existsSync; fs.existsSync = (f) => !tool(f) && is(f); const acc = fs.accessSync; fs.accessSync = (f, m) => { if (tool(f)) throw new Error('none'); return acc(f, m); };`);
  const k = await startServer({ env: { NODE_OPTIONS: `--require ${hide}` } }); try { const p = (await ok(k.api('POST', '/api/projects', { path: makeRepo('kf-sbx-') }))).id; const r = await k.api('PATCH', `/api/projects/${p}`, { policy: { sandbox: true } }); assert.equal(r.status, 409); assert.match(r.body.error, /Sandbox mode isn't available here/); assert.ok(!(await k.state()).projects[0].policy.sandbox); } finally { await k.stop(); }
});
test('S03: only you turn it on or off, and choose the hosts', { skip }, async () => {
  for (const policy of [{ sandbox: false }, { sandboxHosts: 'example.com' }]) assert.equal((await fetch(`${K.U}/api/projects/${PID}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': K.agentToken(T.Ann.id) }, body: JSON.stringify({ policy }) })).status, 401);
  assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { policy: { sandboxHosts: '127.0.0.1' } })).status, 400); assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { policy: { sandbox: 'yes' } })).status, 400); assert.equal((await K.state()).projects[0].policy.sandbox, true);
});
