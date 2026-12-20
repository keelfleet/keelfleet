// The rules behind the fixes from the v4 run (docs/cost.md): what a review reads and how deep it goes, risk by content,
// the Captain's two models, cost warnings, the finish summary, the Demo's packages, test runs left behind, and who waits
// for work. Plain functions and throwaway git repos. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { makeRepo, git, TMP } = require('./harness');
const G = require('../lib/git');
const R = require('../lib/reviews');
const RISK = require('../lib/risk');
const M = require('../lib/models');
const COSTS = require('../lib/costs');
const FLOW = require('../lib/flow');
const DEMO = require('../lib/demo');
const PROCS = require('../lib/procs');
const PLAN = require('../lib/teamplan');
const { openWorkFor } = require('../lib/crew');

const put = (dir, file, text, msg = file) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); return git(dir, 'rev-parse', 'HEAD'); };
const bigLock = (o) => JSON.stringify({ name: 'app', lockfileVersion: 3, packages: o });

test('H1: a review reads the task\'s own commits: not what was approved before, nor what came in from a teammate', () => {
  const r = makeRepo(); git(r, 'checkout', '-qb', 'me'); const approved = put(r, 'old.js', '1\n'); git(r, 'checkout', '-q', 'main'); git(r, 'checkout', '-qb', 'mate'); put(r, 'theirs.js', '2\n');
  git(r, 'checkout', '-q', 'me'); git(r, 'merge', '-q', '--no-edit', 'mate'); put(r, 'mine.js', '3\n');
  const own = G.ownChange(r, { base: 'main', branch: 'me', approved: [approved], others: ['mate'] }); assert.deepEqual(own.paths, ['mine.js']);
  assert.deepEqual(G.branchChanges(r, 'main', own).files.map((f) => f.path), ['mine.js']);
  assert.deepEqual(G.branchChanges(r, 'main').files.map((f) => f.path).sort(), ['mine.js', 'old.js', 'theirs.js'], 'without it: all of them');
  const last = git(r, 'rev-parse', 'HEAD'); put(r, 'fix.js', '4\n'); const since = G.ownChange(r, { base: 'main', branch: 'me', since: last });
  assert.equal(since.from, last); assert.deepEqual(G.branchChanges(r, 'main', since).files.map((f) => f.path), ['fix.js'], 'a second look: only the fix');
  assert.equal(G.ownChange(r, { base: 'main', branch: 'me', since: 'f'.repeat(40) }), null, 'a commit that is gone: no guess'); fs.rmSync(r, { recursive: true, force: true });
});
test('H1: a conflict solved in a merge is the one who solved it\'s to answer for', () => {
  const r = makeRepo(); git(r, 'checkout', '-qb', 'mate'); put(r, 'a.txt', 'mate\n'); git(r, 'checkout', '-q', 'main'); git(r, 'checkout', '-qb', 'me'); put(r, 'a.txt', 'me\n');
  try { git(r, 'merge', '-q', 'mate'); } catch { /* the conflict */ } fs.writeFileSync(path.join(r, 'a.txt'), 'both\n'); git(r, 'add', '-A'); git(r, 'commit', '-qm', 'solved');
  assert.deepEqual(G.branchChanges(r, 'main', G.ownChange(r, { base: 'main', branch: 'me', others: ['mate'] })).files.map((f) => f.path), ['a.txt']); fs.rmSync(r, { recursive: true, force: true });
});
test('H1: the last reviewed commit is kept per reviewer, and the text says to read only what is new', () => {
  const t = { commit: 'a'.repeat(40) }; R.look(t, 'critic', 'fail', 5); t.commit = 'b'.repeat(40); R.look(t, 'qa', 'pass', 6);
  assert.equal(R.lastLook(t, 'critic').commit[0], 'a'); assert.equal(R.lastLook(t, 'qa').commit[0], 'b'); assert.equal(R.lastLook(t, 'else'), null);
  const x = R.readText({ since: 'a'.repeat(40), range: 'aaa..keelfleet/b', paths: ['x.js'], files: 1, lines: 3 }); assert.match(x, /Read only what changed since then, with git diff aaa\.\.keelfleet\/b -- x\.js \(1 file, 3 lines\), and the task note/);
  assert.match(R.readText({ since: 'a'.repeat(40), same: true, range: 'x' }), /no code changed since/); assert.match(R.readText({ range: 'main...b', files: 2, lines: 9 }), /^Read the change with git diff main\.\.\.b \(2 files, 9 lines\)/);
});

