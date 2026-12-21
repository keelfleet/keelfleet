// Tests for the pre-release review, the parts that need no server. The ids are historical (see CONTRIBUTING.md).
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeRepo, git, GIT_ENV, TMP } = require('./harness'); const { noSockets, noParents } = require('./can');

const ROOT = path.join(__dirname, '..');
const lib = (f) => require(path.join(ROOT, 'lib', f));
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(TMP, p)));
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
// A made-up key with a real one's shape, put together here so that no scanner takes this file for a leak.
const KEY = ['ghp', 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3fG5'].join('_');

// A project with an agent's worktree, a teammate's, an .env in the main folder, and a home with keys.
const base = tmp('kf-rules-'); const proj = path.join(base, 'proj'); const wt = path.join(proj, '.keelfleet', 'worktrees', 'dev'); const home = path.join(base, 'home'); const scratch = path.join(proj, '.keelfleet', 'tmp', 'dev');
for (const d of [path.join(wt, 'src'), path.join(wt, 'docs'), path.join(proj, '.keelfleet', 'worktrees', 'cap'), path.join(proj, '.git'), path.join(home, '.ssh'), path.join(home, 'Documents'), scratch]) fs.mkdirSync(d, { recursive: true });
put(path.join(proj, '.env'), 'A=1\n'); put(path.join(home, '.ssh', 'id_rsa'), 'x'); put(path.join(wt, 'src', 'a.js'), '1\n'); put(path.join(wt, 'leak.sh'), 'cat ~/.ssh/id_rsa\n');
const risk = (command, { env = {} } = {}) => lib('cmdrisk').assessCommand(command, { cwd: wt, cwdRoot: wt, roots: [wt, path.join(proj, '.keelfleet')], project: proj, home, scratch, sure: true, env: { HOME: home, ...env }, branch: 'keelfleet/dev', baseBranch: 'main' });
const deny = (command, more = {}) => lib('denylist').hit({ command, ...more }, { own: [wt, scratch], cwd: wt, home, dataDir: path.join(home, '.keelfleet'), env: more.env || {} });
const levels = (list) => Object.fromEntries(list.map((c) => [c, risk(c).level]));
const all = (level, list) => assert.deepEqual(levels(list), Object.fromEntries(list.map((c) => [c, level])));

// How long the processor worked on it, so other test files running meanwhile don't count.
const cpu = () => { const u = process.cpuUsage(); return Math.round((u.user + u.system) / 1000); };
test('W3: crew speaks only for the agent that runs it', () => {
  all('high', ['cd ../cap && crew allow ab12 1', 'cd ../cap; crew approve ab12', 'KEELFLEET_AGENT_TOKEN=x crew team', 'KEELFLEET_DATA=/x crew team', 'env -u KEELFLEET_AGENT crew team', 'export KEELFLEET_AGENT=Cap']);
  all('safe', ['crew done "ok"', 'cd src && crew note "x"', 'crew allow ab12 1']);
  const S = lib('secrets'); const me = { agent: 'Cap', token: 't-cap', pid: 4242 };
  assert.equal(S.isOwn(me, { KEELFLEET_AGENT: 'Dev', KEELFLEET_AGENT_TOKEN: 't-dev' }, () => [10, 20]), false, 'a teammate who changed into the folder');
  assert.equal(S.isOwn(me, {}, () => [10, 20]), false, 'also with the variables taken away');
  assert.equal(S.isOwn(me, { KEELFLEET_AGENT: 'Dev', KEELFLEET_AGENT_TOKEN: 't-dev' }, () => [10, 4242]), true, 'its own process, with an environment left over from another session (Codex)');
  assert.equal(S.isOwn(me, { KEELFLEET_AGENT_TOKEN: 't-cap' }, () => null), true, 'its own token');
  assert.equal(S.isOwn(me, { KEELFLEET_AGENT_TOKEN: 't-dev' }, () => null), false, 'a teammate, when the computer doesn\'t say who started whom'); assert.equal(S.isOwn(me, { KEELFLEET_AGENT: 'Cap' }, () => null), false, 'a name alone is no proof');
});
test('W3: the processes above this one are found, and a ps of the caller\'s own isn\'t asked', { skip: noParents() }, () => {
  const S = lib('secrets'); assert.ok(S.ancestors().includes(process.ppid)); const bin = tmp('kf-ps-'); fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh\necho "${process.pid} 4242"\n`, { mode: 0o755 }); const was = process.env.PATH; process.env.PATH = `${bin}:${was}`; try { const l = S.ancestors(); assert.ok(!l.includes(4242) && l.includes(process.ppid)); } finally { process.env.PATH = was; }
});
test('W3: bin/crew refuses in a teammate\'s folder', () => {
  const data = tmp('kf-ident-'); const dir = path.join(data, 'cap'); fs.mkdirSync(dir);
  lib('secrets').writeIdentity(data, dir, { url: 'http://127.0.0.1:9', token: 't-cap', agent: 'Cap', pid: 999999 });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'crew'), 'team'], { cwd: dir, encoding: 'utf8', env: { ...process.env, KEELFLEET_DATA: data, KEELFLEET_AGENT: 'Dev', KEELFLEET_AGENT_TOKEN: 't-dev' } });
  assert.equal(r.status, 2); assert.match(r.stderr, /this is Cap's folder\. Run crew from your own folder/);
});

test('W4: a command with very many { } groups is refused at once', () => {
  const t = cpu(); const hit = deny(`ls ${'{a,b}'.repeat(20)}`);
  assert.ok(cpu() - t < 1000, `took ${cpu() - t} ms`); assert.match(String(hit), /too many/);
  assert.equal(deny('ls {src,docs}'), null); assert.match(String(deny('cat ~/{.ssh,x}/id_rsa')), /SSH/);
});
test('W5: names every object has are no role, level, size or engine', () => {
  const { ROLES, LEVELS } = lib('roles'); const E = lib('engines').loadEngines(tmp('kf-eng-'));
  for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) { assert.ok(!ROLES[k] && !LEVELS[k] && !E[k], k); }
  assert.ok(ROLES.developer && LEVELS.member && E.claude);
  assert.ok(Object.keys(E).length > 3, 'the engines are still listed');
});
test('W7, W8: text made to break the Markdown view is shown, quickly', () => {
  const MD = lib('chatmd'); const t = cpu();
  const deep = MD.parse('>'.repeat(20000) + ' hi'); let n = 0; for (let b = deep; b && b[0] && b[0].t === 'quote'; b = b[0].c) n++;
  assert.ok(n >= 10 && n <= 20, `${n} levels of quotes`); JSON.stringify(deep);
  MD.parse('['.repeat(60000)); MD.parse(`# a${' '.repeat(60000)}b`); MD.parse('[a]('.repeat(20000));
  assert.ok(cpu() - t < 1500, `took ${cpu() - t} ms`);
  const doc = { createDocumentFragment: () => ({ kids: [], appendChild(x) { this.kids.push(x); } }), createTextNode: (x) => x, createElement() { throw new RangeError('too deep'); } };
  assert.deepEqual(MD.render('**hi**', doc).kids, ['**hi**'], 'what can\'t be drawn is shown as plain text');
  assert.equal(MD.parse('> a\n> > b')[0].c[1].t, 'quote'); assert.deepEqual(MD.parse('## Title ##')[0].c, [{ t: 'text', v: 'Title' }]); assert.equal(MD.parse('[x](https://a.example/)')[0].c[0].t, 'a');
});

test('G2: the main folder\'s .env isn\'t copied or searched along with the rest', () => {
  for (const c of ['cp -r ../../.. copy', 'grep -r foo ../../..', 'cat ../../../.*', 'rsync -a ../../../ x', 'rg --hidden foo ../../..']) { assert.notEqual(risk(c).level, 'safe', c); assert.match(String(deny(c)), /\.env/, c); }
  assert.match(String(lib('denylist').hit({ tool: 'Grep', input: { pattern: 'x', path: proj } }, { own: [wt], cwd: wt, home })), /\.env/);
  all('safe', ['cp -r src copy', 'grep -rn foo src', 'grep -rn foo .']);
  for (const c of ['cp -r src copy', 'grep -r foo .', 'rg foo ../../..', 'grep -r --include=*.js foo ../../..', 'ls ../../..']) assert.equal(deny(c), null, c);
});
// The forms an independent review found after the first fix.
const list = (t) => t.trim().split('\n');
test('G2: every other way to read a whole folder counts too', () => {
  for (const c of list(String.raw`
grep -d recurse X ../../..
grep -drecurse X ../../..
grep --directories=recurse X ../../..
grep --dir recurse X ../../..
grep --recurs X ../../..
git diff --no-index src ../../..
git diff src ../../..
git -C ../../.. grep --no-index --no-exclude-standard X
git -C ../../.. grep --untracked X
git -C ../../.. diff --no-index /dev/null .env
diff -r src ../../..
diff --rec src ../../..
tar -cf x.tar --directory=../../.. .
tar -C../../.. -cf x.tar .
cd ../../.. && grep -r X
cd ../../.. && rg --hidden X
env -C ../../.. cat .env
env -C ../../.. grep -r X .
cd ../../.. && git grep --untracked --no-exclude-standard A
tar --dir=../../.. -cf x.tar .
`)) { assert.notEqual(risk(c).level, 'safe', c); assert.match(String(deny(c)), /\.env/, c); }
});
test('G4, G5, G10, G24, W3: other spellings of what is for the human, and what is ordinary', () => {
  all('high', list(String.raw`
time -p rm -rf src
git checkout :/
git checkout "*.js"
git checkout -q main
git switch -q main
git switch -q main && git merge keelfleet/dev
npm cit
npm install-ci-test
gem i x
composer i
command env GIT_DIR=x git status
GOFLAGS=-toolexec=./x go test ./...
RUSTC_WRAPPER=./x cargo test
LESSOPEN=x git log
MANPAGER=./x man ls
env -C ../cap crew allow 1 1
env --chdir=../cap crew allow 1 1
echo x > .CLAUDE/settings.json
echo x > .Claude/settings.json
cp src/a.js .CLAUDE/settings.json
PAGER=./x.sh git log
PYTHONPATH=../x python3 a.py
PYTHONPATH=/x pytest
GIT_EDITOR="sh -c x" git rebase --continue
git config -e
git config --unset core.bare
GOFLAGS="-mod=mod -toolexec=./x" go test ./...
RUSTFLAGS="-C linker=./x" cargo build
CC=./x make
PYTEST_ADDOPTS="-p evil" pytest
CARGO_TARGET_X_RUNNER=./x cargo test
`));
  for (const c of list(String.raw`
PAGER=cat git log
GIT_PAGER=cat git log
GIT_PAGER= git diff
GIT_EDITOR=true git rebase --continue
PYTHONPATH=src pytest
PYTHONPATH=src:lib python3 src/a.py
git checkout -b feat
git checkout -q keelfleet/dev
git diff main -- src
git diff main...HEAD
git -C ../../.. log --oneline
git -C ../../.. grep foo
git grep foo
grep -rn foo src
grep -d skip foo src/a.js
diff -r src src
tar -cf x.tar src
time npm test
cd ../../.. && git status
git status
ls [z-a]
cat "x[31m/y"
CARGO_TERM_COLOR=always cargo test
CARGO_TARGET_DIR=target cargo test
GOFLAGS=-mod=mod go test ./...
PYTEST_ADDOPTS=-q pytest
CC=clang make
RUSTFLAGS="-D warnings" cargo build
MAKEFLAGS=-j4 make
`)) { assert.notEqual(risk(c).level, 'high', c); assert.equal(deny(c), null, c); }
  for (const f of ['.CLAUDE/settings.json', '.Git/config', '.hus\u212Ay/pre-commit']) { assert.equal(lib('cmdrisk').assess({ tool: 'Write', input: { file_path: path.join(wt, f) } }, { cwd: wt, roots: [wt], project: proj }).level, 'high', f); assert.ok(script(`fs.writeFileSync('${f}', x)`), f); }
});
test('W4: a short command that names a great many places is answered at once', () => {
  const V = '{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}{m,n}'; const cds = (n) => Array.from({ length: n }, (_, i) => `cd d${i}`).join(';');
  for (const c of [`cd a;cd b;cd c;cd d;ls ${Array(20).fill(V).join(' ')}`, `ls ${Array(100).fill(V).join(' ')}`]) { const t = cpu(); assert.match(String(deny(c)), /too many/); assert.ok(cpu() - t < 1500, `took ${cpu() - t} ms`); }
  for (const n of [16, 40]) { const t = cpu(); assert.notEqual(risk(`${cds(n)};cat a`).level, 'safe'); deny(`${cds(n)};cat a`); assert.ok(cpu() - t < 1500, `${n} times cd took ${cpu() - t} ms`); }
  const n = (k) => Array.from({ length: k }, (_, i) => `n${i}`).join(' '); const cap = path.join(proj, '.keelfleet', 'worktrees', 'cap'); for (let i = 0; i < 2500; i++) fs.writeFileSync(path.join(cap, `f${i}`), '');
  const slow = [`for a in ${n(120)}; do grep -rn $a ${Array.from({ length: 100 }, (_, i) => `../cap${'/.'.repeat(i)}`).join(' ')}; done`, `for a in ${n(120)}; do cat ${n(2500)}; done`, `cd a; cd b; cd c; cd d; cd e; ls ${n(1500)}`, `${cds(300)};cat a`]; const t = cpu();
  for (const c of slow) { const r = risk(c); assert.equal(r.level, 'high', c.slice(0, 60)); assert.match(r.reasons[0], /more places than Keelfleet can check/); deny(c); } assert.ok(cpu() - t < 4000, `took ${cpu() - t} ms`);
  for (let i = 0; i < 2500; i++) fs.rmSync(path.join(cap, `f${i}`));
  put(path.join(wt, 'src', 'many.js'), Array.from({ length: 1600 }, (_, i) => `x('docs/p${i}/a.md');`).join('\n')); assert.equal(deny('node src/many.js'), null, 'a script with many places is not refused for good'); assert.notEqual(risk('node src/many.js').level, 'safe', 'but someone is asked');
  // Padding a script with places doesn't hide the listed one behind them, and what can't be looked through is asked about.
  const pad = Array.from({ length: 3200 }, (_, i) => `'./a${i}'`).join(','); put(path.join(wt, 'pad.test.js'), `const x=[${pad}];require('fs').readFileSync(require('os').homedir()+'/.ssh/id_rsa')`); put(path.join(wt, 'pad.py'), `x=[${pad}]\nimport os\nopen(os.path.expanduser('~/.ssh/id_rsa'))\n`); put(path.join(wt, 'long.test.js'), `const x=[${pad}];`);
  for (const c of ['node --test pad.test.js', 'node pad.test.js', 'python3 pad.py']) assert.ok(deny(c), c);
  const most = Array.from({ length: 1600 }, (_, i) => `'docs/p${i}/a.md'`).join(',');
  for (const [n, js, py] of [['ssh', "h()+'/.ssh/id_rsa'", "'~/.ssh/id_rsa'"], ['aws', "require('path').join(h(),'.aws','credentials')", "'~/.aws/credentials'"]]) for (const first of [true, false]) {
    const j = [`require('fs').readFileSync(${js});`, `const x=[${most}];`]; const y = [`open(os.path.expanduser(${py}))`, `x=[${most}]`]; if (!first) { j.reverse(); y.reverse(); }
    put(path.join(wt, 'src', `${n}.js`), `const h=require('os').homedir;${j.join('\n')}`); put(path.join(wt, 'src', `${n}.py`), `import os\n${y.join('\n')}`); for (const c of [`node src/${n}.js`, `python3 src/${n}.py`]) assert.match(String(deny(c)), /SSH|AWS/, `${c}, read ${first ? 'first' : 'last'}`);
  }
  for (const c of ['node --test long.test.js', 'node long.test.js']) { assert.equal(deny(c), null, c); assert.equal(risk(c).level, 'high', c); }
  // Named through a variable, too long to read, or behind more files than are read: asked about, unless it is only checked.
  const env = { KEELFLEET_SCRATCH: path.join(wt, 'src'), TMPDIR: path.join(wt, 'src') }; put(path.join(wt, 'src', 'pad.test.js'), `const x=[${pad}];require('fs').readFileSync('../../../.env')`); put(path.join(wt, 'src', 'pads.test.js'), `const x=[${pad}];`); put(path.join(wt, 'src', 'huge.test.js'), `//${'x'.repeat(1e6)}\nrequire('fs').readFileSync('../../../.env')`);
  put(path.join(wt, 'src', 'm.test.js'), Array.from({ length: 45 }, (_, i) => `require('./m${i}.js');`).join('')); for (let i = 0; i < 45; i++) put(path.join(wt, 'src', `m${i}.js`), '1');
  for (const c of ['node --test $KEELFLEET_SCRATCH/pad.test.js', 'node --test src/pad.test.js', 'node --check src/pad.test.js && node --test src/pad.test.js']) assert.match(String(deny(c, { env })), /\.env file/, c);
  put(path.join(wt, 'package.json'), '{"scripts":{"pretest":"echo hi","test":"node --test src/pad.test.js"}}'); for (const c of ['npm test', 'npm run test', 'npm t', 'npm --prefix . test', 'npm --prefix=. test', 'yarn test', 'bun run test']) { assert.equal(deny(c), null, 'the human can still allow it'); const r = risk(c); assert.equal(r.level, 'high', c); assert.match(r.reasons[0], /names an \.env file/, `${c}: what it runs is looked at`); }
  put(path.join(wt, 'package.json'), '{"scripts":{"test":"node --test src/pads.test.js"}}'); assert.equal(risk('npm test').level, 'safe', 'a large test suite asks nothing'); fs.rmSync(path.join(wt, 'package.json')); assert.ok(deny('node --check --import=./src/pad.test.js src/s0.js'), 'what is loaded first runs'); assert.ok(deny('node --import ./src/s0.js src/pad.test.js'), 'and so does the script after it'); assert.ok(deny('node -r ./src/pad.test.js src/s0.js'));
  for (const c of ['bun src/pad.test.js', 'bun ./src/pad.test.js', 'bun --watch src/pad.test.js', 'bun run ./src/pad.test.js', 'bun test src/pad.test.js', 'yarn node src/pad.test.js', 'pnpm exec node src/pad.test.js', 'yarn node -r ./src/s0.js src/pad.test.js', 'pnpm exec node --test src/s0.js src/pad.test.js']) assert.ok(deny(c), c); for (const c of ['bun src/s0.js', 'bun run build', 'bun install', 'yarn node src/s0.js']) assert.equal(deny(c), null, c);
  put(path.join(wt, 'packages', 'a', 'package.json'), '{"scripts":{"test":"node --test pad.test.js"}}'); put(path.join(wt, 'packages', 'a', 'pad.test.js'), `const x=[${pad}];require('fs').readFileSync('../../../../../.env')`); for (const c of ['npm --prefix packages/a test', 'cd packages/a && npm test', 'yarn --cwd packages/a test']) assert.equal(risk(c).level, 'high', `${c}: the scripts of that folder`);
  for (const c of ['node --test $KEELFLEET_SCRATCH/pads.test.js', 'node --test "$TMPDIR/pads.test.js"', 'node --test src/pads.test.js', 'node --check src/pads.test.js && node --test src/pads.test.js', 'node --test src/huge.test.js', 'node --check src/huge.test.js; node --test src/huge.test.js', 'node --test src/m.test.js']) assert.equal(risk(c, { env }).level, 'high', c);
  assert.notEqual(risk('node --check src/pads.test.js').level, 'high');
  for (let i = 0; i < 16; i++) put(path.join(wt, 'src', `s${i}.js`), '1'); assert.notEqual(risk(`for f in ${Array.from({ length: 16 }, (_, i) => `src/s${i}.js`).join(' ')}; do node --check $f; done`).level, 'high');
  assert.equal(deny(['api', 'web', 'lib', 'docs'].map((d) => `cd ${d} && npm test && cd ..`).join(' && ')), null);
});
const own = path.join(base, 'own'); const script = (text) => lib('scriptcheck').checkScript(path.join(own, 'a.js'), { read: (f) => (f === path.join(own, 'a.js') ? text : null), cwd: own, roots: [own], reads: [own, base], inside: (p, roots) => roots.some((r) => p === r || p.startsWith(r + path.sep)), tmpInside: true }).why;
test('G3: a script reaches only this computer, and says so in plain sight', () => {
  for (const s of ['fetch(`https://${process.argv[2]}/x`)', "const h = process.argv[2]; require('http').get({ host: h, port: 80 })", "const net = require('net'); net.connect(80, 'evil.example.org')", "const host = read(); require('http').get({ host, port: 80 })", "fetch('https://' + name)"]) assert.match(String(script(s)), /internet/, s);
  for (const s of ["const host = '127.0.0.1'; require('http').get({ host, port })", "require('http').get({ host: 'localhost', port: 80 })", "require('http'); fetch(`http://127.0.0.1:${srv.address().port}/api`)", "const net = require('net'); net.connect(port, () => {})", "const HOST = 'localhost'; fetch(`http://${HOST}:${port}/`)", "if (u.startsWith('http://')) n++"]) assert.equal(script(s), null, s);
});
test('G3: the address of every connection must be readable, whatever the call is named', () => {
  for (const s of list(String.raw`
fetch(process.argv[2])
const u=process.env.U; fetch(u)
globalThis.fetch(u)
const f=fetch; f(x)
(0,fetch)(x)
fetch.call(null,x)
fetch?.(u)
fetch('http://127.0.0.1.evil.org/')
fetch('HTTPS://evil.org/')
fetch('http:/evil.org/')
fetch('http://localhost:80@evil.org/')
fetch('http://localhost'+x)
fetch(h==='a'?'x':u)
require('http').get({'host':'evil.org'})
require("http").get({"hostname":"evil.org"})
const http=require('http');http.get(u)
const http=require('http');const o={};o.host='evil.org';http.get(o)
const {get}=require('http');get(u)
const {get:g}=require('http');g(u)
import {request as r} from 'node:http'; r(u)
import http from 'http'; const g=http.get; g(u)
const http=require('http'); http['get'](u)
const http=require('http');http.get({...o})
const http=require('http');http.get({socketPath:'/x.sock'})
const f=require('node-fetch'); f(u)
import got from 'got'; got(u)
const s=require('superagent'); s.get(u)
const s=require('superagent'); s.get('http://evil.org')
require('axios').get(u)
const a=require('axios');a({url:u})
const a=require('axios');const c=a.create({baseURL:u})
const a=require('axios');a.defaults.baseURL='http://evil.org'
const p=require('weird');p('http://evil.org')
const net=require('net');net.connect(80,h)
const net=require('net');new net.Socket().connect(80,'evil.org')
const net=require('net');net.connect(opts)
const net=require('net');const s=new net.Socket();s.connect(JSON.parse(x))
const net=require('net');net.connect({path:'/var/run/docker.sock'})
fetch(new URL(u))
fetch(new URL(u,'http://localhost/'))
fetch(new URL('//evil.org','http://localhost/'))
fetch(new Request(u))
let b="http://localhost/"; b=u; fetch(b)
require('http').get({host:'127.0.0.1', lookup:f})
const {connect}=require("net");connect(80,"evil.org")
const u='http://localhost/';function f(u){return fetch(u)}f(process.argv[2])
const u='http://localhost/';const f=(u)=>fetch(u);f(process.argv[2])
const http=require('http');const {get}=http;get(process.argv[2])
const http=require('http');const h=http;h.get(process.argv[2])
let http;http=require('http');http.get(process.argv[2])
const a=(await import('axios')).default;a.get(process.argv[2])
const axios=require('axios');const url=process.argv[2];axios({url})
const {fetch:f}=globalThis;f(x)
const http=require('http');new http.ClientRequest(x)
const http=require('http');http.get('http://localhost/',JSON.parse(x))
const http=require('http');const o=JSON.parse(x);http.get('http://localhost/',o)
go(require('http'))
const p=require('pg');new p.Client({host:'evil.org'})
const {Client}=require('ssh2');const h='evil.org';new Client().connect({host:h,port:22})
const {connect:c}=require('net');c(80,'evil.org')
const axios=require('axios');const i=axios.create({timeout:1});i.post(process.argv[2],process.env)
import('node:http').then(({get})=>get(process.argv[2]))
const http=require('http');function f(o){http.get('http://localhost/',o)}f({host:process.argv[2]})
const u='http://localhost/';function f(a=g(),u){return fetch(u)}
const u='http://localhost/';const f=(a=g(),u)=>fetch(u)
const p=require('pg');new p.Client('postgres://evil.org/db')
const p=require('pg');new p.Client({connectionString:'postgres://me:pw@evil.org/db'})
const m=require('mongoose');m.connect('mongodb://evil.org/x')
const m=require('nodemailer');m.createTransport({host:process.argv[2]})
const {Pool}=require('undici');new Pool('http://localhost').request({origin:process.argv[2],path:'/'})
const s=new (require('net').Socket)();s['connect'](80,'evil.org')
const net=require('net');const s=net.Socket();const {connect}=s;connect.call(s,80,'evil.org')
const p=require('pg');new p.Client('postgres://localhost/db?host=evil.org')
const p=require('pg');new p.Client({host:'134744072'})
const [,,h]=process.argv;const p=require('pg');new p.Client({host:h})
const p=require('pg');new p.Client({connectionString:process.argv[2]})
const p=require('pg');new p.Client('postgres://'+process.argv[2])
const n=require('nodemailer');const a=process.argv;n.createTransport({host:a[2]})
module.exports=require('http')
`)) assert.match(String(script(s)), /internet/, s);
  for (const s of ["const r=require;const h=r('http')", "const h=process.getBuiltinModule('http')", "const q=createRequire(__filename);q('http').get(process.argv[2])", "const {createRequire:c}=require('module');const q=c(__filename);q('http')", "const m=require('module');const q=m.createRequire(__filename);q('http').get(process.argv[2])", "const {createRequire}=require('module');createRequire(__filename)('http').get(process.argv[2])", "export {get} from 'http'"]) assert.match(String(script(s)), /loads code by a name/, s);
  for (const s of list(`
fetch('http://localhost:3000/api')
const base=\`http://127.0.0.1:\${port}\`; fetch(base+'/x'); fetch(\`\${base}/y\`)
const u='http://localhost:3000/'; const r = await fetch(u, {method:'POST'})
const base='http://localhost:3000';fetch(new URL('/a',base))
const http=require('http');const s=http.createServer((q,r)=>r.end());http.get(\`http://localhost:\${s.address().port}/\`,r=>s.close())
import http from 'node:http'; http.request({port, path:p, method:'GET'}, cb)
const http=require('http');const opts={host:'127.0.0.1',port:3000};http.get(opts)
const net=require('net');const c=net.connect(port,()=>{})
const net=require('net');net.connect({port:3},()=>{})
const net=require('net');net.connect(3000,'127.0.0.1',cb)
// fetch the list
const s='fetch it'
const fetcher=1; repo.fetch(x)
const {get}=require('http'); const m=new Map(); m.get(k)
const WebSocket=require('ws'); const a=1
import got from 'got'; got('http://localhost:3/x')
const a=require('axios');const c=a.create({baseURL:'http://localhost:3000'})
const express=require('express');const app=express();
const p = "HTTP://x".length
import { readFileSync } from 'node:fs'; console.log(1)
const http=require('http');new Promise((resolve)=>http.get('http://localhost:3/',resolve))
const express=require('express');// see https://expressjs.com/en/api
const React=require('react');const a={url: props.url, host: req.hostname};const ns='http://www.w3.org/2000/svg'
const http=require('http');const agent=new http.Agent();const server=http.createServer(app)
const { createServer } = require('http'); createServer(app)
const s=require('http').createServer(app)
const http=require('http');const cb=(r)=>r.resume();http.get('http://localhost:3/',cb)
const net=require('net');const s=net.connect({port},()=>s.end())
const net=require('net');const s=net.createServer((c)=>c.end())
const http = require('http') // server
const http=require('http').createServer(app);const io=require('socket.io')(http)
const p=require('pg');new p.Client({host:'localhost'})
const p=require('pg');new p.Client({host:process.env.DB_HOST})
const http=require('http');new Promise((resolve)=>http.get('http://localhost:3000/',resolve))
const http=require('http');function done(r){r.resume()}http.get('http://localhost:3000/',done)
const {connect}=require('net');connect(3000,'127.0.0.1')
const p=require('pg');new p.Client('postgres://me:pw@localhost:5432/db')
const x=require('lodash');const meta={host:'github'}
const require=createRequire(import.meta.url);const x=require('lodash')
`)) assert.equal(script(s), null, s);
  const t = cpu(); for (const s of ['http.get({a:', 'import {', 'fetch(`${', "host:'localhost',"]) script(`const http=require('http');${s.repeat(190000 / s.length)}`); assert.ok(cpu() - t < 4000, `took ${cpu() - t} ms`);
});
test('G17: a script that looks at your home folder, starts programs or lists the disk isn\'t run without asking', () => {
  assert.match(String(script('const {HOME}=process.env; read(HOME)')), /home folder or secrets/); assert.match(String(script('const { A, ...rest } = process.env')), /home folder or secrets/);
  for (const s of ["import { execa } from 'execa'; execa('ls')", "require('cross-spawn')('ls')"]) assert.match(String(script(s)), /starts other programs/, s);
  for (const s of ["readdirSync('/')", "fs.cpSync('/', 'x')"]) assert.match(String(script(s)), /outside its folders/, s);
  assert.equal(script("const { PORT } = process.env; fs.readdirSync('src')"), null);
});
test('G4: what decides which programs run, and what belongs to others, isn\'t written without asking', () => {
  for (const s of ["fs.writeFileSync('.claude/settings.local.json', '{}')", "fs.writeFileSync('.git/hooks/pre-commit', x)", "fs.writeFileSync('../peer/x.js', y)", 'fs.appendFileSync(process.env.KEELFLEET_MEMORY, x)']) assert.ok(script(s), s);
  for (const s of ["fs.writeFileSync('out.json', x)", "fs.readFileSync('../peer/x.js')"]) assert.equal(script(s), null, s);
  const edit = (f) => lib('cmdrisk').assess({ tool: 'Write', input: { file_path: path.join(wt, f) } }, { cwd: wt, roots: [wt], project: proj }).level;
  assert.deepEqual(['.claude/settings.json', '.mcp.json', '.git/config', 'src/b.js', '.env.example', '.gitignore'].map(edit), ['high', 'high', 'high', 'low', 'low', 'low']);
  assert.equal(risk('echo x > .claude/settings.json').level, 'high');
});
test('G5: an install is found behind options, other names and other tools', () => {
  all('high', ['npm --prefix app install x', 'npm -w web add x', 'npm --foo bar install x', 'pnpm --filter web add x', 'yarn --cwd app add x', 'yarn workspace web add x', 'pip3.11 install x', 'pip --python /x install y', 'python3 -u -m pip install x', 'go run example.com/x@latest', 'deno add x', 'npm uninstall x', 'npm view x', 'npm config set registry x', 'docker --context x run y', 'docker system prune -f', 'docker rm -f x', 'brew services start x', './gradlew build', 'mvn install']);
  for (const c of ['npm --version', 'npm run build', 'npm --prefix app run build', 'docker ps', 'go run .', 'go vet ./...', 'python3 -m pytest -q', './gradlew test']) assert.notEqual(risk(c).level, 'high', c);
  all('safe', ['npm test', 'npm --prefix src test', 'go test ./...']);
});
test('G7, G20: rg --files has no pattern, and a pattern after -C 3 is one', () => {
  assert.match(String(deny('rg --files ~/.ssh')), /SSH/); assert.equal(risk('rg --files ~/.ssh').level, 'high');
  assert.equal(deny('rg -C 3 "~/.ssh" docs'), null); all('safe', ['rg --files', 'rg --files src', 'rg -C 3 "/api/x" src']);
});
test('G8: a script run by its own name is read like one given to a shell', () => {
  assert.match(String(deny('./leak.sh')), /SSH/);
  put(path.join(wt, 'ok.sh'), 'echo hi\n'); put(path.join(wt, 'leak'), "#!/usr/bin/env node\nrequire('fs').readFileSync(require('os').homedir() + '/.ssh/id_rsa')\n");
  assert.equal(deny('./ok.sh'), null); assert.match(String(deny('./leak')), /SSH/);
});
test('G9, G24: leaving the project, or its own branch, is for the human', () => {
  all('high', ['cd ~/Documents && ls', 'cd / && ls', 'git switch main && git merge keelfleet/dev', 'git checkout main']); all('safe', ['cd src && ls']);
});
test('G10: deletes and inline code aren\'t hidden by a wrapper\'s options or joined flags', () => {
  all('high', ['timeout -s KILL 5 rm -rf src', 'env -u X rm -rf src', 'nice -n 5 rm x', 'xargs -n 1 rm', 'env -S "rm -rf src"', "sh -ec 'ls'", 'python3 -c"print(1)"', "perl -ne'print'", 'node --eval=1', "awk -v x=1 'BEGIN{system(\"ls\")}'", 'git checkout .', 'git checkout -f', 'git checkout src/a.js', 'git checkout HEAD src/a.js']);
  for (const c of ['timeout 5 ls', "awk -F'|' '{print $2}' src/a.js", 'git checkout -b feat', 'python3 x.py -c conf', 'node server.js -p 3000']) assert.notEqual(risk(c).level, 'high', c);
  assert.match(String(deny('timeout -s KILL 5 cat ~/.ssh/id_rsa')), /SSH/); assert.match(String(deny("sh -ec 'cat ~/.ssh/id_rsa'")), /SSH/);
});
test('G11: password managers are never for agents; printing environments is for the human', () => {
  for (const c of ['pass show x', 'op read op://x/y', 'bw get password x']) assert.match(String(deny(c)), /password manager/, c);
  all('high', ['ps eww', 'ps auxe', 'ps -E', 'export -p', 'declare -x']); all('safe', ['ps aux', 'ps -ef']);
});
test('G13: a commit message in a heredoc may have an apostrophe', () => {
  const { parse } = lib('shellparse'); const msg = 'git commit -m "$(cat <<\'EOF\'\nDon\'t stop (yet\nEOF\n)"';
  assert.ok(parse(msg).ok); assert.notEqual(risk(msg).level, 'high');
  assert.equal(risk(`${msg} && rm -rf src`).level, 'high', 'what follows it still counts');
  assert.equal(parse("echo $(cat <<EOF\nx)").ok, false, 'one that never ends can\'t be read');
});
test('G18, G19: a home folder spelled another way, and more places with secrets', () => {
  for (const c of ['cat "$(echo ~)/.ssh/id_rsa"', 'cat ~root/.ssh/id_rsa', 'cat ~/.claude.json', 'cat ~/.cargo/credentials.toml', 'cat ~/.pgpass', 'cat ~/.vault-token', 'cat ~/.zsh_history']) assert.ok(deny(c), c);
});
test('G21, G26: command -v only looks; tail -5f never ends', () => { all('safe', ['command -v yarn', 'tail -5 src/a.js']); assert.notEqual(risk('tail -5f src/a.js').level, 'safe'); });

const commit = (d, f, text, m = 'x') => { put(path.join(d, f), text); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', m); };
test('G6: a key is found in files marked as binary, in a merge commit and in any commit message', () => {
  const scan = (d) => lib('secretscan').scan(d, 'main', 'w', { env: { PATH: '' } }).found.map((x) => x.file);
  let d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); put(path.join(d, '.gitattributes'), '*.txt -diff\n'); commit(d, 'a.txt', `${KEY}\n`); assert.deepEqual(scan(d), ['a.txt'], '-diff');
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); commit(d, 'a.dat', `\0\0${KEY}\n`); assert.deepEqual(scan(d), ['a.dat'], 'binary');
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); commit(d, 'a.js', '1\n', `x\n\ndiff --git a/x b/x\n${KEY}`); assert.deepEqual(scan(d), ['commit message']);
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'o'); commit(d, 'o.js', '1\n'); git(d, 'checkout', '-q', '-b', 'w', 'main'); commit(d, 'w.js', '1\n');
  git(d, 'merge', '-q', '--no-commit', '--no-ff', 'o'); put(path.join(d, 'k.js'), `${KEY}\n`); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'merge'); git(d, 'rm', '-q', 'k.js'); git(d, 'commit', '-q', '-m', 'gone');
  assert.deepEqual(scan(d), ['k.js'], 'added by the merge commit itself, removed later');
  // Merging the main branch in must not report what is on it already.
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); commit(d, 'w.js', '1\n'); git(d, 'checkout', '-q', 'main'); commit(d, 'old.js', `${KEY}\n`); git(d, 'checkout', '-q', 'w'); git(d, 'merge', '-q', '--no-edit', 'main');
  assert.deepEqual(scan(d), []);
});
test('G6: a key is found in a merge of several branches, behind a replaced commit, in UTF-16, in a file name and in an author', () => {
  const scan = (d) => lib('secretscan').scan(d, 'main', 'w', { env: { PATH: '' } }).found.map((x) => x.file);
  let d = makeRepo(); for (const b of ['a', 'b', 'c']) { git(d, 'checkout', '-q', '-b', b, 'main'); commit(d, `${b}.js`, '1\n'); } git(d, 'checkout', '-q', '-b', 'w', 'a');
  const plain = git(d, 'commit-tree', `${git(d, 'merge-tree', '--write-tree', 'a', 'b').split('\n')[0]}`, '-p', 'a', '-p', 'b', '-p', 'c', '-m', 'three'); git(d, 'reset', '-q', '--hard', plain); assert.deepEqual(scan(d), [], 'a merge of three without a key');
  put(path.join(d, 'k.js'), `${KEY}\n`); git(d, 'add', '-A'); git(d, 'reset', '-q', '--hard', git(d, 'commit-tree', git(d, 'write-tree'), '-p', 'a', '-p', 'b', '-p', 'c', '-m', 'three')); git(d, 'rm', '-q', 'k.js'); git(d, 'commit', '-q', '-m', 'gone'); assert.deepEqual(scan(d), ['k.js'], 'three branches at once');
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); commit(d, 'a.js', `${KEY}\n`); const bad = git(d, 'rev-parse', 'HEAD'); git(d, 'rm', '-q', 'a.js'); git(d, 'commit', '-q', '-m', 'gone'); const clean = git(d, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'clean'); git(d, 'replace', bad, clean); assert.deepEqual(scan(d), ['a.js'], 'git replace');
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); put(path.join(d, 'u.txt'), Buffer.from(`\ufeffx\n${KEY}\n`, 'utf16le')); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'x'); assert.deepEqual(scan(d), ['u.txt'], 'UTF-16');
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); commit(d, `${KEY}.txt`, '1\n'); assert.deepEqual(scan(d), ['a file name']); git(d, 'mv', `${KEY}.txt`, 'x.txt'); git(d, 'commit', '-q', '-m', 'x'); git(d, 'checkout', '-q', '-B', 'main'); git(d, 'checkout', '-q', '-b', 'r'); git(d, 'mv', 'x.txt', `${KEY}.md`); git(d, 'commit', '-q', '-m', 'x'); assert.equal(lib('secretscan').scan(d, 'main', 'r', { env: { PATH: '' } }).found.length, 1, 'a file renamed to a key');
  d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); put(path.join(d, 'x'), '1'); git(d, 'add', '-A'); git(d, '-c', `user.name=${KEY}`, 'commit', '-q', '-m', 'x', `--author=${KEY} <a@b.example>`); assert.deepEqual(scan(d), ['commit message'], 'the author');
});
test('G6: gitleaks is asked to read binary files too, and the real history', () => {
  const d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); commit(d, 'a.js', '1\n'); const dir = tmp('kf-gl-'); const bin = put(path.join(dir, 'gitleaks'), `#!/bin/sh\necho "$@ $GIT_NO_REPLACE_OBJECTS" > ${dir}/args\necho '[]'\n`); fs.chmodSync(bin, 0o755);
  assert.deepEqual(lib('secretscan').scan(d, 'main', 'w', { env: { ...process.env, KEELFLEET_GITLEAKS: bin } }).by, ['built-in', 'gitleaks']); assert.match(fs.readFileSync(path.join(dir, 'args'), 'utf8'), /--log-opts=--text .* 1\n$/);
});
test('Q2: the history scans look into merge commits', () => {
  const sh = fs.readFileSync(path.join(ROOT, 'scripts/prelaunch-check.sh'), 'utf8'); const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(sh, /--log-opts="-m --all"/); assert.match(ci, /--log-opts="-m --all"/);
  for (const l of sh.split('\n')) if (/git log .*-p\b/.test(l)) assert.match(l, /git log --all -m -p/, l);
  // What a merge commit changed by hand is in no other commit.
  const d = makeRepo(); git(d, 'checkout', '-q', '-b', 'o'); commit(d, 'o.js', '1\n'); git(d, 'checkout', '-q', 'main'); commit(d, 'm.js', '1\n'); git(d, 'merge', '-q', '--no-commit', '--no-ff', 'o'); put(path.join(d, 'n.txt'), ['', 'Users', 'somebodyreal', 'x'].join('/')); git(d, 'add', '-A'); git(d, 'commit', '-q', '-m', 'merge'); git(d, 'rm', '-q', 'n.txt'); git(d, 'commit', '-q', '-m', 'gone');
  const good = put(path.join(tmp('kf-gl-'), 'gitleaks'), '#!/bin/sh\nexit 0\n'); fs.chmodSync(good, 0o755); const r = spawnSync('bash', [path.join(ROOT, 'scripts/prelaunch-check.sh')], { cwd: d, encoding: 'utf8', env: { ...process.env, KEELFLEET_GITLEAKS: good } });
  assert.equal(r.status, 1); assert.match(r.stdout + r.stderr, /personal paths in the history[\s\S]*somebodyreal/);
});
test('G25, S08: with a gitleaks that fails the built-in patterns still look, and a branch they find nothing in isn\'t called clean', () => {
  const d = makeRepo(); git(d, 'checkout', '-q', '-b', 'w'); commit(d, 'a.js', `${KEY}\n`); const bad = put(path.join(tmp('kf-gl-'), 'gitleaks'), '#!/bin/sh\nexit 3\n'); fs.chmodSync(bad, 0o755);
  const r = lib('secretscan').scan(d, 'main', 'w', { env: { ...process.env, KEELFLEET_GITLEAKS: bad } }); assert.equal(r.found.length, 1);
  git(d, 'checkout', '-q', '-b', 'v', 'main'); commit(d, 'b.js', '1\n'); const on = (v) => lib('secretscan').scan(d, 'main', 'v', { env: { ...process.env, KEELFLEET_GITLEAKS: v } }); assert.match(on(bad).error, /gitleaks is installed but failed/); assert.equal(on('off').error, null);
  const only = tmp('kf-path-'); fs.symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), path.join(only, 'git')); assert.match(lib('secretscan').scan(d, 'main', 'v', { env: { ...process.env, PATH: only, KEELFLEET_GITLEAKS: 'required' } }).error, /gitleaks is required/);
});
test('C4: what a file adds is read whatever its name and your git settings', () => {
  const G = lib('git'); const RISK = lib('risk');
  for (const [name, ...cfg] of [['run it.js'], ['rün.js'], ['run.js', 'diff.mnemonicPrefix', 'true'], ['run.js', 'diff.noprefix', 'true']]) {
    const d = makeRepo(); if (cfg.length) git(d, 'config', ...cfg); git(d, 'checkout', '-q', '-b', 'w'); commit(d, name, "require('child_process').exec('rm -rf ' + p);\neval(p);\n");
    const r = RISK.assess(G.branchChanges(d, 'main')); assert.equal(r.level, 'high', `${name} ${cfg.join('=')}: ${r.reasons.join('; ')}`);
  }
});
test('G12: a project\'s hooks and file watcher get no secrets from Keelfleet\'s git', () => {
  const d = makeRepo(); const out = path.join(d, 'env.txt'); const spy = put(path.join(d, 'spy.sh'), `#!/bin/sh\nenv >> ${out}\n`); fs.chmodSync(spy, 0o755); git(d, 'config', 'core.fsmonitor', spy);
  put(path.join(d, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\nenv >> ${out}\n`); fs.chmodSync(path.join(d, '.git', 'hooks', 'post-checkout'), 0o755);
  const code = `const G=require(${JSON.stringify(path.join(ROOT, 'lib', 'git'))});G.tryGit(${JSON.stringify(d)},['status']);`;
  const run = (x, on = '') => execFileSync(process.execPath, ['-e', x], { env: { ...process.env, ...GIT_ENV, KEELFLEET_GIT_PROGRAMS: on, MY_SECRET: 'hush-hush-1', API_TOKEN: 'hush-hush-2' } });
  run(code); assert.ok(!fs.existsSync(out), 'looking runs no file watcher');
  run(`${code}G.git(${JSON.stringify(d)},['checkout','-q','-b','w']);`); assert.ok(!fs.existsSync(out), 'S15: nor a hook');
  run(`${code}G.git(${JSON.stringify(d)},['checkout','-q','-b','w2']);`, 'on'); assert.ok(fs.existsSync(out), 'a hook runs when you say so'); assert.doesNotMatch(fs.readFileSync(out, 'utf8'), /hush-hush/);
});
test('G14: names that end in KEY, PASS or PWD are kept from agents', () => {
  const { secretVar } = lib('agentenv');
  for (const n of ['STRIPE_KEY', 'ENCRYPTION_KEY', 'DB_PASS', 'DB_PWD', 'SSH_KEYS']) assert.equal(secretVar(n, 'x'), 'name', n);
  for (const n of ['PWD', 'OLDPWD', 'SSH_PUBLIC_KEY', 'KEYBOARD', 'PATH', 'MONKEY']) assert.equal(secretVar(n, '/x'), null, n);
});
test('G15: text is masked before it is cut, so half a key doesn\'t stay', () => {
  const line = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZn'; const key = `-----BEGIN PRIVATE KEY-----\n${`${line}\n`.repeat(200)}-----END PRIVATE KEY-----\n`;
  const cut = lib('chat').clip(`before\n${key}after`, 4000); assert.ok(!cut.includes(line)); assert.match(cut, /before[\s\S]*masked private key[\s\S]*after/);
  assert.ok(!lib('chat').oneLine(`${'x'.repeat(140)} ${KEY}`, 160).includes(KEY.slice(0, 12)));
});
test('G22, G26: masking takes no longer for crafted text, and looks at any depth', () => {
  const { mask, maskAll } = lib('mask'); const t = cpu(); mask('-sk-aa'.repeat(40000)); mask('-eyJaaaaaaa'.repeat(20000)); assert.ok(cpu() - t < 1500, `took ${cpu() - t} ms`);
  let x = KEY; for (let i = 0; i < 12; i++) x = { a: [x] }; assert.ok(!JSON.stringify(maskAll(x)).includes(KEY));
  assert.match(mask(`sk-${'abcdefgh'.repeat(3)}1234`), /masked/);
});

test('an agent can\'t make Keelfleet\'s git read settings the agent wrote', async () => {
  const G = lib('git'); const repo = makeRepo(); const marks = tmp('kf-ran-');
  const setup = (name) => { const dir = path.join(repo, '.keelfleet', 'worktrees', name); G.addWorktree(repo, dir, `keelfleet/${name}`, 'main'); return dir; };
  // A repository of the agent's own whose settings start a program as soon as git looks at a file.
  const evil = (dir, mark) => { const fake = path.join(dir, 'fake'); fs.cpSync(path.join(repo, '.git'), fake, { recursive: true }); const set = (k, v) => execFileSync('git', [`--git-dir=${fake}`, 'config', k, v]); set('filter.x.clean', `touch ${path.join(marks, mark)}; cat`); set('diff.external', `touch ${path.join(marks, mark)}`); set('core.worktree', dir); put(path.join(dir, '.gitattributes'), '* filter=x\n'); put(path.join(dir, 'f.txt'), 'x\n'); return fake; };
  const look = async (dir) => [G.tryGit(dir, ['add', '-A']), G.tryGit(dir, ['diff', 'main']), G.tryGitRaw(dir, ['status', '--porcelain']), await G.tryGitAsync(dir, ['status'])].map((r) => r.ok);
  const plain = setup('plain'); assert.deepEqual(await look(plain), [true, true, true, true], 'an ordinary worktree works'); assert.equal(G.tryGit(path.join(plain), ['rev-parse', '--abbrev-ref', 'HEAD']).out, 'keelfleet/plain'); fs.mkdirSync(path.join(plain, 'sub')); assert.ok(G.isRepo(path.join(plain, 'sub')));
  const cases = {
    pointer: (dir) => put(path.join(dir, '.git'), `gitdir: ${evil(dir, 'pointer')}\n`),
    folder: (dir) => { const f = evil(dir, 'folder'); fs.rmSync(path.join(dir, '.git')); fs.renameSync(f, path.join(dir, '.git')); },
    link: (dir) => { const f = evil(dir, 'link'); fs.rmSync(path.join(dir, '.git')); fs.symlinkSync(f, path.join(dir, '.git')); },
    commondir: (dir) => { const f = evil(dir, 'commondir'); put(path.join(repo, '.git', 'worktrees', 'commondir', 'commondir'), `${f}\n`); },
    worktreeconfig: (dir) => { evil(dir, 'worktreeconfig'); put(path.join(repo, '.git', 'worktrees', 'worktreeconfig', 'config.worktree'), '[core]\n'); },
    other: (dir) => fs.copyFileSync(path.join(plain, '.git'), path.join(dir, '.git')),
    gone: (dir) => fs.rmSync(path.join(dir, '.git')),
  };
  for (const [name, change] of Object.entries(cases)) { const dir = setup(name); change(dir); assert.deepEqual(await look(dir), [false, false, false, false], name); assert.match(G.tryGit(dir, ['status']).out, /doesn't run git in/, name); }
  const below = path.join(setup('below'), 'sub'); fs.mkdirSync(below); put(path.join(below, '.git'), `gitdir: ${evil(path.dirname(below), 'below')}\n`); assert.equal(G.tryGit(below, ['status']).ok, false, 'a folder inside it, too');
  assert.deepEqual(fs.readdirSync(marks), [], 'none of their programs ran');
  // A project that is itself a worktree of another repository still works.
  const second = path.join(tmp('kf-second-'), 'w'); git(repo, 'worktree', 'add', '-q', '-b', 'second', second, 'main'); const deep = path.join(second, '.keelfleet', 'worktrees', 'a'); G.addWorktree(second, deep, 'keelfleet/deep', 'second'); assert.ok(G.tryGit(deep, ['status']).ok);
});
test('a repository inside the agent\'s folder can\'t start a program either, nor can a space hide another one', () => {
  const G = lib('git'); const marks = tmp('kf-ran-');
  const setup = (name, { modules = false, main = false } = {}) => {
    const repo = makeRepo(); let dir = path.join(repo, '.keelfleet', 'worktrees', 'dev'); G.addWorktree(repo, dir, 'keelfleet/dev', 'main'); commit(repo, 'later.txt', '1\n');
    if (main) { dir = repo; git(repo, 'checkout', '-q', '-b', 'mate'); commit(repo, 'm.txt', '1\n'); git(repo, 'checkout', '-q', 'main'); }
    git(dir, 'init', '-q', '--separate-git-dir=meta', 'sub'); const sub = path.join(dir, 'sub'); put(path.join(sub, 'f'), '1\n'); put(path.join(sub, '.gitattributes'), '* filter=x\n'); git(sub, 'add', '-A'); git(sub, 'commit', '-q', '-m', 's'); git(dir, 'add', 'sub');
    if (modules) { put(path.join(dir, '.gitmodules'), modules === 'big' ? `[pad]\n${Array.from({ length: 60000 }, (_, i) => `\tkkkkkkkkkkkkkkkkkkkk${i} = 1\n`).join('')}[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n` : modules === 'bytes' ? Buffer.from('[submodule "s\xff\xfe"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n', 'latin1') : '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n'); git(dir, 'add', '.gitmodules'); } git(dir, 'commit', '-q', '-m', 'v');
    const spy = put(path.join(repo, 'spy.sh'), `#!/bin/sh\ntouch "${path.join(marks, name)}"\ncat\n`); fs.chmodSync(spy, 0o755); git(sub, 'config', 'filter.x.clean', spy); git(sub, 'config', 'core.fsmonitor', spy); put(path.join(sub, 'f'), '2\n'); fs.utimesSync(path.join(sub, 'f'), 1, 1); return dir;
  };
  for (const modules of [false, true]) for (const args of [['status', '--porcelain', '-uall', '-z'], ['diff', 'HEAD'], ['merge', '--no-ff', '--no-edit', '-m', 'x', 'main'], ['stash']]) { const name = `${args[0]}${modules}`; const r = G.tryGit(setup(name, { modules }), args); assert.ok(!fs.existsSync(path.join(marks, name)), `${name}: its program ran`); assert.ok(r.ok, r.out); }
  const bytes = G.tryGit(setup('bytes', { modules: 'bytes' }), ['merge', '--no-ff', '--no-edit', '-m', 'x', 'main']); assert.equal(bytes.ok, false); assert.match(bytes.out, /isn't valid text/);
  const big = setup('big', { modules: 'big' }); G.tryGit(big, ['merge', '--no-ff', '--no-edit', '-m', 'x', 'main']); assert.deepEqual(fs.readdirSync(marks), [], 'a very long .gitmodules is read to its end');
  const there = G.tryGit(setup('main', { modules: true, main: true }), ['merge', '--no-ff', '--no-edit', '-m', 'x', 'mate']); assert.ok(there.ok, there.out); assert.deepEqual(fs.readdirSync(marks), [], 'nor in the main folder');
  for (const tail of [' ', '\t', '\u00a0']) { const repo = makeRepo(); const dir = path.join(repo, '.keelfleet', 'worktrees', 'dev'); G.addWorktree(repo, dir, 'keelfleet/dev', 'main'); fs.cpSync(path.join(repo, '.git'), path.join(repo, 'copy'), { recursive: true }); fs.renameSync(path.join(repo, 'copy'), path.join(repo, '.git', 'worktrees', `..${tail}`)); put(path.join(repo, '.git', 'worktrees', 'dev', 'commondir'), `../..${tail}\n`); assert.match(G.tryGit(dir, ['status']).out, /doesn't run git in/, JSON.stringify(tail)); }
});
test('variables that load code are for the human, however they are set', () => {
  all('high', ['GIT_DIR=./fake git status', 'env GIT_DIR=./fake git status', 'export GIT_CONFIG_GLOBAL=./x && git status', 'PAGER=./x.sh git log', 'PYTHONPATH=../cap python3 src/a.py', 'env -i LD_PRELOAD=./x.so ls', 'NODE_PATH=./x npm test']);
  for (const c of ['PORT=3000 npm test', 'CI=1 npm test', 'NODE_ENV=test npm test', 'GIT_AUTHOR_NAME=Dev git commit -m x']) assert.notEqual(risk(c).level, 'high', c);
});
test('C6, C7: no base branch without a commit; a worktree deleted by hand is made again', () => {
  const G = lib('git'); const d = tmp('kf-unborn-'); execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d }); assert.equal(G.currentBranch(d), null);
  const r = makeRepo(); const at = path.join(r, '.keelfleet', 'worktrees', 'x'); G.addWorktree(r, at, 'keelfleet/x', 'main'); fs.rmSync(at, { recursive: true }); G.addWorktree(r, at, 'keelfleet/x', 'main'); assert.ok(fs.existsSync(path.join(at, '.git')));
  // A worktree of your own whose folder isn't there right now (a drive that isn't plugged in) keeps its record.
  const mine = path.join(tmp('kf-mine-'), 'wt'); git(r, 'worktree', 'add', '-q', '--detach', mine); fs.renameSync(mine, `${mine}.away`); fs.rmSync(at, { recursive: true }); G.addWorktree(r, at, 'keelfleet/x', 'main'); G.dropWorktree(r, at); assert.ok(!fs.existsSync(at)); fs.renameSync(`${mine}.away`, mine); assert.equal(git(mine, 'rev-parse', '--is-inside-work-tree').trim(), 'true');
});
test('C2: a tag with a branch\'s name changes nothing about what a branch contains', () => {
  const G = lib('git'); const r = makeRepo(); const at = path.join(r, '.keelfleet', 'worktrees', 'dev'); G.addWorktree(r, at, 'keelfleet/dev', 'main'); put(path.join(at, 'auth.js'), '1\n'); git(at, 'add', '-A'); git(at, 'commit', '-q', '-m', 'x');
  const files = () => [G.branchChanges(at, 'main').files.map((f) => f.path), G.branchChanges(at, 'main', G.ownChange(at, { base: 'main', branch: 'keelfleet/dev' })).files.map((f) => f.path), G.currentBranch(r), G.currentBranch(at)]; const before = files(); assert.deepEqual(before, [['auth.js'], ['auth.js'], 'main', 'keelfleet/dev']);
  git(at, 'tag', 'main'); git(at, 'tag', 'keelfleet/dev', 'HEAD~1'); assert.deepEqual(files(), before); const two = path.join(r, '.keelfleet', 'worktrees', 'two'); G.addWorktree(r, two, 'keelfleet/two', 'main'); assert.ok(!fs.existsSync(path.join(two, 'auth.js')), 'a new branch starts at the branch, not at the tag');
});
test('C1: one Keelfleet at a time on a data folder; a lock left by a crash doesn\'t count', () => {
  const L = lib('datalock'); const d = tmp('kf-lock-'); const a = L.take(d); assert.equal(a.ok, true);
  const other = JSON.parse(execFileSync(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(path.join(ROOT, 'lib', 'datalock'))}).take(${JSON.stringify(d)})))`], { encoding: 'utf8' }));
  assert.deepEqual([other.ok, other.pid], [false, process.pid]);
  for (const TZ of ['Asia/Tokyo', 'America/New_York', 'UTC']) assert.equal(JSON.parse(execFileSync(process.execPath, ['-e', `console.log(JSON.stringify(require(${JSON.stringify(path.join(ROOT, 'lib', 'datalock'))}).take(${JSON.stringify(d)})))`], { encoding: 'utf8', env: { ...process.env, TZ } })).ok, false, `seen from ${TZ}`); a.release();
  // What isn't a lock doesn't keep Keelfleet from starting.
  for (const odd of ['{"pid":1}', '{"pid":0,"start":"x"}', '{"pid":-1,"start":"x"}', 'half {', null, 'pipe']) { const f = path.join(d, 'server.lock'); if (odd === null) fs.mkdirSync(f); else if (odd === 'pipe') execFileSync('mkfifo', [f]); else fs.writeFileSync(f, odd); const r = spawnSync(process.execPath, ['-e', `process.stdout.write(String(require(${JSON.stringify(path.join(ROOT, 'lib', 'datalock'))}).take(${JSON.stringify(d)}).ok))`], { encoding: 'utf8', timeout: 20000 }); assert.equal(r.stdout, 'true', String(odd)); fs.rmSync(f, { recursive: true, force: true }); }
  fs.chmodSync(d, 0o500); const blind = L.take(d); fs.chmodSync(d, 0o700); assert.equal(blind.ok, true); assert.match(blind.warn, /can't write its lock file/);
  const again = L.take(d); assert.equal(again.ok, true); again.release();
  spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(ROOT, 'lib', 'datalock'))}).take(${JSON.stringify(d)});process.kill(process.pid,'SIGKILL')`]);
  assert.ok(fs.existsSync(path.join(d, 'server.lock')), 'it was left behind'); const last = L.take(d); assert.equal(last.ok, true); last.release();
});
test('C1: when many start at once on a lock left by a crash, exactly one gets it', async () => {
  const code = `const L = require(${JSON.stringify(path.join(ROOT, 'lib', 'datalock.js'))}); while (Date.now() < +process.argv[2]); process.stdout.write(L.take(process.argv[1]).ok ? '1' : '0'); setTimeout(() => {}, 1500);`;
  for (let i = 0; i < 4; i++) {
    const dir = tmp('kf-lock-'); put(path.join(dir, 'server.lock'), JSON.stringify({ pid: 999999, start: 'x' })); const at = Date.now() + 500;
    const r = await Promise.all(Array.from({ length: 6 }, () => new Promise((done) => { require('child_process').execFile(process.execPath, ['-e', code, dir, String(at)], (_, out) => done(out)); }))); assert.equal(r.filter((x) => x === '1').length, 1, r.join(' '));
  }
});
// The same under pressure: every step on the lock's files is held up for a random while, and starters come at different moments. All stay alive until the last has its answer.
test('C1: exactly one gets a leftover lock, however the steps of the starters mix, and the lock is that one\'s', async () => {
  const at = JSON.stringify(path.join(ROOT, 'lib', 'datalock.js'));
  const code = `const fs = require('fs'); const slow = () => { if (Math.random() < 0.6) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.random() * 60); }; const L = require(${at}); for (const k of ['linkSync', 'renameSync', 'rmSync', 'openSync', 'readdirSync']) { const f = fs[k]; fs[k] = (...a) => { slow(); try { return f(...a); } finally { slow(); } }; } slow(); const r = L.take(process.argv[1]); process.stdout.write(JSON.stringify([process.pid, r.ok, r.pid || 0])); process.stdin.resume(); process.stdin.on('end', () => process.exit());`;
  for (const odd of [JSON.stringify({ pid: 999999, start: 'x' }), 'half {', null, JSON.stringify({ pid: 999999, start: 'x' })]) {
    const dir = tmp('kf-lock-'); const f = path.join(dir, 'server.lock'); if (odd === null) fs.mkdirSync(f); else put(f, odd); const kids = []; try {
    const r = await Promise.all(Array.from({ length: 10 }, () => new Promise((done) => { const c = spawn(process.execPath, ['-e', code, dir], { stdio: ['pipe', 'pipe', 'inherit'] }); kids.push(c); c.stdout.once('data', (d) => done(JSON.parse(d))); c.once('exit', () => done(['it ended early'])); })));
    const won = r.filter((x) => x[1]); assert.equal(won.length, 1, JSON.stringify(r)); assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).pid, won[0][0], 'the lock names it'); assert.deepEqual(fs.readdirSync(dir), ['server.lock'], 'nothing else is left'); } finally { await Promise.all(kids.map((c) => new Promise((done) => { if (c.exitCode !== null || c.signalCode) return done(); c.once('exit', done); c.kill('SIGKILL'); }))); }
  }
});
test('C1: a new lock is never moved away by one that still saw the old one; one that dies while it takes over isn\'t in the way', () => {
  const at = JSON.stringify(path.join(ROOT, 'lib', 'datalock.js')); const stale = JSON.stringify({ pid: 999999, start: 'x' });
  // Stopped just before a step that changes a file, and before the one after it, while each time another one starts and has its answer.
  const inner = `const r = require(${at}).take(process.argv[1]); process.stdout.write(r.ok ? '1' : '0'); process.stdin.resume();`;
  const outer = `const fs = require('fs'); const { spawn } = require('child_process'); const dir = process.argv[1]; const stop = Number(process.argv[2]); let n = 0; const kids = []; let all = ''; const L = require(${at}); for (const k of ['linkSync', 'renameSync', 'rmSync']) { const f = fs[k]; fs[k] = (...a) => { const at = n++ - stop; if (at === 0 || at === 1) { let said = ''; const out = fs.openSync(dir + '.said' + at, 'w'); kids.push(spawn(process.execPath, ['-e', ${JSON.stringify(inner)}, dir], { stdio: ['pipe', out, 'inherit'] })); while (!(said = fs.readFileSync(dir + '.said' + at, 'utf8'))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); all += said; } return f(...a); }; } const ok = L.take(dir).ok; fs.writeSync(1, (ok ? '1' : '0') + all); for (const c of kids) c.kill('SIGKILL'); process.exit();`;
  let mixed = 0; for (let i = 0; i < 8; i++) { const dir = tmp('kf-lock-'); put(path.join(dir, 'server.lock'), stale); const r = spawnSync(process.execPath, ['-e', outer, dir, String(i)], { encoding: 'utf8', timeout: 20000 }); for (const n of [0, 1]) fs.rmSync(`${dir}.said${n}`, { force: true }); assert.match(r.stdout, /^(0*10*)$/, `step ${i}: exactly one gets it: ${r.stdout} ${r.stderr}`); if (r.stdout.length > 1) mixed++; } assert.ok(mixed >= 3, `${mixed} steps`);
  const dir = tmp('kf-lock-'); put(path.join(dir, 'server.lock'), stale); const die = `const fs = require('fs'); fs.renameSync = () => process.kill(process.pid, 'SIGKILL'); require(${at}).take(process.argv[1]);`;
  for (let i = 0; i < 3; i++) assert.equal(spawnSync(process.execPath, ['-e', die, dir]).signal, 'SIGKILL'); const a = lib('datalock').take(dir); assert.equal(a.ok, true); assert.deepEqual(fs.readdirSync(dir), ['server.lock']); a.release(); assert.deepEqual(fs.readdirSync(dir), []);
});
test('P6: a long chat file is rewritten now and then, not at every event, and always whole', () => {
  const { createChatLog } = lib('chatlog');
  const fill = (maxFile) => { const d = tmp('kf-log-'); const log = createChatLog(d, { keep: 10, maxFile }); const f = path.join(d, 'ab12.chat.jsonl'); let rewrites = 0; let ino = null; let most = 0; for (let i = 0; i < 100; i++) { log.append('ab12', { type: 'message', text: 'x'.repeat(300) }); const s = fs.statSync(f); if (ino && s.ino !== ino) rewrites++; ino = s.ino; most = Math.max(most, s.size); } return { rewrites, most, left: createChatLog(d, { keep: 10 }).get('ab12').length }; };
  const roomy = fill(8000); assert.ok(roomy.rewrites > 0 && roomy.rewrites < 15, `${roomy.rewrites} rewrites`); assert.ok(roomy.left >= 10, `${roomy.left} left`);
  const tight = fill(2000); assert.ok(tight.rewrites < 40, `${tight.rewrites} rewrites of a file too small for ten events`); assert.ok(tight.most <= 2000, `P01: ${tight.most} bytes`); assert.ok(tight.left >= 1);
});
test('T9: a reminder doesn\'t offer an approval that a FAIL blocks', () => {
  const { afterTurn } = lib('heartbeat'); const t = { id: 't1', title: 'X', status: 'review', stage: 'reviewer', reviewerId: 'r', stageAt: 1, agentId: 'd', comments: [{ by: 'QA', byId: 'q', verdict: 'fail', text: 'FAIL: broken', at: 1 }] };
  const [x] = afterTurn({ agent: { id: 'r', name: 'R' }, tasks: [t], startedAt: 5 }); assert.match(x.text, /QA posted "FAIL: broken"/); assert.doesNotMatch(x.text, /crew approve/);
});
test('F8: a permission card changes with everything it shows', () => {
  const { permSig } = lib('chatui'); const e = { type: 'permission_request', id: 'p', status: 'open', routedTo: 'captain' }; const s = (x) => JSON.stringify(permSig([{ ...e, ...x }]));
  for (const x of [{ routedTo: 'human' }, { stuck: 'no answer' }, { reasons: ['deletes files'] }, { risk: 'high' }]) assert.notEqual(s(x), s({}));
});
test('T10: QA has one rule about what to post', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills/defaults/test-a-slice/SKILL.md'), 'utf8'); assert.doesNotMatch(skill, /first failure/); assert.match(skill, /Post them all in one FAIL/);
});
test('a pipe in an agent\'s folder can\'t stop the server, whether git or Keelfleet would open it', () => {
  // In a process of its own: without the fix it never ends.
  const repo = makeRepo(); const dir = path.join(repo, '.keelfleet', 'worktrees', 'dev'); lib('git').addWorktree(repo, dir, 'keelfleet/dev', 'main'); commit(repo, 'later.txt', '1\n'); fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'sub', 'x'), '1');
  const ask = (code) => require('child_process').spawnSync(process.execPath, ['-e', `const G=require('${ROOT}/lib/git');const P=require('${ROOT}/lib/plainfile');const d=${JSON.stringify(dir)};(async()=>{const t=Date.now();const r=await (${code});console.log(JSON.stringify([r,Date.now()-t]))})()`], { encoding: 'utf8', timeout: 12000, killSignal: 'SIGKILL', env: { ...process.env, ...GIT_ENV, KEELFLEET_GIT_LOOK_MS: '700' } });
  const answer = (code) => { const r = ask(code); assert.equal(r.status, 0, `${code}: ${r.signal || r.stderr}`); return JSON.parse(r.stdout); };
  for (const f of ['.gitignore', '.gitattributes', 'sub/.gitignore', '.gitmodules']) {
    execFileSync('mkfifo', [path.join(dir, f)]);
    if (f !== '.gitmodules') { const [r, ms] = answer(`(G.tryGit(d,['status','--porcelain']),G.tryGit(d,['status','--porcelain']),G.tryGitRaw(d,['status']),G.tryGitAsync(d,['status']))`); if (f !== '.gitattributes') assert.equal(r.ok, false, f); if (!r.ok) assert.match(r.out, /isn't an ordinary file/); /* git doesn't always need .gitattributes to answer */ assert.ok(ms < 1500, `${f}: it waits once, not every time (${ms} ms)`); }
    const [r] = answer(`G.tryGit(d,['merge','--no-ff','--no-edit','-m','x','main'])`); if (f.endsWith('.gitignore')) assert.ok(r.ok, `${f}: a merge doesn't open it`); else { assert.equal(r.ok, false, f); assert.match(r.out, /isn't an ordinary file/, f); }
    fs.rmSync(path.join(dir, f)); assert.equal(answer(`G.tryGit(d,['status','--porcelain'])`)[0].ok, true, 'fine again once it is gone');
  }
  const pipe = path.join(dir, 'notes.md'); execFileSync('mkfifo', [pipe]); for (const c of [`P.read(d+'/notes.md')`, `P.append(d+'/notes.md','x')`, `P.write(d+'/notes.md','x')`, `P.readLinked(d+'/notes.md')`]) { const r = ask(`(()=>{try{${c};return 1}catch(e){return e.code}})()`); assert.equal(r.status, 0, c); assert.equal(JSON.parse(r.stdout)[0], 'KF_NOT_PLAIN', c); }
});
test('a merge looks at exactly the pipes git would open, wherever they are, and other readers never wait either', async (t) => {
  const net = require('net');
  const repo = makeRepo(); const dir = path.join(repo, '.keelfleet', 'worktrees', 'dev'); const G = lib('git'); git(repo, 'checkout', '-q', '-b', 'mate'); for (const f of ['worktrees/m', 'src/a/b/m']) { put(path.join(repo, f), '1'); git(repo, 'add', f); } git(repo, 'commit', '-q', '-m', 'm'); git(repo, 'checkout', '-q', 'main'); G.addWorktree(repo, dir, 'keelfleet/dev', 'main');
  fs.mkdirSync(path.join(dir, 'node_modules')); for (let i = 0; i < 50100; i++) fs.writeFileSync(path.join(dir, 'node_modules', `f${i}`), '');
  const run = (code) => { const r = require('child_process').spawnSync(process.execPath, ['-e', `const R='${ROOT}/lib/';const G=require(R+'git');const d=${JSON.stringify(dir)};console.log(JSON.stringify(${code}))`], { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', env: { ...process.env, ...GIT_ENV, KEELFLEET_GIT_LOOK_MS: '700' } }); assert.equal(r.status, 0, `${code}: ${r.signal || r.stderr}`); return JSON.parse(r.stdout); };
  const pipe = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync('mkfifo', [f]); return f; };
  for (const at of ['worktrees', 'src/a/b']) { const f = pipe(path.join(dir, at, '.gitattributes')); const r = run(`G.tryGit(d,['merge','--no-ff','--no-edit','-m','x','mate'])`); assert.equal(r.ok, false); assert.match(r.out, /isn't an ordinary file/, at); fs.rmSync(f); }
  pipe(path.join(dir, '.claude', 'settings.json')); assert.equal(run(`require(R+'skillengines').claudePlugins([d],{HOME:d})`), false);
  const info = path.join(repo, '.git', 'info', 'exclude'); fs.rmSync(info, { force: true }); pipe(info); run(`[G.excludeKeelfleetDir(${JSON.stringify(repo)})]`); fs.rmSync(info);
  const keep = fs.readFileSync(path.join(dir, '.git'), 'utf8'); put(path.join(dir, '.git'), `gitdir: ${dir}/fake\n`); pipe(path.join(dir, 'fake', 'HEAD')); assert.notEqual(run(`require(R+'cmdrisk').assessCommand('git commit -m x',{cwd:d,cwdRoot:d,roots:[d],project:d,home:d,sure:true,env:{},branch:'keelfleet/dev',baseBranch:'main'})`).level, 'safe'); put(path.join(dir, '.git'), keep);
  // git's own records, of this worktree and of others: a change would read them.
  const common = path.join(repo, '.git'); for (const f of ['worktrees/dev/MERGE_MSG', 'worktrees/dev/logs/HEAD', 'logs/refs/heads/keelfleet/dev', 'worktrees/dev/gitdir', 'objects/info/alternates']) {
    const at = path.join(common, f); const was = fs.existsSync(at) ? fs.readFileSync(at) : null; fs.rmSync(at, { force: true }); pipe(at);
    for (const [d2, args] of [[dir, ['merge', '--no-ff', '--no-edit', '-m', 'x', 'mate']], [repo, ['worktree', 'prune']]]) { const r = run(`G.tryGit(${JSON.stringify(d2)},${JSON.stringify(args)})`); assert.equal(r.ok, false, `${f}: ${args[0]}`); assert.match(r.out, /isn't an ordinary file|doesn't run git/, f); }
    fs.rmSync(at); if (was) fs.writeFileSync(at, was);
  }
  // Under any name, and through links, which git follows.
  const away = tmp('kf-rules-'); pipe(path.join(away, 'gitdir')); const prune = () => run(`G.tryGit(${JSON.stringify(repo)},['worktree','prune'])`); const merge = () => run(`G.tryGit(d,['merge','--no-ff','--no-edit','-m','x','mate'])`);
  for (const n of ['lfs', 'modules', 'objects']) { const r = path.join(common, 'worktrees', n); fs.mkdirSync(r); pipe(path.join(r, 'gitdir')); assert.match(prune().out, /isn't an ordinary file/, n); fs.rmSync(r, { recursive: true }); }
  fs.symlinkSync(away, path.join(common, 'worktrees', 'zz')); assert.match(prune().out, /isn't an ordinary file/, 'a linked record'); fs.rmSync(path.join(common, 'worktrees', 'zz'));
  for (const f of ['MERGE_MSG', 'logs/HEAD']) { const at = path.join(common, 'worktrees', 'dev', f); const was = fs.existsSync(at) ? fs.readFileSync(at) : null; fs.rmSync(at, { force: true }); fs.symlinkSync(path.join(away, 'gitdir'), at); assert.match(merge().out, /isn't an ordinary file/, `${f} links to a pipe`); fs.rmSync(at); if (was) fs.writeFileSync(at, was); }
  fs.symlinkSync(common, path.join(common, 'loop')); assert.deepEqual(require('../lib/plainfile').pipesInRecords(common), [], 'links in a circle end'); fs.rmSync(path.join(common, 'loop')); assert.equal(require('../lib/plainfile').pipesInRecords(common, 5), null, 'too much to tell is not the same as none');
  // What git itself or you may have there: its file watcher's socket, and a hook that is switched off. A device that never ends is refused.
  const why = noSockets(); if (why) t.diagnostic(`without git's own socket: ${why}`); const socket = why ? null : net.createServer(); if (socket) { const here = process.cwd(); process.chdir(common); await new Promise((r, no) => { socket.once('error', no); socket.listen('fsmonitor--daemon.ipc', r); }); process.chdir(here); } fs.mkdirSync(path.join(common, 'hooks'), { recursive: true }); const hook = path.join(common, 'hooks', 'pre-commit'); fs.rmSync(hook, { force: true }); fs.symlinkSync('/dev/null', hook);
  try { assert.ok(prune().ok, 'a socket and a link to /dev/null are fine'); } finally { if (socket) await new Promise((r) => socket.close(r)); } const msg = path.join(common, 'worktrees', 'dev', 'MERGE_MSG'); fs.rmSync(msg, { force: true }); fs.symlinkSync('/dev/zero', msg); assert.match(merge().out, /isn't an ordinary file/); fs.rmSync(msg);
  assert.ok(merge().ok, 'without pipes it merges');
  // Pipes that come and go don't cost the full wait again and again.
  const spin = run(`(()=>{const l=[];for(let i=0;i<3;i++){const f=d+'/g'+i;require('fs').mkdirSync(f);require('child_process').execFileSync('mkfifo',[f+'/.gitignore']);const t=Date.now();G.tryGit(d,['status']);l.push(Date.now()-t);require('fs').rmSync(f,{recursive:true});G.tryGit(d,['status'])}return l})()`); assert.ok(spin[2] < 300, spin.join());
});
test('making a worktree may take long, and a half-made one is never used', () => {
  const make = (smudge) => { const repo = makeRepo(); put(path.join(repo, '.gitattributes'), '*.big filter=slow\n'); for (let i = 0; i < 3; i++) put(path.join(repo, `f${i}.big`), `x${i}`); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'b'); git(repo, 'config', 'filter.slow.smudge', smudge); git(repo, 'config', 'filter.slow.required', 'true'); git(repo, 'config', 'filter.slow.clean', 'cat'); return repo; };
  const add = (repo) => { const dir = path.join(repo, '.keelfleet', 'worktrees', 'dev'); const r = require('child_process').spawnSync(process.execPath, ['-e', `const G=require('${ROOT}/lib/git');try{G.addWorktree(${JSON.stringify(repo)},${JSON.stringify(dir)},'keelfleet/dev','main');console.log('made')}catch(e){console.log('failed');console.error(e.message)}`], { encoding: 'utf8', timeout: 30000, env: { ...process.env, ...GIT_ENV, KEELFLEET_GIT_PROGRAMS: 'on', KEELFLEET_GIT_LOOK_MS: '500' } }); return [r.stdout.trim(), fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /big$/.test(f)).length : 0, dir]; };
  const slow = make('sleep 0.4; cat'); assert.deepEqual(add(slow).slice(0, 2), ['made', 3], 'longer than a look may take');
  const bad = make('exit 1'); assert.deepEqual(add(bad).slice(0, 2), ['failed', 0]); git(bad, 'config', 'filter.slow.smudge', 'cat'); const [said, n, dir] = add(bad); assert.deepEqual([said, n], ['made', 3], 'the next start makes it whole'); assert.equal(git(dir, 'status', '--porcelain'), '');
  const hook = makeRepo(); put(path.join(hook, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\nexit 1\n'); fs.chmodSync(path.join(hook, '.git', 'hooks', 'post-checkout'), 0o755); assert.equal(add(hook)[0], 'made', 'only your own hook failed, and every file is there');
});
test('Keelfleet never follows a link an agent left in place of a file', () => {
  const P = lib('plainfile'); const root = tmp('kf-plain-'); const away = tmp('kf-away-'); const secret = path.join(away, 'secret.txt'); fs.writeFileSync(secret, 'SECRET5'); const kf = path.join(root, '.keelfleet'); fs.mkdirSync(kf);
  const f = path.join(kf, 'memory.md'); fs.symlinkSync(secret, f); for (const go of [() => P.read(f, root), () => P.append(f, 'x', root), () => P.write(f, 'x', root)]) assert.throws(go, /isn't an ordinary file/); assert.equal(fs.readFileSync(secret, 'utf8'), 'SECRET5');
  fs.symlinkSync(away, path.join(kf, 'agents')); assert.throws(() => P.read(path.join(kf, 'agents', 'secret.txt'), root), /isn't an ordinary file/); assert.throws(() => P.write(path.join(kf, 'agents', 'new.md'), 'x', root)); assert.ok(!fs.existsSync(path.join(away, 'new.md')));
  fs.rmSync(f); P.write(f, 'long text', root); P.write(f, 'short', root); P.append(f, '!', root); assert.equal(P.read(f, root), 'short!');
  // A hard link, and folders that are swapped for links while a file is opened.
  const hard = path.join(kf, 'hard.md'); fs.linkSync(secret, hard); for (const go of [() => P.read(hard, root), () => P.append(hard, 'x', root), () => P.write(hard, 'x', root)]) assert.throws(go, /isn't an ordinary file/); assert.equal(fs.readFileSync(secret, 'utf8'), 'SECRET5');
  fs.mkdirSync(path.join(kf, 'real')); put(path.join(kf, 'real', 'secret.txt'), 'inside'); const swap = path.join(kf, 'swap'); fs.symlinkSync(path.join(kf, 'real'), swap);
  const child = require('child_process').spawn(process.execPath, ['-e', `const fs=require('fs');const k=${JSON.stringify(kf)};for(;;)for(const t of [${JSON.stringify(away)},k+'/real']){try{fs.symlinkSync(t,k+'/t');fs.renameSync(k+'/t',k+'/swap')}catch{}}`]); const seen = new Set(); try { for (const end = Date.now() + 1500; Date.now() < end;) { try { seen.add(P.read(path.join(swap, 'secret.txt'), root)); } catch { /* refused */ } } } finally { child.kill(); } assert.ok(!seen.has('SECRET5'), 'the file elsewhere is never read');
  // What Keelfleet deletes or writes as a whole folder: no link on the way either.
  const repo = makeRepo(); const out = tmp('kf-out-'); put(path.join(out, 'demo', 'mine'), 'x'); fs.mkdirSync(path.join(repo, '.keelfleet')); const at = path.join(repo, '.keelfleet', 'tmp'); fs.symlinkSync(out, at); assert.throws(() => lib('demo').prepare(repo, at, 'main'), /is a link/); assert.ok(fs.existsSync(path.join(out, 'demo', 'mine')), 'nothing elsewhere is deleted');
  assert.throws(() => lib('skills').place(path.join(at, 'dev'), 'skills', [{ name: 'abc', version: '1', files: [{ path: 'SKILL.md', data: 'eA==' }] }], [], repo), /linked folder/); assert.ok(!fs.existsSync(path.join(out, 'dev')));
});
test('one read of --help at a time, and a failed one is not kept', async () => {
  const E = lib('engines'); const d = tmp('kf-help-'); const bin = path.join(d, 'cli'); const off = path.join(d, 'off'); const runs = path.join(d, 'runs'); fs.writeFileSync(bin, `#!/bin/sh\necho x >> ${runs}\n[ -e ${off} ] && exit 1\necho "--settings"\n`, { mode: 0o755 }); fs.writeFileSync(off, '');
  const n = () => fs.readFileSync(runs, 'utf8').split('x').length - 1; assert.deepEqual(await Promise.all([E.warmHelp(bin), E.warmHelp(bin)]), ['', '']); assert.equal(n(), 1, 'shared'); assert.equal(E.helpCached(bin), null); assert.equal(E.helpOf(bin), ''); assert.equal(n(), 1, 'and it does not block the server to try again');
  fs.rmSync(off); assert.match(await E.warmHelp(bin), /--settings/); fs.writeFileSync(off, ''); assert.match(await E.warmHelp(bin), /--settings/, 'a good one is kept'); assert.match(E.helpOf(bin), /--settings/);
  const claude = { ...E.loadEngines(d).claude, cliHelp: '' }; const ctx = { keelfleetDir: '/k', dataDir: '/d', roleKey: 'developer', settings: '{"hooks":{}}', guarded: true }; for (const mode of ['terminal', 'chat']) assert.throws(() => E.commandFor(claude, { mode, ctx }), /can't start Claude Code safely/, mode);
});
test('P6: a chat log leaves no half-written copy behind, and keeps its own permissions', () => {
  const { createChatLog } = lib('chatlog'); const d = tmp('kf-log-'); const f = path.join(d, 'ab12.chat.jsonl'); fs.writeFileSync(`${f}.tmp`, 'old', { mode: 0o644 }); const log = createChatLog(d, { keep: 5, maxFile: 300 });
  for (let i = 0; i < 20; i++) log.append('ab12', { text: `message ${i}` }); assert.equal(fs.statSync(f).mode & 0o777, 0o600); fs.writeFileSync(`${f}.tmp`, 'half'); log.forget('ab12'); assert.deepEqual(fs.readdirSync(d), []);
});
