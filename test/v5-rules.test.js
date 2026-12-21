// The rules behind the fixes from the v5 run (docs/cost.md): one light design review, a limit on probe scripts, nobody
// reviews unasked, crew messages are never risky, and approvers read the scripts they decide on. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { TMP } = require('./harness');
const R = require('../lib/reviews');
const RISK = require('../lib/risk');
const PROBES = require('../lib/probes');
const REQ = require('../lib/requests');
const C = require('../lib/cmdrisk');
const M = require('../lib/models');
const S = require('../lib/secrets');

const file = (p, addedText = 'x', added = 10) => ({ path: p, status: 'M', added, deleted: 0, addedText });
const areas = (...files) => (RISK.assess({ files }).areas || []).map((a) => a.area);

test('I1: a design goes to the Critic alone, whatever its risk, and never on the top model', () => {
  const me = { id: 'l', roleKey: 'lead', level: 'lead' }; const team = [me, { id: 'm', roleKey: 'manager', level: 'manager' }, { id: 'r', roleKey: 'reviewer', level: 'lead' }, { id: 'q', roleKey: 'qa', level: 'member' }];
  assert.deepEqual(RISK.designRoute(me, team), { stages: ['reviewer'], reviewerId: 'r' }); assert.deepEqual(RISK.extraReviewers({ agentId: 'l', design: true, failed: true }, 'high', team), []);
  assert.equal(RISK.designRoute(me, team, (x) => x.id !== 'r').reviewerId, 'r', 'a lead-level reviewer who is away is still the one a medium change goes to'); assert.equal(RISK.designRoute(me, team.filter((x) => x.id !== 'r')).reviewerId, 'm'); assert.deepEqual(RISK.designRoute(me, [me]).stages, ['human']);
  const t = { design: true, risk: { level: 'high', hard: true }, comments: [{ byId: 'r', verdict: 'fail', at: 1 }] }; assert.equal(R.isHard(t, 'r'), false);
  assert.equal(M.modelFor({ engine: 'claude', level: 'lead', roleKey: 'reviewer' }, undefined, null).model, 'sonnet'); assert.match(R.DESIGN_TEXT, /contract and who owns which files, and nothing else.*Don't install, run or probe/);
});

test('I2: risky areas are found by content; dependencies, config and callers of a parser are none', () => {
  assert.deepEqual(areas(file('src/auth/login.js')), ['auth']); assert.deepEqual(areas(file('src/db.js', 'db.run("DELETE FROM x")')), ['deleting data']); assert.deepEqual(areas(file('src/run.js', 'execSync(x)')), ['security']);
  assert.deepEqual(areas(file('src/shared.js', 'export function parseAmount(text) {')), ['money']); assert.deepEqual(areas(file('src/csv.js')), ['CSV']); assert.deepEqual(areas(file('src/io.js', 'const toCsv = (rows) => 1')), ['CSV']);
  assert.deepEqual(areas(file('package.json'), file('.gitignore'), file('src/list.js', 'cell.textContent = formatCents(x)', 900), file('test/csv.test.js', 'function parseCsv() {}')), []);
  assert.equal(RISK.assess(null).areas.length, 1, 'what Keelfleet cannot see may be probed');
});
test('I2: one probe per new area, once per area and file; the text gives the number', () => {
  const a = [{ area: 'auth', files: ['a.js'] }, { area: 'CSV', files: ['c.js', 'd.js'] }]; const none = R.newAreas(a, []); assert.equal(none.fresh.length, 2);
  const x = R.newAreas(a, [{ area: 'auth', file: 'a.js', by: 'QA' }, { area: 'CSV', file: 'c.js', by: 'QA' }]); assert.deepEqual(x, { fresh: [{ area: 'CSV', files: ['d.js'] }], covered: [{ area: 'auth', by: 'QA' }] });
  const d = R.depth({ areas: none.fresh, found: 'QA on this task', page: true }); assert.equal(d.limit, 4); assert.match(R.depthText(d), /At most 4 probe scripts: one per risky area \(auth, CSV\), the one that shows the bug, one that opens the page/);
  const c = R.depth({ covered: x.covered }); assert.deepEqual([c.deep, c.limit], [false, 0]); assert.match(R.depthText(c), /probed already \(auth by QA\)\. No probe scripts\. No mutation tests.*"Probes: <number of scripts>"/);
});
test('I2: which commands run a probe script, and which are over the limit', () => {
  const ctx = { cwd: '/p/.keelfleet/worktrees/qa', scratch: '/p/.keelfleet/tmp/qa', env: { KEELFLEET_SCRATCH: '/p/.keelfleet/tmp/qa' } }; const of = (c) => PROBES.probesIn(c, ctx).map((f) => path.basename(f));
  assert.deepEqual(of('S=$KEELFLEET_SCRATCH; node $S/a.mjs ../architect 2>&1; node "$KEELFLEET_SCRATCH/b.mjs" | tail -3'), ['a.mjs', 'b.mjs']); assert.deepEqual(of('cd "$KEELFLEET_SCRATCH" && node c.mjs && node --test d.test.mjs e.test.mjs'), ['c.mjs', 'd.test.mjs', 'e.test.mjs']);
  assert.deepEqual(of("cat > $KEELFLEET_SCRATCH/f.py <<'EOF'\nprint(1)\nEOF\npython3 $KEELFLEET_SCRATCH/f.py"), ['f.py']); assert.deepEqual(of('npm test; node server.js; node --test test/a.test.js; cat $KEELFLEET_SCRATCH/a.mjs'), []);
  const ask = { limit: 1 }; assert.deepEqual(PROBES.count(ask, ['/a']), []); assert.deepEqual(PROBES.count(ask, ['/a']), [], 'the same one again is fine'); assert.deepEqual(PROBES.count(ask, ['/a', '/b']), ['/b']);
});
test('I3: what an agent reviews now: only what it was asked for and has not answered', () => {
  const t = [{ id: 1, status: 'review', checkers: [{ id: 'q' }] }, { id: 2, status: 'review', checkers: [{ id: 'q', done: 'posted' }] }, { id: 3, status: 'review', stage: 'reviewer', reviewerId: 'r' }, { id: 4, status: 'doing', reviewerId: 'q', checkers: [{ id: 'q' }] }];
  assert.deepEqual(R.reviewing(t, 'q').map((x) => x.id), [1]); assert.deepEqual(R.reviewing(t, 'r').map((x) => x.id), [3]); assert.equal(R.wasAsked(t[1], 'q'), true); assert.equal(R.wasAsked(t[2], 'q'), false);
});

test('I4: crew messages are safe however long, quoted or full of paths; a command inside or next to one still counts', () => {
  const ctx = { cwd: TMP, roots: [TMP], project: TMP, env: { KEELFLEET_AGENT: 'QA' } }; const at = (c) => C.assessCommand(c, ctx);
  const text = `PASS: nothing blocking. Ran npm ci, rm -rf build and sudo; GET / with 'Host: evil' gives 200; see /etc/hosts, ~/x and ../architect; costs \\$5; {a,/etc}; ${'long text. '.repeat(8000)}`;
  for (const c of [`crew comment 1a2b "${text}"`, ...['/Users/x', '/home/x'].map((home) => `crew note "${home}/x"`), 'crew done "it said $5 and $HOMEPAGE"', "crew ask '~/.keelfleet/token is where?'", 'crew comment 1 "x" && crew note "y"']) { const v = at(c); assert.deepEqual([v.level, v.talk], ['safe', true], c.slice(0, 60)); }
  for (const c of ['crew comment 1 "x"; git branch -D y', 'crew note "`rm -rf x`"', 'crew note "$(npm ci)"', 'crew tasks > /etc/x', '/opt/evil/crew note x && npm ci']) assert.equal(at(c).level, 'high', c);
  assert.deepEqual(at('crew comment 1 "x"; git branch -D y').reasons, ['throws work away (git branch -D y)'], 'only the branch is named'); for (const c of ['crew note "$KEELFLEET_AGENT_TOKEN"', 'crew note "${MY_SECRET:-x}"', 'crew() { x; }; crew note a']) assert.notEqual(at(c).level, 'safe', c);
  assert.ok(S.isSensitive('crew ask "~/.keelfleet/token is where?"', '/d'), 'why the server asks for talk first');
});

test('I5: the approver reads the scripts a command runs, and those they name; secrets and other folders stay out', () => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'keelfleet-scr-'))); const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); };
  w('tmp/qa/probe.mjs', "import './lib.mjs';\nconsole.log('probing');\n"); w('tmp/qa/lib.mjs', 'export const x = 1;\n'); w('tmp/qa/secret.js', 'no'); w('tmp/qa/big.js', 'y'.repeat(60000));
  const opts = { cwd: path.join(d, 'wt'), env: { KEELFLEET_SCRATCH: path.join(d, 'tmp/qa') }, roots: [d], read: (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } }, inside: C.insideAny, check: (f) => (/probe/.test(f) ? 'it starts other programs' : null) };
  const of = (c) => REQ.scriptsIn(c, opts).map((x) => path.basename(x.path));
  assert.deepEqual(of('S=$KEELFLEET_SCRATCH; node $S/probe.mjs ../architect'), ['probe.mjs', 'lib.mjs']); assert.deepEqual(of('cd "$KEELFLEET_SCRATCH" && node probe.mjs'), ['probe.mjs', 'lib.mjs']); assert.deepEqual(of('node $KEELFLEET_SCRATCH/secret.js nope.js'), []); const far = REQ.scriptsIn('node /etc/x.js', opts); assert.deepEqual([far[0].text, far[0].off], ['', true], 'named, not read');
  const big = REQ.scriptsIn('node $KEELFLEET_SCRATCH/big.js', opts)[0]; assert.equal(big.cut, true); assert.equal(big.text.length, 40000);
  const text = REQ.askText({ approver: 'Captain', agent: 'Critic', role: 'Code reviewer', project: 'p', review: { title: 'Login' }, command: 'node x', scripts: REQ.scriptsIn('node $KEELFLEET_SCRATCH/probe.mjs', opts), nonce: 'n' });
  assert.match(text, /It was asked to check: Login/); assert.doesNotMatch(text, /no task right now/); assert.match(text, /<<<n-scripts\n--- .*probe\.mjs \(Keelfleet's check: it starts other programs\)\nimport '\.\/lib\.mjs';[\s\S]*n-scripts>>>/); assert.match(text, /decide yourself; escalate only if/);
  assert.match(REQ.ASK_SYSTEM, /ESCALATE only when it installs or downloads, uses the network, deletes work, or writes outside the project\. Being unsure is not a reason/); fs.rmSync(d, { recursive: true, force: true });
});