test('looking at an agent\'s folder never takes git\'s lock, so its own commit can\'t fail on it', () => {
  const r = makeRepo(); put(r, 'a.txt', 'a\n'); fs.utimesSync(path.join(r, 'a.txt'), new Date(1e12), new Date(1e12)); const index = () => fs.readFileSync(path.join(r, '.git', 'index')).toString('hex'); const before = index();
  assert.equal(G.tryGit(r, ['status', '--porcelain']).out, ''); assert.equal(G.tryGitRaw(r, ['status']).ok, true); assert.equal(index(), before, 'git wrote nothing'); git(r, 'status'); assert.notEqual(index(), before, 'a plain git status would have'); fs.rmSync(r, { recursive: true, force: true });
});

const file = (p, addedText = 'x', added = 10) => ({ path: p, status: 'M', added, deleted: 0, addedText });
test('H2: high risk is about what the change is; size alone is "large" and never hard', () => {
  const at = (...files) => { const r = RISK.assess({ files }); return [r.level, !!r.hard]; };
  assert.deepEqual(at(file('src/list.js', 'x', 2000)), ['large', false]); assert.deepEqual(at(...Array.from({ length: 40 }, (_, i) => file(`src/${i}.js`))), ['large', false]);
  for (const f of [file('src/auth/login.js'), file('package.json'), file('src/db.js', 'db.run("DELETE FROM users")'), file('src/run.js', 'const { execSync } = require("child_process")'), file('public/a.js', 'el.innerHTML = name')]) assert.deepEqual(at(f), ['high', true], f.path);
  assert.deepEqual(at(file('.gitignore')), ['high', false], 'the Captain looks, but no top model for it'); assert.equal(RISK.levelText('large'), 'large change');
  const team = [{ id: 'c', roleKey: 'manager', level: 'manager' }, { id: 'r', roleKey: 'reviewer', level: 'lead' }, { id: 'q', roleKey: 'qa', level: 'member' }];
  assert.deepEqual(RISK.extraReviewers({ agentId: 'b' }, 'large', team).map((a) => a.id), ['r', 'q'], 'large still gets the careful review');
});
test('H2: the Critic is on opus only for risky content or a second look after a FAIL', () => {
  const critic = { engine: 'claude', level: 'lead', roleKey: 'reviewer' }; const model = (t) => M.modelFor(critic, undefined, R.isHard(t, 'r') ? 'hard' : null).model;
  assert.equal(model({ risk: { level: 'large' } }), 'sonnet'); assert.equal(model({ risk: { level: 'high' } }), 'sonnet'); assert.equal(model({ risk: { level: 'high', hard: true } }), 'opus');
  const failed = { risk: { level: 'medium' }, comments: [{ byId: 'r', verdict: 'fail', at: 5 }] }; assert.equal(model(failed), 'opus'); failed.comments.push({ byId: 'r', verdict: 'pass', at: 6 }); assert.equal(model(failed), 'sonnet');
  assert.equal(model({ risk: { level: 'high', hard: true }, looks: { r: { commit: 'x', since: { files: 1, lines: 2, hard: false } } } }), 'sonnet', 'what is left to read is harmless');
});
test('H3: the Captain plans on opus and does routine steps on sonnet with less effort; a chosen model always wins', () => {
  const cap = { engine: 'claude', level: 'manager', roleKey: 'manager' };
  assert.deepEqual([M.modelFor(cap).model, M.modelFor(cap, undefined, 'routine').model], ['opus', 'sonnet']); assert.deepEqual([M.effortFor(cap).effort, M.effortFor(cap, null, 'routine').effort], ['high', 'medium']);
  assert.equal(M.modelFor({ ...cap, model: 'opus' }, undefined, 'routine').model, 'opus'); assert.equal(M.modelFor({ engine: 'claude', level: 'member', roleKey: 'developer' }, undefined, 'routine').model, 'sonnet');
});
test('H4: after two rounds the next send-back is one too many, and the human reads what is still disputed', () => {
  assert.deepEqual([undefined, 1, 2, 3].map((rounds) => R.overRounds({ rounds })), [false, false, true, true]);
  const text = R.disputeText({ rounds: 2, sentBack: [{ by: 'Critic', reason: 'no test' }, { by: 'QA', reason: 'crash' }], comments: [{ by: 'Critic', byId: 'r', verdict: 'fail', at: 9, text: 'FAIL: totals are off by one' }] }, 'Captain', 'x');
  assert.match(text, /^Still disputed after 2 rounds of fixes\. Critic: totals are off by one Sent back before for: 1\. Critic: no test 2\. QA: crash$/);
});
test('H5: deep checks only for risky content or where a bug was found; the verdict has to say which and why', () => {
  const plain = R.depthText(R.depth({})); assert.match(plain, /normal review.*No probe scripts\. No mutation tests/); assert.match(plain, /say in it which checks you ran and why/);
  assert.equal(R.depth({ areas: [{ area: 'auth', files: ['src/auth.js'] }] }).deep, true); assert.match(R.depthText(R.depth({ found: 'QA on "CSV import"' })), /deep review, because a bug was found here before \(QA on "CSV import"\)/); assert.match(R.depth({ whole: true }).why, /every slice was tested/);
});
test('H6, I1: a design gets no extra checks besides its one review', () => {
  const team = [{ id: 'r', roleKey: 'reviewer' }, { id: 'q', roleKey: 'qa' }]; assert.deepEqual(RISK.extraReviewers({ agentId: 'l', design: true }, 'high', team), []);
  for (const t of ['Review the skeleton', 're-review slice 2', 'Check the API']) assert.ok(R.asksForReview(t), t); for (const t of ['Build the review page', 'Checkout form', 'Reviews API']) assert.ok(!R.asksForReview(t), t);
});

