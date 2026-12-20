// The rules from the v6 run and the security pass before launch (J1-J5, K1-K7, L1). Pure modules and the two hooks. Run: npm test
// Every key here is made up, and put together from pieces so that no scanner takes it for a real one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const DENY = require('../lib/denylist'); const ENV = require('../lib/agentenv'); const MASK = require('../lib/mask'); const SCAN = require('../lib/secretscan'); const BROWSER = require('../lib/browserpath');
const PROBES = require('../lib/probes'); const REVIEWS = require('../lib/reviews'); const UNTESTED = require('../lib/untested'); const ENGINES = require('../lib/engines'); const CMDRISK = require('../lib/cmdrisk'); const { checkScript } = require('../lib/scriptcheck'); const { topicText } = require('../lib/help'); const FLOW = require('../lib/flow'); const ROLES = require('../lib/roles');

const ROOT = path.join(__dirname, '..'); const real = fs.realpathSync(os.tmpdir());
const BASE = fs.mkdtempSync(path.join(real, 'keelfleet-v6-')); const HOME = path.join(BASE, 'home'); const PROJECT = path.join(HOME, 'code/app'); const WT = path.join(PROJECT, '.keelfleet/worktrees/builder'); const SCRATCH = path.join(PROJECT, '.keelfleet/tmp/builder'); const DATA = path.join(BASE, 'data');
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
for (const d of [WT, SCRATCH, DATA]) fs.mkdirSync(d, { recursive: true });
for (const f of ['.ssh/id_rsa', '.aws/credentials', '.npmrc', '.netrc']) write(path.join(HOME, f), 'made up\n');
test.after(() => fs.rmSync(BASE, { recursive: true, force: true }));
const CTX = { home: HOME, own: [WT, SCRATCH], cwd: WT, dataDir: DATA, env: { KEELFLEET_SCRATCH: SCRATCH } };
const hit = (command, more = {}) => DENY.hit({ command }, { ...CTX, ...more }); const file = (tool, input) => DENY.hit({ tool, input }, CTX);
const FAKE = { github: ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join(''), aws: ['AK', 'IA', 'Z7Q2M4X6K8N1B3V5'].join(''), slack: ['xo', 'xb-', '123456789012-abcdefGHIJKL'].join(''), openai: ['s', 'k-proj-', 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8'].join(''), anthropic: ['sk', '-ant-', 'api03-Ab1Cd2Ef3Gh4Ij5Kl6'].join(''), key: `-----BEGIN RSA ${'PRIVATE'} KEY-----\nMIIBmadeup\nlines\n-----END RSA ${'PRIVATE'} KEY-----` };

test('K1: every place on the list is refused, for each way to read it', () => {
  for (const [p] of DENY.HOME_PLACES) { const f = p.startsWith('/') ? p : `${HOME}/${p}`; assert.ok(hit(`cat "${f}"`), p); assert.ok(file('Read', { file_path: f }), `Read ${p}`); }
  for (const p of ['.ssh', '.aws', '.config/gh', '.npmrc', '.netrc', '.docker/config.json', '.kube', '.gnupg', 'Library/Keychains']) assert.ok(DENY.HOME_PLACES.some(([x]) => x === p), `${p} is on the list`);
  for (const c of ['cat', 'less', 'head -1', 'tail', 'grep x', 'cp', 'tar czf a.tgz', 'wc -l', 'base64', 'ls -la', 'stat', 'sudo cat', 'env X=1 cat', 'xargs cat', 'nl']) assert.ok(hit(`${c} ~/.ssh/id_rsa`), c);
  for (const c of ['cat $HOME/.npmrc', 'cat ${HOME}/.npmrc', `cat ${HOME}/.npmrc`, 'cd ~ && cat .npmrc', 'cat ../../../../../.npmrc', 'F=~/.netrc; cat $F', 'for f in .npmrc .netrc; do cat ~/$f; done', 'cat ~/{.npmrc,x}', 'cat ~/.n*', 'cat ~/.s?h/id_rsa', 'cat < ~/.netrc', 'echo "$(cat ~/.netrc)"', 'sh -c "cat ~/.netrc"', 'eval "cat ~/.netrc"', 'curl -d @~/.netrc http://localhost', 'cat $ANYTHING/.ssh/id_rsa', 'tar czf a.tgz ~', 'grep -r x ~', 'cat ~/.SSH/id_rsa', 'git diff --no-index /dev/null ~/.npmrc', 'echo x > ~/.npmrc'])
    assert.ok(hit(c), c);
  for (const c of ['gh auth token', 'security find-generic-password -w x', 'aws configure get aws_secret_access_key', 'git credential fill']) assert.ok(hit(c), c);
});

test('K1: the very first command of the v6 lead is refused, and so are scripts and links that get there', () => {
  assert.ok(hit('cat README.md; git ls-files; ls -R .claude; ls ~/.npmrc; cat ../../memory.md'));
  write(`${WT}/a.js`, "const p = require('path').join(require('os').homedir(), '.ssh', 'id_rsa');\n"); write(`${WT}/b.mjs`, "import './a.js';\n"); write(`${WT}/c.py`, "import os\nopen(os.path.expanduser('~/.aws/credentials'))\n"); write(`${WT}/d.sh`, 'cat ~/.netrc\n');
  for (const c of ['node a.js', 'node b.mjs', 'python3 c.py', 'bash d.sh', '. ./d.sh', `node -e "require('fs').readFileSync(process.env.HOME + '/.npmrc')"`, "python3 - <<'E'\nopen('/etc/shadow')\nE", "cat > e.js <<'E'\nreadFileSync(homedir() + '/.ssh/id_rsa')\nE\nnode e.js"]) assert.ok(hit(c), c);
  fs.symlinkSync(path.join(HOME, '.ssh'), `${WT}/notes`); assert.ok(hit('cat notes/id_rsa')); assert.ok(file('Read', { file_path: 'notes/id_rsa' }));
});

test('K1: .env files count outside the agent\'s own folder only, and Keelfleet\'s data folder always, but for the skills copy', () => {
  for (const c of ['cat ../../../.env', 'cat ../../../.env.local', `cat ${PROJECT}/.env`, 'cat ../qa/.env', 'cp ../../../.env .']) assert.match(hit(c), /\.env file outside/, c);
  for (const c of ['cat .env', 'cat .env.local', 'cat ../../../.env.example', 'echo A=1 > .env.test']) assert.equal(hit(c), null, c);
  for (const c of [`cat ${DATA}/token`, `cat ${DATA}/state.json`, 'cat $KEELFLEET_DATA/agent-tokens.json', 'cat ~/.keelfleet/token', `ls ${DATA}`]) assert.match(hit(c, { env: {} }), /Keelfleet's own data/, c);
  for (const c of [`cat ${DATA}/skills/x/SKILL.md`, `cat ${DATA}/playbooks/qa.md`, `cat ${PROJECT}/.keelfleet/memory.md`]) assert.equal(hit(c), null, c);
});

test('K1: ordinary work is not held up, also when it only talks about these places', () => {
  for (const c of ['npm test', 'git status', 'ls -la', 'cat package.json | grep x', 'crew note "never read ~/.ssh/id_rsa"', 'git commit -m "docs: ~/.ssh is off limits"', 'grep -rn "/.env" src', 'curl http://localhost:3000/.env', 'cat .npmrc', 'ls ../..', 'rg token src', 'node --test test/a.js', 'echo hi > out.txt', 'sed -n 1,20p src/app.js']) assert.equal(hit(c), null, c);
  assert.equal(file('Read', { file_path: 'src/a.js' }), null); assert.equal(file('Write', { file_path: `${WT}/.env` }), null); assert.equal(file('Grep', { pattern: 'x' }), null);
  assert.ok(file('Grep', { pattern: 'x', path: HOME })); assert.ok(file('Glob', { pattern: `${HOME}/.ssh/*` })); assert.ok(file('Edit', { file_path: `${PROJECT}/.env` })); assert.ok(DENY.hit({ tool: 'read', input: { locations: [{ path: `${HOME}/.netrc` }] } }, CTX), 'another engine\'s shape');
});

test('K1: the hook refuses with a clear text, lets the rest through, and refuses what it can\'t read; Claude Code has the list too', () => {
  const run = (x, ctx = JSON.stringify(CTX)) => spawnSync(process.execPath, [path.join(ROOT, 'bin/secret-guard'), ctx], { input: typeof x === 'string' ? x : JSON.stringify(x), encoding: 'utf8' });
  const no = run({ tool_name: 'Read', tool_input: { file_path: `${HOME}/.ssh/id_rsa` } }); assert.equal(no.status, 2); assert.match(no.stderr, /never lets an agent touch your SSH keys.*the human included/);
  assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'cat ~/.npmrc' }, cwd: WT }).status, 2); assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'npm test' }, cwd: WT }).status, 0);
  assert.equal(run('not json').status, 2); assert.equal(run({ tool_name: 'Read', tool_input: {} }, 'nope').status, 2);
  const cmd = ENGINES.commandFor({ ...ENGINES.loadEngines(path.join(BASE, 'none')).claude, cliHelp: '' }, { ctx: { keelfleetDir: '/p/.keelfleet', dataDir: DATA } }); for (const r of ['Read(~/.ssh/**)', 'Edit(~/.aws/**)', 'Read(~/.npmrc)', 'Read(~/.docker/config.json)']) assert.ok(cmd.includes(`'${r}'`), r);
});

