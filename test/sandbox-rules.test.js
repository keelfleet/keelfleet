// S03: what an agent gets from your environment, and Claude's check when engines.json has its own command. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const ENV = require('../lib/agentenv'); const E = require('../lib/engines');
const { TMP } = require('./harness');
const ROOT = path.join(__dirname, '..');

test('S03: agents get only the variables on the list, never a socket or something that loads code, also when you let it through', () => {
  const gone = { SSH_AUTH_SOCK: '/s', SSH_AGENT_PID: '1', GPG_AGENT_INFO: 'x', DOCKER_HOST: 'unix:///x', MY_APP_SOCK: '/s', VSCODE_IPC_HOOK_CLI: '/s', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/x', XDG_RUNTIME_DIR: '/run', DISPLAY: ':0', TMUX: '/t',
    NODE_OPTIONS: '--require /x.js', NODE_PATH: '/x', LD_PRELOAD: '/x.so', LD_LIBRARY_PATH: '/x', DYLD_INSERT_LIBRARIES: '/x.dylib', BASH_ENV: '/x', ENV: '/x', PYTHONSTARTUP: '/x', PYTHONPATH: '/x', PERL5OPT: '-Mx', RUBYOPT: '-rx', JAVA_TOOL_OPTIONS: '-x', 'BASH_FUNC_git%%': '() { x; }',
    GIT_SSH_COMMAND: 'x', GIT_ASKPASS: 'x', GIT_CONFIG_COUNT: '1', GIT_EXTERNAL_DIFF: 'x', GIT_DIR: '/x', EDITOR: 'x', PAGER: 'x', PROMPT_COMMAND: 'x', SOMETHING_ELSE: '1' };
  const stays = { PATH: '/bin', HOME: '/h', LANG: 'C', LC_ALL: 'C', TERM: 'xterm', TMPDIR: '/t', HTTPS_PROXY: 'http://proxy:1', CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/c', NVM_DIR: '/n', GIT_AUTHOR_NAME: 'A' };
  assert.deepEqual(ENV.forAgent({ ...gone, ...stays }).env, stays);
  assert.ok(!('HTTPS_PROXY' in ENV.forAgent({ HTTPS_PROXY: ['http://me', 'pw@proxy:1'].join(':') }).env), 'an address with a password in it is a secret, also on the list');
  const never = ['NODE_PATH', 'PYTHONPATH', 'PERL5LIB', 'RUBYLIB', 'npm_config_node_options', 'VSCODE_IPC_HOOK_CLI', 'SSH_AUTH_SOCK', 'SSH_AGENT_PID', 'DOCKER_HOST', 'MY_APP_SOCK', 'XDG_RUNTIME_DIR', 'NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'BASH_ENV', 'ENV', 'GIT_SSH_COMMAND', 'GIT_CONFIG_COUNT', 'PERL5OPT', 'PYTHONSTARTUP'];
  for (const n of never) { assert.match(ENV.parseAllow(n).error, /can't be passed on/, n); assert.deepEqual(ENV.forAgent({ [n]: gone[n] }, [n]).env, {}, `${n}, saved before this rule`); }
  assert.deepEqual(ENV.forAgent({ SOMETHING_ELSE: '1', KEELFLEET_TOKEN: 'x' }, ['SOMETHING_ELSE', 'KEELFLEET_TOKEN']).env, { SOMETHING_ELSE: '1' });
});
test('S03: what a login shell sets again is cleared, too', () => {
  const cmd = ENV.wrap('env', { node: process.execPath, script: path.join(ROOT, 'bin/clean-env'), allow: [], shell: '/bin/sh' });
  const out = spawnSync('/bin/sh', ['-c', `export SSH_AUTH_SOCK=/s PYTHONSTARTUP=/x OTHER=1 NVM_DIR=/n; ${cmd}`], { encoding: 'utf8', env: { PATH: process.env.PATH } }).stdout;
  assert.doesNotMatch(out, /^(SSH_AUTH_SOCK|PYTHONSTARTUP|OTHER)=/m); assert.match(out, /^NVM_DIR=\/n$/m);
});
test('S03: an engines.json with its own Claude command keeps Keelfleet\'s check, or Claude doesn\'t start', () => {
  const ctx = { keelfleetDir: '/k', dataDir: '/d', settings: '{"hooks":{"PreToolUse":[]}}', guarded: true };
  const load = (o) => { const d = fs.mkdtempSync(path.join(TMP, 'keelfleet-eng-')); fs.writeFileSync(path.join(d, 'engines.json'), JSON.stringify(o)); return E.loadEngines(d); };
  for (const [name, o] of [['flags', { claude: { flags: '--verbose' } }], ['start', { claude: { start: 'my-claude', resume: 'my-claude -c' } }], ['another name', { work: { bin: 'claude', start: 'claude --model x' } }], ['chat', { work: { chat: 'claude', chatStart: 'wrapped-claude -p' } }]]) {
    const e = load(o)[Object.keys(o)[0]]; assert.ok(E.isClaude(e), name); const cmd = E.commandFor(e, { ctx, mode: name === 'chat' ? 'chat' : 'terminal' }); assert.ok(cmd.includes(`--settings '${ctx.settings}'`), `${name}: ${cmd}`); assert.equal(cmd.split('--settings').length, 2, name);
  }
  for (const own of ['--settings /mine.json', '--settings=/mine.json']) assert.throws(() => E.commandFor(load({ claude: { flags: own } }).claude, { ctx }), /engines\.json gives it --settings/);
});

// ---------- sandbox mode, its parts ----------
const SB = require('../lib/sandbox'); const PROXY = require('../lib/sandboxproxy'); const net = require('net');
const PLAN = { places: [{ path: '/p/kf/tmp/me', may: 'write' }, { path: '/p/kf', may: 'read' }, { path: '/p/kf/tmp', may: 'none' }, { path: '/p/kf/trees/me', may: 'write' }, { path: '/p/kf/trees', may: 'none' }, { path: '/p/kf/trees/me/.git', may: 'read' }, { path: '/p/kf/tmp/me/home/.claude/settings.json', may: 'read' }], files: ['/p/.git/refs/heads/me'], ports: [4777, 5001], tmp: '/t', cwd: '/p/kf/trees/me' };
test('S03: a place inside another one counts more, whatever the order in the plan, on every platform', () => {
  const at = (text, p) => { const i = text.lastIndexOf(p); assert.ok(i >= 0, p); return i; }; const turned = { ...PLAN, places: [...PLAN.places].reverse() };
  for (const plan of [PLAN, turned]) {
    const mac = SB.macProfile(plan); assert.ok(at(mac, '(allow file-read* file-test-existence file-map-executable (subpath "/p/kf"))') < at(mac, '(deny file-read* file-write* file-write-create file-write-times file-test-existence file-map-executable file-ioctl (subpath "/p/kf/trees"))')); assert.ok(at(mac, '(deny file-read* file-write* file-write-create file-write-times file-test-existence file-map-executable file-ioctl (subpath "/p/kf/trees"))') < at(mac, '(allow file-read* file-write* file-write-create file-write-times file-test-existence file-map-executable file-ioctl (subpath "/p/kf/trees/me"))')); assert.ok(at(mac, 'subpath "/p/kf/trees/me"') < at(mac, '(deny file-write* file-write-create file-write-times (subpath "/p/kf/trees/me/.git"))'));
    for (const l of [SB.bwrapArgs(plan), SB.containerArgs(plan, { tool: 'podman', image: 'i', uid: 1, gid: 1 })].map((x) => x.join(' '))) { const i = [/ (--ro-bind|type=bind,source=)\S* ?\S*\/p\/kf(,readonly)? /, /--tmpfs \/p\/kf\/trees /, /\/p\/kf\/trees\/me(,| )/, /\/p\/kf\/trees\/me\/\.git/].map((re) => l.search(re)); assert.ok(i.every((n, j) => n >= 0 && (!j || n > i[j - 1])), `${i} ${l}`); }
  }
});
test('S03: a closed place can\'t be moved aside with the folder around it', () => {
  const mac = SB.macProfile(PLAN); for (const p of ['/p/kf/trees/me', '/p/kf/tmp/me/home/.claude', '/p/kf/tmp/me/home', '/p/kf/tmp/me']) assert.ok(mac.includes(`(deny file-write-unlink (literal "${p}"))`), p);
  const l = SB.bwrapArgs(PLAN).join(' '); for (const p of ['/p/kf/tmp/me/home/.claude', '/p/kf/tmp/me/home']) assert.ok(l.includes(`--bind ${p} ${p} `), p);
});
test('S03: everything starts closed, and a path can\'t smuggle in a rule', () => {
  const mac = SB.macProfile(PLAN); assert.match(mac, /^\(version 1\)\n\(deny default\)/); assert.deepEqual([...mac.matchAll(/network-outbound \(remote ip "localhost:([^"]+)"/g)].map((m) => m[1]), ['4777', '5001']); for (const x of ['SecurityServer', 'securityd', 'appleevent', 'coreservices', 'launchd', 'pasteboard']) assert.ok(!mac.includes(x), x);
  const b = SB.bwrapArgs(PLAN).join(' '); for (const x of ['--unshare-all', '--die-with-parent', '--cap-drop ALL']) assert.ok(b.includes(x)); assert.ok(!b.includes('--share-net')); const c = SB.containerArgs(PLAN, { tool: 'docker', image: 'i', uid: 5, gid: 6, names: ['A'] }).join(' '); for (const x of ['--network none', '--cap-drop ALL', 'no-new-privileges', '--user 5:6', '-e A ']) assert.ok(c.includes(x), x);
  for (const p of ['relative', '/a/../b', '/a\n(allow default)', '/a/', '/a\0']) assert.throws(() => SB.check({ ...PLAN, cwd: p }), /can't use this path/, p); assert.ok(SB.macProfile({ ...PLAN, places: [{ path: '/a"b', may: 'read' }] }).includes('(subpath "/a\\"b")'));
  assert.throws(() => SB.check({ ...PLAN, places: [{ path: '/', may: 'read' }] }), /Not a place/); assert.throws(() => SB.check({ ...PLAN, ports: ['1)'] }), /Not a port/); assert.throws(() => SB.containerArgs({ ...PLAN, cwd: '/a', places: [{ path: '/a,readonly=false', may: 'read' }] }, { tool: 'docker', image: 'i' }), /comma/);
});
test('S03: the hosts you may name', () => {
  assert.deepEqual(SB.parseHosts('Registry.npmjs.org, *.example.com api.x.io:8443 localhost:5432'), { list: ['registry.npmjs.org', '*.example.com', 'api.x.io:8443', 'localhost:5432'], hosts: ['registry.npmjs.org', '*.example.com', 'api.x.io:8443'], ports: [5432] }); assert.deepEqual(SB.parseHosts('localhost:*').ports, ['*']);
  for (const h of ['*', '*.', 'http://x.io', 'localhost', '127.0.0.1', '10.0.0.1:80', 'intranet', 'x.io/a', 'x.io:0', 'x.io:99999', 'x.io:*', '*.localhost:1', 'a..b']) assert.ok(SB.parseHosts(h).error, h);
  const l = ['a.io', '*.b.io', 'c.io:8443']; for (const [h, p, yes] of [['a.io', 443, true], ['a.io', 80, false], ['x.a.io', 443, false], ['a.io.evil.com', 443, false], ['x.b.io', 443, true], ['b.io', 443, false], ['evilb.io', 443, false], ['c.io', 8443, true], ['c.io', 443, false]]) assert.equal(SB.hostAllowed(l, h, p), yes, `${h}:${p}`);
});
test('S03: the proxy connects to the hosts on the list only, and never to this computer or its network', async () => {
  const far = net.createServer((s) => s.pipe(s)); await new Promise((r) => far.listen(0, '127.0.0.1', r)); const told = []; const dialled = [];
  const names = { 'good.io': '93.184.216.34', 'home.io': '127.0.0.1', 'lan.io': '192.168.1.5', 'six.io': '::1', 'mapped.io': '::ffff:10.0.0.1', 'meta.io': '169.254.169.254' };
  const x = await PROXY.openProxy({ hosts: Object.keys(names), refused: (h) => told.push(h), lookup: (h, o, cb) => cb(null, [{ address: names[h], family: net.isIP(names[h]) }]), connect: (port, ip, cb) => { dialled.push(`${ip}:${port}`); return net.connect(far.address().port, '127.0.0.1', cb); } });
  const say = (text, then = '') => new Promise((resolve) => { let got = ''; const s = net.connect(x.port, '127.0.0.1', () => s.write(text)); s.on('data', (d) => { got += d; if (/200 Conn/.test(got) && then && !got.includes(then)) s.write(then); else s.destroy(); }); s.on('close', () => resolve(got)); s.on('error', () => resolve(got)); });
  try {
    assert.match(await say('CONNECT good.io:443 HTTP/1.1\r\n\r\n', 'ping'), /^HTTP\/1\.1 200[\s\S]*ping$/); assert.deepEqual(dialled, ['93.184.216.34:443'], 'the address that was checked is the one it connects to');
    for (const t of ['evil.com:443', 'good.io:80', 'good.io:22', '127.0.0.1:443', '[::1]:443', 'localhost:443', 'good.io@evil.com:443', 'home.io:443', 'lan.io:443', 'six.io:443', 'mapped.io:443', 'meta.io:443']) assert.match(await say(`CONNECT ${t} HTTP/1.1\r\n\r\n`), /^HTTP\/1\.1 (403|400)|^$/, t);
    assert.match(await say('GET http://good.io/ HTTP/1.1\r\nhost: good.io\r\n\r\n'), /403/); assert.equal(dialled.length, 1); assert.ok(told.includes('evil.com:443'));
  } finally { x.close(); far.close(); }
});
test('S03: for one path the stricter rule counts, whatever the order', () => {
  for (const l of [['read', 'none', 'write'], ['write', 'read', 'none'], ['none', 'write', 'read']]) assert.deepEqual(SB.settle(l.map((may) => ({ path: '/a', may }))), [{ path: '/a', may: 'none' }]);
  assert.deepEqual(SB.settle([{ path: '/a', may: 'write' }, { path: '/a', may: 'read' }, { path: '/a/b', may: 'write' }]), [{ path: '/a', may: 'read' }, { path: '/a/b', may: 'write' }]);
  assert.ok(SB.containerArgs(PLAN, { tool: 'docker', image: 'i', uid: 5, gid: 6, tag: 'keelfleet-1-a' }).join(' ').includes('--name keelfleet-1-a '), 'it can be ended by name');
});
test('S03: Stop while a sandbox is still being tried starts nothing, and closes it', async () => {
  const DEMO = require('../lib/demo'); let closed = 0; const run = () => new Promise((r) => setTimeout(() => r({ file: '/bin/sh', args: ['-c', 'exit 0'], env: {}, box: { close() { closed++; } } }), 100));
  const one = DEMO.install('p', { run, dir: ROOT, onSpawn: () => assert.fail('it started') }); DEMO.stop('p'); assert.equal((await one).stopped, true); assert.equal(closed, 1);
  const two = DEMO.start('p', { run, dir: ROOT, onChange() {}, onSpawn: () => assert.fail('it started') }); DEMO.stop('p'); assert.equal(await two, null); assert.equal(closed, 2);
  assert.equal((await DEMO.install('p', { run, dir: ROOT })).ok, true); assert.equal(closed, 3, 'and after it ran');
});
test('S03: the macOS profile opens no service that starts programs, reads keys or looks at the screen, and nothing about other programs', () => {
  const p = SB.macProfile(PLAN); assert.doesNotMatch(p, /keychain|securityd|SecurityServer|appleevents|launchservices|windowserver|pasteboard|screencapture|sysmond|coreservices/i); for (const l of p.split('\n').filter((x) => x.includes('mach-lookup'))) assert.match(l, /^\(allow mach-lookup \(global-name "/, 'by name only');
  assert.deepEqual(p.match(/\(\w+ process-info[^\n]*?\)\)?/g).map((x) => x.trim()), ['(deny process-info*)', '(allow process-info* (target self))']); assert.match(p, /\(deny sysctl-read \(sysctl-name-prefix "kern\.proc"\)\)/); assert.match(p, /\(deny file-read\* [^\n]*\(subpath "\/opt\/homebrew\/var"\)\)/);
  assert.deepEqual([...new Set(p.match(/\(allow network-outbound [^\n]*/g))], PLAN.ports.map((n) => `(allow network-outbound (remote ip "localhost:${n}"))`));
});
test('S03: Codex asks before each command it doesn\'t know, also when the sandbox around it takes the place of its own', () => {
  const E = require('../lib/engines'); const was = process.env.SHELL; const sh = path.join(fs.mkdtempSync(path.join(TMP, 'kf-sh-')), 'sh'); fs.writeFileSync(sh, '#!/bin/sh\necho "--full-auto --sandbox --ask-for-approval --model"\n', { mode: 0o755 }); process.env.SHELL = sh; const en = E.loadEngines(fs.mkdtempSync(path.join(TMP, 'kf-noeng-'))); const f = (sandboxed) => en.codex.flags({ keelfleetDir: '/p/.keelfleet', cwd: '/p', sandboxed }, en.codex);
  assert.match(String(f(true)), /--sandbox danger-full-access.*--ask-for-approval untrusted/); assert.match(String(f(false)), /--full-auto/); if (was === undefined) delete process.env.SHELL; else process.env.SHELL = was;
});
test('S03: the test before each start notices each thing that must not work', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'kf-check-'))); const at = (n) => path.join(dir, n); for (const n of ['list', 'cwd', 'tmp']) fs.mkdirSync(at(n)); for (const n of ['secret', 'settings', 'list/other']) fs.writeFileSync(at(n), 'x');
  const open = net.createServer((s) => s.end()); await new Promise((r) => open.listen(0, '127.0.0.1', r)); open.unref(); const { port } = open.address(); const nobody = net.createServer(); await new Promise((r) => nobody.listen(0, '127.0.0.1', r)); const dead = nobody.address().port; await new Promise((r) => nobody.close(r));
  const run = (more) => new Promise((resolve) => { const c = require('child_process').execFile(process.execPath, [path.join(ROOT, 'bin', 'sandbox-run'), 'check', JSON.stringify({ unread: [], unlisted: [], known: [], unwritten: [], locked: [], closed: [], open: [], pid: 999999, ownPids: true, tmp: at('tmp'), cwd: at('cwd'), ...more })], { encoding: 'utf8', timeout: 30000 }, (e, out, err) => resolve(e ? [String(err)] : JSON.parse(out).bad)); void c; });
  const cases = [[{}, null], [{ unread: [at('secret')] }, /can read .*secret/], [{ unlisted: [at('list')] }, /can list/], [{ unlisted: [at('list')], known: [at('list/other')] }, null], [{ locked: [at('settings')] }, /can change .*settings/], [{ locked: [at('list')] }, /can change .*list/], [{ closed: [port] }, /can reach port/], [{ closed: [dead], open: [port] }, null], [{ open: [dead] }, /can't reach Keelfleet/], [{ tmp: at('none') }, /can't use its own/], [{ ownPids: false, pid: process.pid }, /can signal programs outside/], ...(process.platform === 'darwin' ? [[{ ownPids: false, pid: process.pid }, /look into programs outside/]] : [])];
  for (const [more, says] of cases) { const bad = await run(more); if (says) assert.match(bad.join('; '), says, JSON.stringify(more)); else assert.deepEqual(bad, [], JSON.stringify(more)); }
  await run({ unwritten: [at('made')] }); assert.ok(fs.existsSync(at('made')), 'it tries to write; the server looks whether that worked'); open.close();
});
test('S03: without the sandbox\'s tool nothing starts: no agent, no demo', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'kf-notool-'))); fs.mkdirSync(path.join(dir, 'p', '.keelfleet'), { recursive: true }); fs.mkdirSync(path.join(dir, 'data')); // in a process of its own, with folders of its own
  const code = `const fs = require('fs'); const is = fs.existsSync; fs.existsSync = (f) => !/sandbox-exec$|bwrap$|podman$|docker$/.test(String(f)) && is(f); const acc = fs.accessSync; fs.accessSync = (f, m) => { if (/bwrap$|podman$|docker$/.test(String(f))) throw new Error('none'); return acc(f, m); };
    const L = require(${JSON.stringify(path.join(ROOT, 'lib', 'server-launch.js'))}); const p = { id: 'p', path: ${JSON.stringify(path.join(dir, 'p'))}, git: false, policy: { sandbox: true, envAllow: ['ANTHROPIC_API_KEY'] } };
    const a = { id: 'a', name: 'Ann', slug: 'ann', engine: 'claude', projectId: 'p' }; (async () => { const out = []; for (const f of [() => L.prepareAgent(a, p, p.path), () => L.prepareDemo(p, p.path)]) out.push(await f().then(() => 'started', (e) => e.message)); console.log('OUT' + JSON.stringify(out)); process.exit(0); })();`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, HOME: path.join(dir, 'data'), KEELFLEET_DATA: path.join(dir, 'data'), ANTHROPIC_API_KEY: 'made-up', SHELL: '/bin/sh' } });
  const out = JSON.parse((/^OUT(.*)$/m.exec(r.stdout) || [0, 'null'])[1]); assert.ok(out, r.stderr.slice(-600)); for (const [i, who] of ['Ann', 'the demo'].entries()) assert.match(out[i], new RegExp(`^Sandbox mode is on for this project, but .+\\. ${who} doesn't start without it\\.$`));
});
