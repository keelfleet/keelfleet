// The repository's own rules: pinned actions, read-only workflows, the checks branch rules rely on, and install
// steps that CI can follow. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { startServer } = require('./harness');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const workflows = fs.readdirSync(path.join(ROOT, '.github/workflows')).map((f) => [f, read(`.github/workflows/${f}`)]);
const pkg = JSON.parse(read('package.json'));

test('every action is pinned to a full commit, with its version beside it', () => {
  for (const [f, t] of workflows) for (const [, use] of t.matchAll(/uses:\s*(.+)/g)) {
    if (use.startsWith('./')) continue; // a workflow in this repository
    assert.match(use, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, `${f}: ${use}`);
  }
});

test('workflows are read-only by default; only the release job may write, and none runs a pull request with secrets', () => {
  for (const [f, t] of workflows) {
    assert.match(t, /^permissions:\n  contents: read\n/m, f);
    assert.deepEqual((t.match(/[\w-]+: write\b/g) || []), { 'release.yml': ['security-events: write', 'contents: write', 'id-token: write', 'attestations: write'], 'ci.yml': ['security-events: write'] }[f] || [], f);
    assert.ok(!/pull_request_target|\$\{\{\s*secrets\./.test(t), f);
    assert.equal((t.match(/actions\/checkout@/g) || []).length, (t.match(/persist-credentials: false/g) || []).length, f);
  }
});

test('Q13, Q14: the two required checks keep their names and wait for every job', () => {
  const of = Object.fromEntries(workflows);
  assert.match(of['ci.yml'], /\n  ci:\n    name: CI\n    if: always\(\)\n    needs: \[test, sandbox, secrets, dependencies, codeql\]/);
  assert.match(of['install-check.yml'], /\n  install-check:\n    name: Install check\n    if: always\(\)\n    needs: install\n/);
  for (const f of ['ci.yml', 'install-check.yml']) { assert.match(of[f], /^  pull_request:$/m); assert.ok(of[f].includes(`os: \${{ fromJSON(startsWith(github.ref, 'refs/tags/v') && '["ubuntu-latest","macos-latest"]' || '["ubuntu-latest"]') }}`), f); }
  for (const [f, t] of workflows) assert.ok(!/runs-on: macos/.test(t) && (t.match(/macos-latest/g) || []).length <= 1, `${f}: macOS runs only for a release`);
  for (const step of ['npm ci', 'npm run lint', 'npm run test:unit', 'npm run test:browser', 'gitleaks', 'node scripts/deps-check.js', 'npm audit --audit-level=moderate', 'npm audit signatures', 'scripts/package-check.sh', 'codeql-action/analyze']) assert.ok(of['ci.yml'].includes(step), step);
  assert.match(of['ci.yml'], /\n  push:\n    branches: \['\*\*'\]/); assert.ok(pkg.scripts.lint, 'the lint step has something to run (Q13)');
  assert.match(of['release.yml'], /tags: \['v\*'\]/); assert.match(of['release.yml'], /needs: \[ci, install-check, package\]/);
});

test('Q04: the checks stop what they should: a package from elsewhere, without a checksum, or that runs code while installing', () => {
  const { problems } = require('../scripts/deps-check'); const lock = JSON.parse(read('package-lock.json')); assert.deepEqual(problems(lock), []);
  const with_ = (p) => { const l = JSON.parse(JSON.stringify(lock)); l.packages['node_modules/express'] = { ...l.packages['node_modules/express'], ...p }; return problems(l); };
  for (const [p, why] of [[{ resolved: 'https://evil.example/express.tgz' }, /not from the npm registry/], [{ resolved: 'git+ssh://git@github.com/x/y.git#1' }, /not from/], [{ integrity: undefined }, /no sha512/], [{ integrity: 'sha1-x' }, /no sha512/], [{ hasInstallScript: true }, /runs a script/]]) { const r = with_(p); assert.equal(r.length, 1); assert.match(r[0], why); }
  assert.equal(problems(null).length, 1); const bad = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'keelfleet-lock-')), 'l.json'); fs.writeFileSync(bad, '{}'); assert.throws(() => execFileSync(process.execPath, [path.join(ROOT, 'scripts/deps-check.js'), bad], { stdio: 'pipe' }));
  const ci = Object.fromEntries(workflows)['ci.yml']; const line = /- run: (test "\$TESTS".*)/.exec(ci)[1]; const ends = (v) => { try { execFileSync('sh', ['-c', line], { env: { PATH: process.env.PATH, TESTS: 'success', SANDBOX: 'success', SECRETS: 'success', DEPENDENCIES: 'success', CODEQL: 'success', PRIVATE: 'false', ...v } }); return true; } catch { return false; } };
  assert.ok(ends({})); assert.ok(ends({ CODEQL: 'skipped', PRIVATE: 'true' })); for (const v of [{ TESTS: 'failure' }, { SANDBOX: 'failure' }, { SANDBOX: 'skipped' }, { SECRETS: 'skipped' }, { DEPENDENCIES: 'failure' }, { DEPENDENCIES: 'cancelled' }, { CODEQL: 'failure' }, { CODEQL: 'skipped' }, { CODEQL: 'failure', PRIVATE: 'true' }]) assert.ok(!ends(v), JSON.stringify(v));
  const rel = Object.fromEntries(workflows)['release.yml']; for (const x of ['npm sbom', 'attest-build-provenance@', 'package-check.sh']) assert.ok(rel.includes(x), x);
});

