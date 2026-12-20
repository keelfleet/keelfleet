// Unit tests for risk levels and review routing (lib/risk.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/risk');
const ST = require('../lib/status');

const f = (path, added = 5, deleted = 0, status = 'M', addedText = '') => ({ path, status, added, deleted, addedText });
const change = (...files) => ({ files });

test('files are sorted into deps, tests, docs, config and code', () => {
  for (const p of ['package.json', 'web/package-lock.json', 'requirements-dev.txt', 'go.sum', 'Cargo.toml', 'pyproject.toml']) assert.equal(R.kindOf(p), 'deps', p);
  for (const p of ['test/keelfleet.test.js', 'src/app.spec.ts', 'pkg/x_test.go', 'tests/test_api.py', '__tests__/a.js', 'src/FooTest.java']) assert.equal(R.kindOf(p), 'test', p);
  for (const p of ['README.md', 'docs/setup.html', 'CHANGELOG', 'LICENSE', 'notes.txt']) assert.equal(R.kindOf(p), 'doc', p);
  for (const p of ['.env', '.env.production', '.github/workflows/ci.yml', 'Dockerfile', 'tsconfig.json', 'vite.config.ts', '.eslintrc.json', 'config/db.js', '.gitignore', 'Makefile']) assert.equal(R.kindOf(p), 'config', p);
  for (const p of ['server.js', 'lib/status.js', 'src/components/App.tsx', 'public/app.js']) assert.equal(R.kindOf(p), 'code', p);
});

test('auth is found by whole words in the path, camelCase included', () => {
  for (const p of ['src/auth.js', 'lib/authMiddleware.ts', 'api/login/handler.py', 'src/session-store.js', 'app/jwt_utils.rb', 'lib/permissions.js']) assert.ok(R.touchesAuth(p), p);
  for (const p of ['lib/oracle.js', 'src/author.js', 'lib/tokenizer.js', 'src/status.js']) assert.ok(!R.touchesAuth(p), p);
});

test('low: a small docs-only change, without running anything', () => {
  const r = R.assess(change(f('README.md', 12, 3)));
  assert.equal(r.level, 'low');
  assert.deepEqual(r.reasons, ['docs only', '15 lines']);
  assert.equal(R.assess(change(f('docs/setup.md'), f('CHANGELOG'))).level, 'low');
  // an old caller passing a test result changes nothing
  assert.equal(R.assess(change(f('README.md')), { tests: 'fail' }).level, 'low');
});

test('H5: any change to tests is at least medium, even tiny or with "passing" tests', () => {
  for (const files of [[f('test/a.test.js', 1)], [f('test/a.test.js', 40), f('docs/a.md', 10)], [f('tests/test_api.py')], [f('pkg/x_test.go')],
    [f('test/a.test.js', 5, 0, 'M', 'fs.rmSync(tmp, { recursive: true })')]]) {
    for (const opts of [{}, { tests: 'pass' }]) {
      const r = R.assess(change(...files), opts);
      assert.equal(r.level, 'medium', files.map((x) => x.path).join());
      assert.equal(r.reasons[1], 'test changes are code, so someone reviews them');
    }
  }
  assert.deepEqual(R.assess(change(f('test/a.test.js'))), { level: 'medium', reasons: ['docs and tests only', 'test changes are code, so someone reviews them'], lines: 5, files: 1 });
  assert.equal(R.lowIfTestsPass, undefined, 'nothing asks for tests to be run');
});

test('not low when not small, or for juniors', () => {
  const big = R.assess(change(f('docs/guide.md', R.SMALL.lines + 1)));
  assert.equal(big.level, 'medium'); assert.match(big.reasons[1], /^not small \(201 lines, 1 files\)$/);
  const many = change(...Array.from({ length: R.SMALL.files + 1 }, (_, i) => f(`docs/p${i}.md`, 1)));
  assert.equal(R.assess(many).level, 'medium');
  assert.deepEqual(R.assess(change(f('README.md')), { junior: true }).reasons, ['docs only', 'junior work is always reviewed']);
});

test('medium: ordinary code changes, and finishing with no changes', () => {
  const r = R.assess(change(f('lib/export.js', 80, 10), f('test/export.test.js', 40)));
  assert.equal(r.level, 'medium'); assert.deepEqual(r.reasons, ['code change', '130 lines']);
  assert.deepEqual(R.assess(change()).reasons, ['no file changes found']);
  assert.equal(R.assess({ files: [] }).level, 'medium');
});

