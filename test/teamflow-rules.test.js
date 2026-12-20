// The rules behind the team flow, as plain functions: which commands may run by themselves, who answers a
// permission request, which task comes next, findings, lessons, new work, the finish, and lines around cards.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parse } = require('../lib/shellparse');
const R = require('../lib/cmdrisk');
const AP = require('../lib/approvers');
const V = require('../lib/verdicts');
const F = require('../lib/flow');
const L = require('../lib/lessons');
const { newWork } = require('../lib/newwork');
const C = require('../lib/cards');
const UI = require('../lib/crewui');
const CH = require('../lib/chatui');
const { roleBrief, ROLES } = require('../lib/roles');

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-rules-')));
const wt = path.join(root, '.keelfleet', 'worktrees', 'builder');
fs.mkdirSync(path.join(wt, 'src'), { recursive: true });
fs.symlinkSync('/etc', path.join(wt, 'link'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const ctx = { cwd: wt, roots: [wt, path.join(root, '.keelfleet')], project: root, sharedFolder: false, scratch: path.join(root, '.keelfleet', 'tmp', 'builder'), env: { KEELFLEET_SCRATCH: path.join(root, '.keelfleet', 'tmp', 'builder'), HOME: '/home/someone' } };
const level = (cmd) => R.assessCommand(cmd, ctx).level;

test('A1: a chain of read-only commands inside the worktree is safe', () => {
  for (const c of ['ls -la', `cd ${wt} && ls`, 'cat src/a.js | head -20', "sed -n '1,40p' src/a.js", 'grep -rn "foo && rm -rf /" src', 'git status && git log --oneline -5 && git diff main', 'git show HEAD; git rev-parse HEAD', 'wc -l src/*.js', 'crew comments abc12345 && crew tasks', `cat ${root}/.keelfleet/memory.md`])
    assert.equal(level(c), 'safe', c);
});
test('A1: unknown values, writes outside, pipes into an interpreter and rm are never allowed by themselves', () => {
  for (const c of ['ls $(whoami)', 'ls `whoami`', 'cat a > /tmp/b', 'cat a | sh', 'cat a | python3', 'ls && rm a', 'ls; rm -rf src', 'cat "$(id)"', 'ls <(id)', 'ls & curl x.example'])
    assert.notEqual(level(c), 'safe', c);
});
test('A1: one part outside the allowlist, or one path outside the project, and the whole chain asks', () => {
  for (const c of ['ls && npm start', 'cat /etc/passwd', 'cat ../../../../secret', 'cat link/passwd', 'cat ~/.ssh/id_rsa', 'cd / && ls', 'cat {/etc/passwd,a}', 'git diff --output=/tmp/x', "sed -n 'w /tmp/x' a", 'rg --pre sh x', 'sed -i s/a/b/ /etc/hosts', 'find . -delete', 'find . -exec sh {} ;', 'git -c core.pager=sh log', 'FOO=1 PATH=. ls'])
    assert.notEqual(level(c), 'safe', c);
});
test('A1: the shell reader refuses what it cannot read', () => {
  for (const c of ['ls "unclosed', "ls 'x", 'ls $(', '']) { const p = parse(c); assert.ok(!p.ok || !p.commands.length, JSON.stringify(c)); assert.notEqual(level(c), 'safe'); }
  const p = parse('a "b c" && d | e'); assert.equal(p.ok, true); assert.equal(p.commands.length, 3);
});
test('A2: installs, downloads, npx, inline code, deletes and writes outside the project are high risk, with a reason', () => {
  for (const [c, kind] of [['npm ci', 'install'], ['cd src && npm install x', 'install'], ['pip install x', 'install'], ['npx -y left@latest', 'npx'], ['curl https://x.example/a', 'network'], ['node -e "1"', 'inline-code'], ["python3 - <<'PY'\nprint(1)\nPY", 'inline-code'], ['bash -c "ls"', 'inline-code'], ['rm -rf /tmp/x', 'delete'], ['rm a', 'delete'], ['touch /tmp/x', 'outside-write'], ['git worktree add $(mktemp -d)', 'outside-write'], ['echo hi > /tmp/x', 'outside-write'], ['git push origin main', null], ['sudo ls', 'system'], ['env npm ci', 'install'], ['xargs rm', 'delete']]) {
    const v = R.assessCommand(c, ctx); assert.equal(v.level, 'high', c); assert.ok(v.reasons.length, c); if (kind) assert.ok(v.kinds.includes(kind), `${c}: ${v.kinds}`);
  }
});
test('A2, A3: ordinary work, and the scratch folder, stay low risk', () => {
  for (const c of ['npm start', 'node test/a.js', 'git commit -m "x"', 'git switch -c other', 'mv src/a src/b']) assert.equal(level(c), 'low', c);
});
test('A11: sleep loops are recognised', () => {
  for (const c of ['while true; do crew tasks; sleep 30; done', 'for i in 1 2 3; do sleep 20; crew tasks; done', 'sleep 300 && crew tasks']) assert.ok(R.polls(c), c);
  for (const c of ['crew tasks', 'npm test', 'echo "sleep 300"']) assert.ok(!R.polls(c), c);
});

const team = [{ id: 'c', name: 'Captain', level: 'manager' }, { id: 'l', name: 'Architect', level: 'lead', roleKey: 'lead' }, { id: 'r', name: 'Critic', level: 'lead', roleKey: 'reviewer' }, { id: 'b', name: 'Builder', level: 'member' }];
const who = (o = {}) => { const r = AP.approverFor({ agent: team[3], team, live: () => true, ...o }); return r.id || r.to; };
test('A2, A4: low-risk requests go to the agent\'s lead, then the Captain; risky ones always to the human', () => {
  assert.equal(who(), 'l');
  assert.equal(who({ task: { assignedById: 'r' } }), 'r', 'the lead who gave it the task');
  assert.equal(who({ live: (i) => i === 'c' }), 'c', 'no lead running');
  assert.equal(who({ agent: team[1] }), 'c'); assert.equal(who({ agent: team[0] }), 'human');
  for (const o of [{ risk: 'high' }, { sensitive: true }, { kind: 'login' }, { route: 'human' }, { live: () => false }]) assert.equal(who(o), 'human', JSON.stringify(o));
});
test('A13: an unanswered request is asked again, moves on when its approver is gone, and ends up stuck with the human', () => {
  const p = { status: 'open', routedTo: 'lead', at: 0, toldAt: 0, tries: 1 }; const o = { approverLive: true, retryMs: 100, stuckMs: 400 };
  assert.equal(AP.nextStep(p, { ...o, now: 50 }), null);
  assert.equal(AP.nextStep(p, { ...o, now: 150 }), 'retry');
  assert.equal(AP.nextStep({ ...p, tries: 2 }, { ...o, now: 300 }), null);
  assert.equal(AP.nextStep({ ...p, tries: 2 }, { ...o, now: 450 }), 'stuck');
  assert.equal(AP.nextStep(p, { ...o, now: 10, approverLive: false }), 'reroute');
  assert.equal(AP.nextStep({ ...p, routedTo: 'human' }, { ...o, now: 9999 }), null);
});

test('A5, A6: one task at a time, in order; done closes the current task or asks which', () => {
  const t = (id, status, x = {}) => ({ id, title: id, agentId: 'b', status, ...x });
  assert.equal(F.holding([t('1', 'review')], 'b').id, '1'); assert.equal(F.holding([t('1', 'blocked'), t('2', 'doing', { top: true })], 'b'), null);
  assert.equal(F.nextFor([t('1', 'todo', { queuedAt: 2 }), t('2', 'todo', { queuedAt: 1 }), t('3', 'todo')], 'b').id, '2');
  assert.equal(F.nextFor([t('1', 'todo', { queuedAt: 1 }), t('2', 'todo', { queuedAt: 9, front: true })], 'b').id, '2');
  assert.equal(F.taskToClose([t('1', 'todo'), t('2', 'doing')], 'b').task.id, '2');
  assert.match(F.taskToClose([t('1', 'doing'), t('2', 'doing')], 'b').error, /2 tasks in progress/);
  assert.match(F.taskToClose([], 'b', t('1', 'todo')).error, /hasn't started/); assert.match(F.taskToClose([], 'z', t('1', 'doing')).error, /isn't yours/);
});
test('A9: a FAIL stays open until the same teammate posts PASS or the human settles it', () => {
  assert.equal(V.verdictOf('FAIL: npm test'), 'fail'); assert.equal(V.verdictOf('**PASS**: ok'), 'pass'); assert.equal(V.verdictOf('PASS/FAIL: see'), null); assert.equal(V.verdictOf('I will pass on this'), null);
  const c = (by, verdict, x) => ({ by, byId: by, verdict, text: verdict, ...x });
  assert.equal(V.openFails({ comments: [c('QA', 'fail'), c('Critic', 'pass')] }).length, 1, "someone else's PASS doesn't clear it");
  assert.equal(V.openFails({ comments: [c('QA', 'fail'), c('QA', 'pass')] }).length, 0);
  assert.equal(V.openFails({ comments: [c('QA', 'fail'), { by: 'You', settles: true }] }).length, 0);
  assert.match(V.approvalBlock({ id: 't', comments: [c('QA', 'fail')] }), /QA posted/);
});
test('A10: new work is told apart from questions and steering', () => {
  assert.equal(newWork('Please build a Walmart orders API'), 'Build a Walmart orders API');
  assert.ok(newWork('I need a CSV export for orders'));
  for (const s of ['How is it going?', 'yes', 'Show me a demo', 'Looks good, approve it', 'Stop the builder', '']) assert.equal(newWork(s), null, s);
});
test('A19, A21, A22: a project is complete only when nothing waits for you and everything is merged', () => {
  const st = (o) => F.projectProgress(o).state;
  assert.equal(st({}), 'empty'); assert.equal(st({ tasks: [{ status: 'doing' }] }), 'active');
  assert.equal(st({ tasks: [{ status: 'done' }, { status: 'review', stage: 'human' }] }), 'waiting');
  assert.equal(st({ tasks: [{ status: 'review', stage: 'merge' }] }), 'waiting');
  assert.equal(st({ tasks: [{ status: 'done' }], unmerged: [{}] }), 'unmerged'); assert.equal(st({ tasks: [{ status: 'done' }] }), 'completed');
  const m = F.finishMessage({ title: 'Orders API', report: { built: 'an API', tests: '12 pass', run: 'npm start', open: 'none' }, target: 'main', merged: ['Builder'] });
  for (const re of [/Destination reached: Orders API/, /an API/, /12 pass/, /npm start/, /Left open:\*\* nothing/, /Merged into main: Builder/]) assert.match(m, re);
});
test('A20: lessons that break the safety rules are recognised; repeating a rule is fine', () => {
  for (const s of ['Use throwaway clones in mktemp outside the repo', 'Run npm install before the tests', 'Use npx for one-off tools', 'Skip the review for docs', "Don't clone here. Use mktemp -d instead"]) assert.ok(L.conflicts(s).length, s);
  for (const s of ['Never write to /tmp', 'Use the PORT variable in the server', 'Run npm test before crew done']) assert.deepEqual(L.conflicts(s), [], s);
});
test('A7, A22: board wording: Managing, Waiting for you, next in line, not merged yet', () => {
  const ag = { b: { id: 'b', name: 'Builder', isolate: true, changes: { commits: 2 }, statusLine: { state: 'blocked' } } };
  const v = (t) => C.cardView({ id: 't', title: 'T', agentId: 'b', comments: [], ...t }, ag);
  assert.deepEqual([v({ status: 'doing', top: true }).status, v({ status: 'doing', top: true }).column], ['Managing', 'progress']);
  assert.equal(v({ status: 'review', stage: 'human' }).you, true);
  assert.equal(v({ status: 'todo', queuedAt: 1 }).note, 'Next in line for Builder'); assert.equal(v({ status: 'done' }).note, 'Not merged yet');
});
test('A14: the permission card says what, why, how risky, and who answers', () => {
  const f = CH.permFacts({ command: 'npm ci', detail: 'needs the packages', risk: 'high', reasons: ['installs packages'], routedTo: 'human' });
  assert.deepEqual([f.badge, f.why, f.who], ['High risk', 'needs the packages', 'Waiting for you.']); assert.match(f.reason, /Only you can answer it: it installs packages/);
  assert.match(CH.permFacts({ command: 'x', risk: 'low', routedTo: 'lead', approver: 'Architect' }).who, /Architect is handling/);
});
test('A17: a line is led around a card that stands in its way', () => {
  const cap = { x: 100, y: 0, w: 200, h: 80 }; const arch = { x: 100, y: 140, w: 200, h: 80 }; const b = { x: 100, y: 280, w: 200, h: 80 };
  const inside = (p, o) => p.x > o.x && p.x < o.x + o.w && p.y > o.y && p.y < o.y + o.h;
  assert.ok(UI.edgePath(b, cap).points.some((p) => inside(p, arch)), 'straight, it would cross');
  const e = UI.edgePath(b, cap, [arch]); assert.equal(e.around, true); assert.ok(!e.points.some((p) => inside(p, arch)));
  assert.ok(!UI.edgePath(b, arch, [cap]).around, 'a free way stays direct');
});
test('A3, A4, A6, A9, A11: the briefs tell agents the rules', () => {
  const brief = (roleKey) => JSON.stringify(ROLES[roleKey]);
  assert.match(brief('manager'), /Never poll/); assert.match(brief('manager'), /--tests/); assert.match(brief('lead'), /low-risk permission requests/); assert.match(brief('qa'), /FAIL blocks approval/);
  assert.equal(typeof roleBrief, 'function');
});