test('Q14: the oldest Node we say we support is the one CI tests and the dependencies accept', () => {
  const min = Number(/^>=(\d+)$/.exec(pkg.engines.node)[1]);
  assert.ok(Object.fromEntries(workflows)['ci.yml'].includes(`node: ['${min}', 'lts/*']`));
  for (const f of ['README.md', 'CONTRIBUTING.md']) assert.match(read(f), new RegExp(`Node\\.js ${min} or newer`), f);
  for (const [name, p] of Object.entries(JSON.parse(read('package-lock.json')).packages)) {
    const m = /^>=\s*(\d+)[\d.]*$/.exec((p.engines && p.engines.node) || ''); if (m) assert.ok(Number(m[1]) <= min, `${name} needs Node ${m[1]}`);
  }
});

test('Q9, Q10: tests remove the folders they make and ask for a free port', () => {
  for (const k of ['test:unit', 'test:browser']) assert.match(pkg.scripts[k], /^node --require \.\/test\/tidy\.js --test /, k);
  const left = execFileSync(process.execPath, ['--require', path.join(__dirname, 'tidy.js'), '-e', "console.log(require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'keelfleet-tidy-')))"], { encoding: 'utf8', env: { ...process.env, KEELFLEET_KEEP_TMP: '' } }).trim(); assert.ok(left && !fs.existsSync(left), left);
  for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.js') && x !== 'guardrails.test.js')) assert.doesNotMatch(read(`test/${f}`), /PORT\s*=\s*\d+\s*\+\s*Math/, f);
});

test('Q13: npm test runs every test file', () => {
  const all = `${pkg.scripts['test:unit']} ${pkg.scripts['test:browser']}`;
  for (const f of fs.readdirSync(__dirname).filter((x) => x.endsWith('.test.js'))) assert.ok(all.includes(`test/${f}`), f);
});

test('the README installs the latest release, with steps the install check can follow', () => {
  const steps = /## Quick start[^]*?```bash\n([^]*?)```/.exec(read('README.md'))[1].trim().split('\n');
  assert.match(steps[0], /^git clone https:\/\/github\.com\/\S+\.git keelfleet$/);
  assert.equal(steps.at(-1), 'npm start'); assert.ok(steps.includes('npm ci'));
  // Its "latest release" step picks the highest version, and does nothing at all before the first release.
  const pick = steps.find((s) => s.startsWith('git checkout')); assert.ok(pick);
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'keelfleet-tags-')); const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  try {
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'T');
    const commit = (m) => git('commit', '-q', '--allow-empty', '-m', m); const run = () => execFileSync('bash', ['-ec', pick], { cwd: dir, stdio: 'pipe' });
    commit('one'); run(); assert.equal(git('branch', '--show-current'), 'main');
    git('tag', 'v0.9.0'); commit('two'); git('tag', 'v0.10.0'); commit('three'); run(); assert.equal(git('log', '-1', '--format=%s'), 'two');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  execFileSync('bash', ['-n', path.join(ROOT, 'scripts/install-check.sh')]);
});