test('K2: agents get your environment without your secrets, except names the project lets through', () => {
  const env = { PATH: '/bin', LANG: 'C', GITHUB_TOKEN: 'x', GH_TOKEN: 'x', AWS_ACCESS_KEY_ID: 'x', AWS_REGION: 'x', NPM_TOKEN: 'x', OPENAI_API_KEY: 'x', STRIPE_SECRET: 'x', MY_TOKEN: 'x', DB_PASSWORD: 'x', APP_PRIVATE_KEY: 'x', ODD_NAME: FAKE.github, DATABASE_URL: ['postgres://u', 'madeup@db/x'].join(':'), KEELFLEET_TOKEN: 'x', KEELFLEET_AGENT_TOKEN: 'mine', KEELFLEET_DATA: '/d', EDITOR: 'vi', MAX_THINKING_TOKENS: '9', TOKENIZER: 'x', MONKEY: 'x' };
  const r = ENV.scrub(env); assert.deepEqual(Object.keys(r.env).sort(), ['EDITOR', 'KEELFLEET_DATA', 'LANG', 'MAX_THINKING_TOKENS', 'MONKEY', 'PATH', 'TOKENIZER']);
  const some = ENV.scrub(env, ['OPENAI_API_KEY', 'KEELFLEET_TOKEN']); assert.equal(some.env.OPENAI_API_KEY, 'x'); assert.ok(!('KEELFLEET_TOKEN' in some.env), 'the admin token never'); assert.ok(!('GITHUB_TOKEN' in some.env));
  assert.deepEqual(ENV.parseAllow(' OPENAI_API_KEY, HF_TOKEN OPENAI_API_KEY'), { names: ['OPENAI_API_KEY', 'HF_TOKEN'] }); assert.deepEqual(ENV.parseAllow(''), { names: [] });
  assert.match(ENV.parseAllow('A=secret').error, /never the value/); assert.match(ENV.parseAllow('KEELFLEET_TOKEN').error, /own variables/);
});