test('high: auth, deletions, data-deleting code, config, dependencies, large changes, unknown', () => {
  const high = (c, reason) => { const r = R.assess(c); assert.equal(r.level, 'high', reason); assert.ok(r.reasons.some((x) => x.startsWith(reason)), `${reason}: ${r.reasons}`); };
  high(change(f('src/authMiddleware.js')), 'touches auth (src/authMiddleware.js)');
  high(change(f('docs/old.md', 0, 30, 'D')), 'deletes a file (docs/old.md)');
  high(change(f('a.js', 0, 1, 'D'), f('b.js', 0, 1, 'D')), 'deletes 2 files');
  high(change(f('lib/cleanup.js', 3, 0, 'M', "fs.rmSync(dir, { recursive: true, force: true });\n")), 'adds code that deletes data');
  high(change(f('db/migrate/002.sql', 1, 0, 'A', 'DROP TABLE users;')), 'adds code that deletes data');
  high(change(f('scripts/reset.sh', 1, 0, 'A', 'rm -rf "$OUT"')), 'adds code that deletes data');
  high(change(f('.github/workflows/ci.yml')), 'changes config');
  high(change(f('.env.example')), 'changes config');
  high(change(f('package.json', 1, 1)), 'changes dependencies (package.json)');
  for (const c of [change(f('lib/big.js', R.LARGE.lines + 1)), change(...Array.from({ length: R.LARGE.files + 1 }, (_, i) => f(`src/m${i}.js`, 1)))]) { const r = R.assess(c); assert.equal(r.level, 'large'); assert.match(r.reasons.join(), /^large change \(/); assert.ok(!r.hard, 'size is not risk (H2)'); }
  high(null, "Keelfleet couldn't see what changed");
  // tests and docs about auth are not runtime auth changes
  assert.equal(R.assess(change(f('test/auth.test.js'))).level, 'medium', 'tests are reviewed, but not as auth changes');
  assert.equal(R.assess(change(f('docs/login.md'))).level, 'low');
  // several reasons are all listed
  assert.equal(R.assess(change(f('package.json'), f('src/login.js'))).reasons.length, 2);
});

// Routing works for any team size.
const captain = { id: 'c', name: 'Captain', level: 'manager', roleKey: 'manager' };
const pm = { id: 'pm', name: 'PM', level: 'manager', roleKey: 'product' };
const lead = { id: 'l', name: 'Architect', level: 'lead', roleKey: 'lead' };
const reviewer = { id: 'r', name: 'Critic', level: 'lead', roleKey: 'reviewer' };
const dev = { id: 'd', name: 'Builder', level: 'member', roleKey: 'developer' };
const dev2 = { id: 'd2', name: 'Builder 2', level: 'member', roleKey: 'developer' };

test('routing: low is approved automatically at any team size', () => {
  assert.deepEqual(R.routeFor('low', dev, [dev]), { stages: [], reviewerId: null });
  assert.deepEqual(R.routeFor('low', dev, [captain, lead, reviewer, dev]), { stages: [], reviewerId: null });
});

test('routing: medium gets exactly one reviewer, picked from who is on the team', () => {
  assert.deepEqual(R.routeFor('medium', dev, [captain, lead, reviewer, dev]), { stages: ['reviewer'], reviewerId: 'l' }, 'tech lead first');
  assert.deepEqual(R.routeFor('medium', dev, [captain, reviewer, dev]), { stages: ['reviewer'], reviewerId: 'r' }, 'then a code reviewer');
  assert.deepEqual(R.routeFor('medium', dev, [captain, dev]), { stages: ['reviewer'], reviewerId: 'c' }, 'then the Captain');
  assert.deepEqual(R.routeFor('medium', dev, [dev, dev2]), { stages: ['human'], reviewerId: null }, 'members cannot approve: the human reviews');
  assert.deepEqual(R.routeFor('medium', dev, [dev]), { stages: ['human'], reviewerId: null }, 'solo agent: the human reviews');
  assert.deepEqual(R.routeFor('medium', lead, [captain, lead, dev]), { stages: ['reviewer'], reviewerId: 'c' }, 'nobody reviews their own work');
  assert.deepEqual(R.routeFor('medium', captain, [captain, lead, dev]), { stages: ['reviewer'], reviewerId: 'l' });
});

test('routing: high goes to the Captain, then the human', () => {
  assert.deepEqual(R.routeFor('high', dev, [captain, lead, reviewer, dev]).stages, ['manager', 'human']);
  assert.deepEqual(R.routeFor('high', dev, [pm, dev]).stages, ['manager', 'human'], 'any manager-level teammate can be Captain');
  assert.deepEqual(R.routeFor('high', dev, [lead, dev]).stages, ['human'], 'no Captain: straight to the human');
  assert.deepEqual(R.routeFor('high', dev, [dev]).stages, ['human']);
  assert.deepEqual(R.routeFor('high', captain, [captain, lead, dev]).stages, ['human'], 'the Captain\'s own high-risk work goes to the human');
  assert.equal(R.captainOf([pm, captain]).id, 'c', 'the engineering manager is Captain over a product manager');
});

test('the status line shows the risk level after the task', () => {
  const review = { id: 't1', title: 'Bump express', status: 'review', stageAt: 5, risk: { level: 'high', reasons: ['changes dependencies (package.json)'] } };
  const d = ST.describe({ live: true, ready: true, review, reviewWaitingFor: 'Captain approval' });
  assert.deepEqual(ST.parts(d), ['In review', '"Bump express"', 'high risk', 'waiting for Captain approval']);
  assert.equal(ST.statusLine(d, 0, 60_000).text, 'In review · "Bump express" · high risk · waiting for Captain approval · 1m');
  const checking = ST.describe({ live: true, ready: true, review: { id: 't2', title: 'Docs', status: 'review' }, reviewWaitingFor: 'tests (npm test)' });
  assert.deepEqual(ST.parts(checking), ['In review', '"Docs"', 'waiting for tests (npm test)'], 'no risk yet while Keelfleet runs the tests');
  assert.deepEqual(ST.parts(ST.describe({ live: true, ready: true, working: true, doing: { id: 't3', title: 'Next' } })), ['Working', '"Next"'], 'a task being worked on has no risk level');
});