test('Q3 to Q8, Q19: what the docs say about settings, files and what exists is true', () => {
  const readme = read('README.md'); const src = ['server.js', ...fs.readdirSync(path.join(ROOT, 'lib')).map((f) => `lib/${f}`)].map(read).join('\n');
  const listed = [...readme.matchAll(/^\|([^|]*)\|/gm)].flatMap((m) => [...m[1].matchAll(/`(KEELFLEET_\w+)`/g)].map((x) => x[1])); for (const n of listed) assert.ok(src.includes(n), `${n} is in the README but not in the code`);
  for (const n of ['KEELFLEET_TOKEN', 'KEELFLEET_CAPTAIN_STEPS', 'KEELFLEET_DEMO_START_MS', 'KEELFLEET_DEMO_INSTALL_MS', 'KEELFLEET_ALLOWED_HOSTS']) assert.ok(listed.includes(n), n);
  for (const f of ['SECURITY.md', 'README.md', 'LICENSE']) assert.ok(pkg.files.includes(f), `${f} is in the package`);
  assert.doesNotMatch(read('.github/ISSUE_TEMPLATE/bug_report.yml'), /Cinematic/); assert.doesNotMatch(read('BUILD_PLAN.md'), /competitors|Cinematic/i);
  for (const f of ['design-chat-view', 'design-crew-lifecycle', 'design-heartbeat', 'design-project-tree', 'design-ui-overhaul', 'ui-architecture']) assert.match(read(`docs/${f}.md`), /^> (History|Historical design):/m, f);
});

test('owner review, private security reports and what to run before a pull request are written down', () => {
  assert.match(read('.github/CODEOWNERS'), /^\* @[\w-]+$/m);
  assert.match(read('SECURITY.md'), /Report a vulnerability/);
  for (const re of [/npm test/, /Install check/, /owner/]) { assert.match(read('CONTRIBUTING.md'), re); assert.match(read('.github/pull_request_template.md'), re); }
  assert.match(read('.github/dependabot.yml'), /npm[^]*weekly[^]*limit: 3[^]*groups[^]*github-actions[^]*weekly[^]*limit: 2[^]*groups/);
});

test('the health check answers without a token and tells nothing else', async () => {
  const K = await startServer({});
  try {
    const r = await fetch(`${K.U}/health`); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    assert.equal((await fetch(`${K.U}/api/state`)).status, 401);
  } finally { await K.stop(); }
});

test('S03: only these files can start a program, each for its reason; what runs an agent\'s work goes through lib/server-launch.js', () => {
  const may = { 'lib/datalock.js': 'ps', 'lib/demo.js': 'demos, as launch() says', 'lib/engines.js': 'a CLI\'s --help', 'lib/enginestatus.js': 'is a CLI installed and signed in', 'lib/git.js': 'git', 'lib/procs.js': 'ps and lsof', 'lib/rtk.js': 'RTK', 'lib/secrets.js': 'ps', 'lib/server-chat.js': 'agents in chat, as launch() says',
    'lib/server-demos.js': 'ps', 'lib/server-launch.js': 'the sandbox', 'lib/server-merge.js': 'git push', 'lib/server-requests.js': 'the question to an approver, without tools', 'lib/server-start.js': 'agents in a terminal, as launch() says', 'lib/skillsource.js': 'git, for skills', 'bin/sandbox-run': 'what runs inside the sandbox', 'bin/receive-push': 'git, for a push to a folder' };
  const starts = ['server.js', ...fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`), ...fs.readdirSync(path.join(ROOT, 'bin')).map((f) => `bin/${f}`)].filter((f) => /require\(\s*['"](?:node:)?(?:child_process|worker_threads|cluster)|require\(\s*['"][^'"]*node-pty|\bimport\(/.test(read(f).replace(/^\s*\/\/.*$/gm, '')));
  assert.deepEqual(starts.sort(), Object.keys(may).sort(), 'a new one: does it run an agent\'s work? Then it needs a box from lib/server-launch.js');
  for (const f of ['lib/server-chat.js', 'lib/server-start.js']) { const t = read(f); assert.match(t, /const run = launch\(box, p, /, f); for (const m of t.matchAll(/(?:\bspawn|pty\.spawn)\(([^,]+),/g)) assert.equal(m[1], 'run.file', f); }
  for (const m of read('lib/demo.js').matchAll(/\bspawn\(([^,]+),/g)) assert.equal(m[1], 'run.file');
});