const spent = (a, role, cost, more = {}) => ({ a, an: a, role, t: 't1', tt: 'Page', m: 'sonnet', n: 5, in: 1000, out: 100, cr: 1000, cw: 0, cost, ...more });
test('H7: a warning at 25% of the estimate, or when a reviewer costs twice a builder; with the top reason, never for small change', () => {
  const est = { cost: [2, 8], tokens: [1e6, 4e6] }; const of = (rows) => COSTS.warnings({ rows, est }).map((w) => [w.name, w.kind]);
  assert.deepEqual(of([spent('Arch', 'lead', 2.1), spent('Dev', 'developer', 1.9)]), [['Arch', 'share']], 'over a quarter of $8');
  assert.deepEqual(of([spent('Critic', 'reviewer', 1.3), spent('Dev', 'developer', 0.5), spent('Dev 2', 'developer', 0.7)]), [['Critic', 'reviewer']]); assert.deepEqual(of([spent('Critic', 'reviewer', 1.2), spent('Dev', 'developer', 0.6)]), []);
  assert.deepEqual(of([spent('Critic', 'reviewer', 0.2), spent('Dev', 'developer', 0.01)]), [], 'cents are never worth a warning'); assert.deepEqual(COSTS.warnings({ rows: [], est }), []);
  assert.deepEqual(COSTS.warnings({ rows: [spent('Critic', 'reviewer', 3), spent('Dev', 'developer', 0.2)] }).map((w) => w.kind), ['reviewer'], 'also without a plan and its estimate');
  const w = COSTS.warnings({ rows: [spent('Arch', 'lead', 3)], est })[0]; assert.match(w.text, /Arch has used \$3\.00, 38% of the goal's estimate \(up to \$8\.00\)/); assert.match(w.reason, /Most of it: Page/);
  const base = COSTS.snapshot([spent('Dev', 'developer', 5)]); assert.deepEqual(COSTS.since([spent('Dev', 'developer', 5)], base), [], 'what an earlier goal cost does not count');
  assert.ok(PLAN.estimateNumbers, 'the plan keeps its estimate as numbers');
});
test('H9: once merged, the summary no longer says it waits for the merge, and names the commit', () => {
  const said = 'The expense tracker works: add, edit, export. It is on branch keelfleet/captain at 1a2b3c4d, NOT in main yet. This approval needs to merge it. 168 tests pass.';
  assert.equal(FLOW.afterMerge(said), 'The expense tracker works: add, edit, export. 168 tests pass.');
  for (const keep of ['The main page merges duplicates.', 'CSV files are merged by date.', 'It needs a merge tool button.']) assert.equal(FLOW.afterMerge(keep), keep);
  const text = FLOW.finishMessage({ title: 'Tracker', report: { built: said }, project: 'x', target: 'main', merged: ['keelfleet/captain'], at: 'abc1234' });
  assert.match(text, /Merged into main: keelfleet\/captain\. main is now at abc1234\./); assert.doesNotMatch(text, /NOT in main|needs to merge/);
});

test('H10: which packages a demo needs: read from the lockfile, the install is not run twice', () => {
  const of = (files) => DEMO.needs((f) => files[f] ?? null); const lock = bigLock({ '': {}, 'node_modules/a': { version: '1.0.0' } });
  assert.deepEqual([of({ 'package-lock.json': lock }).file, of({ 'package-lock.json': lock }).command], ['package-lock.json', 'npm ci']); assert.equal(of({ 'yarn.lock': 'x' }).command, 'yarn install --frozen-lockfile');
  assert.equal(of({ 'package-lock.json': bigLock({ '': {} }) }), null, 'no dependencies'); assert.equal(of({ 'package.json': '{}' }), null, 'no lockfile, no install');
  assert.equal(DEMO.withoutInstall('npm ci && npm start'), 'npm start'); assert.equal(DEMO.withoutInstall('npm install --no-audit && node a.js'), 'node a.js'); assert.equal(DEMO.withoutInstall('node a.js && npm ci'), 'node a.js && npm ci');
});
test('S07: installed packages count as the same only while no file in them was changed, added or taken away', async () => {
  const d = fs.mkdtempSync(path.join(TMP, 'keelfleet-mods-')); const m = path.join(d, 'node_modules'); const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(m, f)), { recursive: true }); fs.writeFileSync(path.join(m, f), t); };
  w('a/index.js', 'one'); w('b/index.js', 'two'); w('.package-lock.json', '{}'); fs.symlinkSync('../a', path.join(m, 'b', 'link')); const was = await DEMO.packagesMark(m); assert.match(was, /^[0-9a-f]{64}$/); fs.renameSync(m, `${m}2`); fs.renameSync(`${m}2`, m); assert.equal(await DEMO.packagesMark(m), was, 'moved aside and back');
  const st = fs.statSync(path.join(m, 'a/index.js')); await new Promise((r) => setTimeout(r, 20)); w('a/index.js', 'bad'); fs.utimesSync(path.join(m, 'a/index.js'), st.atime, st.mtime); const now = await DEMO.packagesMark(m); assert.notEqual(now, was, 'the same size, and the time set back');
  w('c.js', 'x'); const more = await DEMO.packagesMark(m); assert.notEqual(more, now); fs.rmSync(path.join(m, 'c.js')); assert.equal(await DEMO.packagesMark(m), now); w('.vite/deps/a.js', 'evil'); assert.equal(await DEMO.packagesMark(m), now); assert.ok(fs.existsSync(path.join(m, '.vite')), 'looking deletes nothing (KF-F01)');
  assert.equal(await DEMO.packagesMark(path.join(d, 'none')), null); fs.symlinkSync(m, path.join(d, 'l')); assert.equal(await DEMO.packagesMark(path.join(d, 'l')), null, 'a link'); fs.rmSync(d, { recursive: true, force: true });
});