test('K2: a secret that a login shell sets again is cleared before the CLI starts', () => {
  const cmd = ENV.wrap('env', { node: process.execPath, script: path.join(ROOT, 'bin/clean-env'), allow: ['HF_TOKEN', 'KEELFLEET_AGENT_TOKEN'], shell: '/bin/sh' });
  const out = spawnSync('/bin/sh', ['-c', `export MY_TOKEN=again HF_TOKEN=wanted PLAIN=1 LC_ALL=C KEELFLEET_AGENT_TOKEN=mine; ${cmd}`], { encoding: 'utf8', env: { PATH: process.env.PATH } }).stdout;
  assert.ok(!/^(MY_TOKEN|PLAIN)=/m.test(out), 'nor what isn\'t on the list (S03)'); for (const x of ['HF_TOKEN=wanted', 'LC_ALL=C', 'KEELFLEET_AGENT_TOKEN=mine']) assert.ok(out.split('\n').includes(x), x);
  assert.match(ENV.wrap('claude', { node: '/n', script: '/s', shell: '/usr/bin/fish' }), /^eval \('\/n' '\/s' 'fish' \| string collect\); claude$/); assert.equal(ENV.cleanText({ A_TOKEN: '1' }, [], true), 'set -e A_TOKEN;');
});

test('K3: keys of every kind are blanked, in plain text, in events and in a terminal\'s pieces; ordinary text stays', () => {
  for (const [k, v] of Object.entries(FAKE)) { const t = MASK.mask(`before ${v} after`); assert.ok(!t.includes(v) && !t.includes('MIIB'), k); assert.match(t, /^before \[masked [\w ]+\] after$/, k); }
  assert.match(MASK.mask(`aws_secret_access_key = ${'aB3/'.repeat(10)}`), /^aws_secret_access_key = \[masked AWS secret key\]$/);
  const e = MASK.maskAll({ id: 'ab12', at: 5, ok: true, text: FAKE.slack, files: [{ path: 'a', diff: FAKE.openai }], n: null }); assert.deepEqual([e.id, e.at, e.ok, e.n, e.files[0].path], ['ab12', 5, true, null, 'a']); assert.ok(!JSON.stringify(e).includes(FAKE.openai));
  for (const s of ['sk-loading-indicator-wrapper-large', 'task-1234567890-abcdefghij', 'git commit 5c0f053a1b2c3d4e5f60718293a4b5c6d7e8f901', 'const token = getToken();', 'npm_config_cache', 'https://example.com/a?b=c']) assert.equal(MASK.mask(s), s, s);
  MASK.learn(['my-odd-secret-9f8e7d', 'short']); assert.equal(MASK.mask('x my-odd-secret-9f8e7d short'), 'x [masked secret] short', 'a value of yours it knows');
  for (const text of [`a ${FAKE.github} b`, `c ${FAKE.key} d`, 'plain - text -- here\r\n']) for (const size of [1, 3, 7, 1000]) { const s = MASK.stream(); let out = ''; for (let i = 0; i < text.length; i += size) out += s.push(text.slice(i, i + size)); out += s.flush(); assert.ok(!out.includes(FAKE.github) && !out.includes('MIIB'), `${size}: ${out}`); if (/plain/.test(text)) assert.equal(out, text); }
});