const ps = (pid, ppid, command, more = {}) => ({ pid, ppid, command, start: 's', ...more });
test('H11: a server is what is meant to keep running; a test run and all it started is not', () => {
  const kept = (...l) => PROCS.servers(l).map((p) => p.pid);
  assert.deepEqual(kept(ps(1, 0, '/bin/zsh -c npm run dev'), ps(2, 1, 'node vite')), [1, 2]); assert.deepEqual(kept(ps(3, 0, 'node server.js')), [3]); assert.deepEqual(kept(ps(4, 0, 'node odd.js', { port: 5000 })), [4], 'it answers on a port');
  assert.deepEqual(kept(ps(5, 0, 'node --test'), ps(6, 5, 'node test/api.test.js', { port: 5001 }), ps(7, 6, 'node server.js', { port: 5002 })), [], 'servers of a test run end with it');
  assert.deepEqual(kept(ps(8, 1, 'node test/api.test.js', { port: 5003 }), ps(9, 1, 'node server.js', { port: 5004, test: true }), ps(10, 1, 'node --test-reporter=spec x')), [], 'also when the runner itself is gone already');
  assert.deepEqual(kept(ps(11, 0, 'node scripts/probe.js'), ps(12, 0, 'npm test'), ps(13, 0, 'pytest -q')), []);
});
test('H12: "has no task" is only for someone there is work for', () => {
  const dev = { id: 'b', roleKey: 'developer' }; const t = (o) => ({ parentId: 'g', agentId: 'x', status: 'doing', ...o }); const mine = t({ agentId: 'b', status: 'done' });
  assert.equal(openWorkFor(dev, []), false); assert.equal(openWorkFor(dev, [t({ status: 'done' })]), false, 'all done'); assert.equal(openWorkFor(dev, [t()]), true, 'no part in it yet'); assert.equal(openWorkFor(dev, [t(), mine]), false, 'did its slice');
  assert.equal(openWorkFor(dev, [t({ status: 'todo', agentId: null }), mine]), true, 'a task waits'); assert.equal(openWorkFor(dev, [t({ integration: true })]), false, 'only the Captain\'s integration is left');
  for (const roleKey of ['reviewer', 'qa']) assert.equal(openWorkFor({ id: 'z', roleKey }, [t({ status: 'todo' })]), false, roleKey);
});