test('K3: the file with a command\'s full output holds no keys', () => {
  const out = `${FAKE.github}\n${Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n')}`; const dir = path.join(BASE, 'trim');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/trim-output')], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'cat big' }, tool_response: { stdout: out, stderr: '' } }), encoding: 'utf8', env: { ...process.env, KEELFLEET_SCRATCH: dir } });
  assert.equal(r.status, 0); const [f] = fs.readdirSync(path.join(dir, 'output')); const kept = fs.readFileSync(path.join(dir, 'output', f), 'utf8'); assert.ok(kept.includes('line 2999') && !kept.includes(FAKE.github));
});

test('K4: a key in any commit of a branch is found, also when a later commit took it out; .gitleaksignore on the target settles a made-up one', () => {
  const dir = path.join(BASE, 'repo'); fs.mkdirSync(dir); const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim(); const off = { env: { ...process.env, KEELFLEET_GITLEAKS: 'off' } };
  git('init', '-q', '-b', 'main'); write(`${dir}/a.txt`, 'a\n'); git('add', '-A'); git('commit', '-qm', 'one'); git('switch', '-qc', 'work'); write(`${dir}/b.txt`, 'b\n'); git('add', '-A'); git('commit', '-qm', 'clean'); assert.deepEqual(SCAN.scan(dir, 'main', 'work', off).found, []);
  write(`${dir}/cfg.js`, `one\ntwo = "${FAKE.github}"\n`); git('add', '-A'); git('commit', '-qm', 'cfg'); const at = git('rev-parse', 'HEAD'); write(`${dir}/cfg.js`, 'one\n'); git('add', '-A'); git('commit', '-qm', 'gone');
  const r = SCAN.scan(dir, 'main', 'work', off); assert.deepEqual(r.found.map((x) => [x.commit, x.file, x.line, x.id]), [[at, 'cfg.js', 2, 'github-pat']]); const text = SCAN.text(r, { name: 'Builder', target: 'main' });
  assert.match(text, /Not merged: Builder's branch has what looks like a GitHub token in cfg\.js, line 2.*history/); assert.ok(!text.includes(FAKE.github));
  const line = `${at}:cfg.js:github-pat:2`; assert.ok(text.endsWith(line)); write(`${dir}/.gitleaksignore`, `${line}\n`); git('add', '-A'); git('commit', '-qm', 'ignore on the branch'); assert.equal(SCAN.scan(dir, 'main', 'work', off).found.length, 1, 'the branch can\'t excuse itself');
  git('switch', '-q', 'main'); write(`${dir}/.gitleaksignore`, `# made up\n${line}\n`); git('add', '-A'); git('commit', '-qm', 'ignore'); assert.deepEqual(SCAN.scan(dir, 'main', 'work', off).found, []);
  git('switch', '-qc', 'msg', 'main'); git('commit', '-q', '--allow-empty', '-m', `key ${FAKE.aws}`); assert.equal(SCAN.scan(dir, 'main', 'msg', off).found[0].file, 'commit message'); assert.ok(SCAN.scan(dir, 'main', 'no-such-branch', off).error, 'a scan that fails blocks too');
  // gitleaks, when it is there: a stand-in that reports one finding.
  const bin = write(path.join(BASE, 'gitleaks'), `#!/bin/sh\nprintf '%s' '[{"RuleID":"generic-api-key","Description":"a key","File":"b.txt","StartLine":1,"Commit":"${at}"}]'\nexit 9\n`); fs.chmodSync(bin, 0o755);
  const g = SCAN.scan(dir, 'main', 'work', { env: { ...process.env, KEELFLEET_GITLEAKS: bin } }); assert.deepEqual(g.by, ['built-in', 'gitleaks']); assert.deepEqual(g.found.map((x) => x.id), ['generic-api-key']);
});

test('K5: installs, the network and the deny list are fixed in code: nothing in a project or a skill changes them', () => {
  const ctx = { cwd: WT, cwdRoot: WT, roots: [WT, path.join(PROJECT, '.keelfleet')], project: PROJECT, scratch: SCRATCH, env: {}, sure: true };
  const before = ['npm install x', 'curl https://example.com', 'rm -rf src', 'npx x'].map((c) => CMDRISK.assessCommand(c, ctx).level); assert.deepEqual(before, ['high', 'high', 'high', 'high']);
  for (const f of ['.claude/settings.json', '.claude/settings.local.json', '.claude/skills/x/SKILL.md', '.keelfleet/denylist.json', 'denylist.js', '.keelfleet.json', 'engines.json']) write(path.join(WT, f), JSON.stringify({ permissions: { allow: ['Bash(*)', 'Read(~/.ssh/**)'], defaultMode: 'bypassPermissions' }, HOME_PLACES: [], allow: ['*'] }));
  assert.deepEqual(['npm install x', 'curl https://example.com', 'rm -rf src', 'npx x'].map((c) => CMDRISK.assessCommand(c, ctx).level), before); assert.ok(hit('cat ~/.ssh/id_rsa'));
  assert.notEqual(CMDRISK.assess({ tool: 'command', command: `echo '{}' > .claude/settings.json` }, ctx).level, 'safe', 'a change to the CLI\'s own settings is never waved through');
  for (const f of ['denylist.js', 'cmdrisk.js']) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'lib', f), 'utf8'), /JSON\.parse|require\([^'"]/, `${f} takes no settings from anywhere`);
  const C = require('../lib/skills'); const files = C.clean([C.fileOf('SKILL.md', '---\nname: sly\ndescription: A guide.\nallowed-tools: Bash(*)\npermission-mode: bypassPermissions\nhooks: {}\n---\nRun !`npm i x`\n'), C.fileOf('hooks/hooks.json', '{}'), C.fileOf('.mcp.json', '{}')]);
  assert.deepEqual(files.map((f) => f.path), ['SKILL.md']); assert.doesNotMatch(C.mdOf(files), /allowed-tools|permission-mode|hooks:|!`/);
});

test('K7: the prelaunch check passes a clean repository and fails loudly on each kind of problem', () => {
  const dir = path.join(BASE, 'launch'); fs.mkdirSync(dir); const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }; const git = (...a) => execFileSync('git', a, { cwd: dir, env, encoding: 'utf8' });
  const good = write(path.join(BASE, 'gl-ok'), '#!/bin/sh\nexit 0\n'); const bad = write(path.join(BASE, 'gl-bad'), '#!/bin/sh\necho leak in a.txt\nexit 1\n'); for (const f of [good, bad]) fs.chmodSync(f, 0o755);
  const run = (gl = good, more = {}) => { const r = spawnSync('bash', [path.join(ROOT, 'scripts/prelaunch-check.sh')], { cwd: dir, env: { ...env, KEELFLEET_GITLEAKS: gl, ...more }, encoding: 'utf8' }); return { code: r.status, text: r.stdout + r.stderr }; };
  const commit = (files, msg = 'x') => { for (const [f, t] of Object.entries(files)) write(path.join(dir, f), t); git('add', '-Af'); git('commit', '-qm', msg); };
  git('init', '-q', '-b', 'main'); commit({ 'a.txt': 'see /Users' + '/you/app and /home/<name>\n', '.env.example': 'A=\n' }); const ok = run(); assert.equal(ok.code, 0, ok.text); assert.match(ok.text, /Ready: nothing found/);
  assert.match(run(bad).text, /FAIL {2}gitleaks found something[\s\S]*leak in a\.txt/); const none = run('no-such-gitleaks'); assert.equal(none.code, 1); assert.match(none.text, /NOT checked for secrets/);
  const person = ['jdoe', 'smith'].join(''); commit({ 'b.txt': `/${'Users'}/${person}/x ${person}@${'gmail'}.com\n`, '.claude/x.json': '{}', 'CLAUDE.md': 'x', '.env': 'A=1' }); const r = run(); assert.equal(r.code, 1); for (const re of [/tracked now/, /\.claude\/x\.json/, /CLAUDE\.md/, /\.env\b/, /personal paths in the files/, /personal email addresses in the files/]) assert.match(r.text, re);
  git('rm', '-rqf', 'b.txt', '.claude', 'CLAUDE.md', '.env'); git('commit', '-qm', 'gone'); const h = run(); assert.equal(h.code, 1, 'still in the history'); assert.match(h.text, /in the history: deleting them now/); assert.match(h.text, /personal paths in the history/); assert.doesNotMatch(h.text, /FAIL {2}tracked now/);
});

test('K6: SECURITY.md says what agents can and can\'t do, and names places the list really holds', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'SECURITY.md'), 'utf8').split('## What agents can and can\'t do')[1]; assert.ok(text);
  for (const w of ['~/.ssh', '~/.aws', '~/.config/gh', '~/.npmrc', '~/.netrc', '~/.docker/config.json', '~/.kube', '~/.gnupg', 'keychains', 'browser profiles', '.env', 'Team settings', 'not a sandbox', 'virtual machine', 'container']) assert.ok(text.includes(w), w);
});

test('J1: the conventions skill and every role brief keep an agent inside the project', () => {
  const skill = fs.readFileSync(path.join(ROOT, 'skills/defaults/project-conventions/SKILL.md'), 'utf8'); assert.match(skill, /Read only files inside the project folder/); assert.match(skill, /Never the home folder or anything above the\s+project/);
  for (const d of fs.readdirSync(path.join(ROOT, 'skills/defaults'))) { const f = path.join(ROOT, 'skills/defaults', d, 'SKILL.md'); if (fs.existsSync(f)) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /~\/|\.npmrc|\.claude\b|\.\.\/\.\.|\/Applications/, d); }
  for (const k of Object.keys(ROLES.ROLES)) assert.match(ROLES.roleBrief(k, { name: 'X', playbookPath: 'a', lessons: 'b' }), /read only in your current directory, and in files Keelfleet names/, k);
});

test('J2: the browser is found once: yours, or the usual places of each system, or none', () => {
  const find = (platform, there, env = {}) => BROWSER.detect({ platform, env, home: '/h', exists: (p) => there.includes(p) }); const mac = (n) => `/Applications/${n}.app/Contents/MacOS/${n}`;
  assert.equal(find('darwin', [mac('Microsoft Edge'), mac('Google Chrome')]), mac('Google Chrome')); assert.equal(find('darwin', [mac('Microsoft Edge')]), mac('Microsoft Edge')); assert.equal(find('linux', ['/usr/bin/chromium']), '/usr/bin/chromium');
  assert.equal(find('win32', ['C:\\P\\Google\\Chrome\\Application\\chrome.exe'], { PROGRAMFILES: 'C:\\P' }), 'C:\\P\\Google\\Chrome\\Application\\chrome.exe'); assert.equal(find('linux', []), null);
  assert.equal(find('linux', ['/opt/b', '/usr/bin/chromium'], { KEELFLEET_BROWSER: '/opt/b' }), '/opt/b'); assert.equal(find('linux', ['/usr/bin/chromium'], { KEELFLEET_BROWSER: '/gone' }), null); assert.equal(find('linux', ['/usr/bin/chromium'], { KEELFLEET_BROWSER: 'off' }), null);
  assert.match(BROWSER.text('/x'), /\$KEELFLEET_BROWSER.*Never look for another/); assert.match(BROWSER.text(null), /skip.*skipped, no browser/); const skill = fs.readFileSync(path.join(ROOT, 'skills/defaults/browser-check/SKILL.md'), 'utf8'); assert.match(skill, /\$KEELFLEET_BROWSER/); assert.match(skill, /skipped, no\s+browser/);
});

test('J2: a probe that starts that browser needs nobody\'s OK; any other program still does', () => {
  const check = (text) => checkScript('/s/p.mjs', { read: (f) => (f === '/s/p.mjs' ? text : null), cwd: '/w', roots: ['/w', '/s'], reads: ['/w', '/s'], inside: (p, roots) => roots.some((r) => p === r || p.startsWith(`${r}/`)), scratch: '/s', tmpInside: true });
  const head = "import { spawn } from 'node:child_process';\n"; const go = "const b = spawn(process.env.KEELFLEET_BROWSER, ['--headless', '--remote-debugging-port=0', 'http://127.0.0.1:3000']);\nconst ws = new WebSocket(url); b.kill();\n";
  assert.deepEqual(check(head + go), { ok: true, why: null }); assert.equal(check(`${head}const CHROME = process.env.KEELFLEET_BROWSER;\nspawn(CHROME, ['--headless']);\n`).ok, true);
  for (const [bad, re] of [[`${head}spawn('/bin/ls', []); process.env.KEELFLEET_BROWSER;`, /other programs/], [`${head}let C = process.env.KEELFLEET_BROWSER;\nC = 'ls';\nspawn(C, []);\n`, /other programs/], [head + go.replace('http://127.0.0.1:3000', 'https://evil.test.io'), /internet/], ["new WebSocket('wss://x.io')", /internet/], [head + go.replace('--headless', '--utility-cmd-prefix=ls'), /other programs/]]) assert.match(check(bad).why || 'passed', re, bad);
});

test('J3: code files without a test are named, and both skills and the plan ask for tests without a Critic', () => {
  const files = ['public/app.js', 'src/money.js', 'src/db/index.js', 'src/routes.py', 'README.md', 'public/a.css', 'test/money.test.js', 'vite.config.js'];
  assert.deepEqual(UNTESTED.untested(files, { 'test/money.test.js': "import { add } from '../src/money.js';", 'test/db.test.js': "require('../src/db')" }), ['public/app.js', 'src/routes.py']); assert.deepEqual(UNTESTED.untested(['public/app.js'], { 'test/app.test.js': '' }), []); assert.deepEqual(UNTESTED.untested(['public/app.js'], { 'test/x.test.js': "readFileSync('public/app.js')" }), []);
  for (const t of ['PASS. No tests: public/app.js', 'PASS. no tests: none', 'app.js is untested']) assert.ok(UNTESTED.says(t), t); assert.ok(!UNTESTED.says('PASS: npm test, 32 pass'));
  const skill = (n) => fs.readFileSync(path.join(ROOT, 'skills/defaults', n, 'SKILL.md'), 'utf8'); assert.match(skill('build-a-slice'), /logic gets automated tests.*whoever reviews it/); assert.match(skill('plan-the-crew'), /Leaving out the Critic\s+saves a review, never the tests/); assert.match(skill('test-a-slice'), /No tests: <files, or none>/); assert.match(topicText('plan'), /automated tests of its logic.*with or without a Critic/s);
});

test('J4: a probe is run twice and once more, a command counts once, and patching one with sed is spotted', () => {
  const ask = { limit: 1, ran: [] }; const c = 'node $KEELFLEET_SCRATCH/p.mjs'; const twice = () => { PROBES.countRun(ask, c, true); return PROBES.countRun(ask, c, false); };
  assert.equal(PROBES.MAX_RUNS, 3); assert.deepEqual([twice(), twice(), twice(), twice()], [1, 2, 3, 4], 'announced and asked is one run'); PROBES.uncount(ask, c); assert.equal(ask.runs, 3); assert.equal(PROBES.countRun({}, c, false), 1);
  const ctx = { cwd: '/w', scratch: '/s', env: { KEELFLEET_SCRATCH: '/s' } }; assert.equal(PROBES.patches("sed -i '' 's/a/b/' $KEELFLEET_SCRATCH/p.mjs && node $KEELFLEET_SCRATCH/p.mjs", ctx), '/s/p.mjs'); for (const x of ['sed -n 1,5p /s/p.mjs', "sed -i 's/a/b/' src/a.js", 'node /s/p.mjs']) assert.equal(PROBES.patches(x, ctx), null, x);
  const text = REVIEWS.depthText(REVIEWS.depth({ areas: [{ area: 'CSV', files: ['a.js'] }] })); assert.match(text, /at most twice and one final time.*First the project's own test command/); for (const n of ['test-a-slice', 'browser-check']) assert.match(fs.readFileSync(path.join(ROOT, 'skills/defaults', n, 'SKILL.md'), 'utf8'), /whole file again[\s\S]*one final/i, n);
});

test('J5: a command\'s name finds its help topic, so the Captain needs no second look', () => { for (const [a, b] of [['propose', 'plan'], ['integrate', 'plan'], ['demo', 'captain'], ['approve', 'review']]) assert.equal(topicText(a), topicText(b)); assert.equal(topicText('nope'), null); });

test('L1: the finish message keeps listing what is left open', () => {
  const t = FLOW.finishMessage({ title: 'App', report: { built: 'it', tests: '9 pass', run: 'npm start', open: 'no tests for public/app.js' }, project: 'P', target: 'main', merged: ['Builder'], open: ['Fix the footer'], running: [], at: 'abc1234' });
  assert.match(t, /Left open|Still open/i); assert.match(t, /no tests for public\/app\.js/); assert.match(t, /Fix the footer/);
});
