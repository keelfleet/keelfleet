// Unit tests for the one-line agent status (lib/status.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const ST = require('../lib/status');

const screen = (...lines) => lines.join('\n');

test('reads Claude Code tool lines from the screen', () => {
  assert.equal(ST.readActivity(screen('> fix the build', '⏺ Bash(npm test)', '  ⎿  Running…', '✻ Pondering… (12s · esc to interrupt)')), 'running tests (npm test)');
  for (const home of ['/Users/x', '/home/x']) assert.equal(ST.readActivity(screen('⏺ Read(lib/screen.js)', '  ⎿  Read 83 lines', `⏺ Update(${home}/proj/src/app.js)`, '  ⎿  Updated with 3 additions')), 'editing src/app.js', home);
  assert.equal(ST.readActivity(screen('⏺ Bash(git status --porcelain)')), 'running git status --porcelain');
  assert.equal(ST.readActivity(screen('⏺ Grep(pattern: "foo")')), 'searching the code');
  assert.equal(ST.readActivity(screen('● WebFetch(https://example.com)')), 'researching on the web');
  assert.equal(ST.readActivity(screen('⏺ Mystery(x)')), 'using Mystery');
});

test('a reply after a tool call ends that tool; a spinner alone means thinking', () => {
  assert.equal(ST.readActivity(screen('⏺ Bash(npm test)', '  ⎿  ok', '⏺ All tests pass. Committing next.')), null);
  assert.equal(ST.readActivity(screen('⏺ Bash(npm test)', '⏺ All good.', '✶ Thinking… (3s · esc to interrupt)')), 'thinking');
  assert.equal(ST.readActivity(''), null);
  assert.equal(ST.readActivity(screen('Fake agent ready', '> ', '? for shortcuts')), null);
});

test('reads Codex and Gemini CLI tool lines', () => {
  assert.equal(ST.readActivity(screen('• Running pytest -q', '• Working (8s • esc to interrupt)')), 'running tests (pytest -q)');
  assert.equal(ST.readActivity(screen('• Edited src/export.py (+12 -3)')), 'editing src/export.py');
  assert.equal(ST.readActivity(screen('• Explored', '  └ Read server.js')), 'reading server.js');
  assert.equal(ST.readActivity(screen('│ ✓  Shell go test ./...')), 'running tests (go test ./...)');
  assert.equal(ST.readActivity(screen('│ ⊷  WriteFile cmd/main.go')), 'editing cmd/main.go');
});

test('durations are short and readable', () => {
  assert.equal(ST.duration(0), '0s');
  assert.equal(ST.duration(59_999), '59s');
  assert.equal(ST.duration(6 * 60e3), '6m');
  assert.equal(ST.duration(64 * 60e3), '1h 04m');
  assert.equal(ST.duration(27 * 3600e3), '1d 3h');
  assert.equal(ST.duration(-5), '0s');
});

const task = { id: 't1', title: 'Add CSV export', status: 'doing', assignedAt: 100 };
const live = { live: true, ready: true, working: false, lastOutputAt: 1000, startedAt: 10 };

test('describe: working shows task and what it is doing', () => {
  const d = ST.describe({ ...live, working: true, doing: task, activity: 'running tests (npm test)' });
  assert.equal(d.state, 'working');
  assert.deepEqual(ST.parts(d), ['Working', '"Add CSV export"', 'running tests (npm test)']);
  assert.equal(d.blocker, null);
});

test('describe: blockers, in priority order', () => {
  const prompt = { kind: 'prompt', question: 'Do you want to proceed? Command: rm -rf build', routedTo: 'captain', at: 500 };
  let d = ST.describe({ ...live, working: true, doing: task, prompt });
  assert.equal(d.state, 'blocked', 'a prompt outranks recent output');
  assert.equal(d.blocker.kind, 'permission');
  assert.equal(d.blocker.text, 'permission: "rm -rf build" (Captain deciding)', 'generic question is dropped, command kept');
  const long = ST.describe({ ...live, prompt: { kind: 'prompt', question: 'Do you want to allow reading from /a/very/long/path/that/goes/on/and/on/forever?' } });
  assert.match(long.blocker.text, /^permission: ".{47}…" \(needs you\)$/, 'long questions are clipped');
  assert.equal(d.anchor, 500);
  d = ST.describe({ ...live, prompt: { ...prompt, routedTo: 'human' } });
  assert.match(d.blocker.text, /\(needs you\)$/);
  assert.equal(ST.describe({ ...live, prompt: { kind: 'login', question: 'Please run /login' } }).blocker.text, 'needs sign-in');
  d = ST.describe({ ...live, doing: task, question: { text: 'Which CSV delimiter?', at: 700 } });
  assert.equal(d.blocker.text, 'needs your answer: "Which CSV delimiter?"');
  assert.equal(d.anchor, 700);
  assert.equal(ST.describe({ ...live, doing: task, limitHit: '98% of your 5-hour limit' }).blocker.kind, 'limit');
  assert.equal(ST.describe({ ...live, screenBlock: true }).blocker.kind, 'screen');
  assert.equal(ST.describe({ error: 'Ghost CLI is not installed', queued: false }).state, 'error');
  assert.equal(ST.describe({ queued: true }).blocker.kind, 'queued');
  d = ST.describe({ live: true, ready: false, startedAt: 42 });
  assert.equal(d.state, 'starting'); assert.equal(d.anchor, 42);
});

test('describe: review waits on the reviewer; a new doing task outranks an older review', () => {
  const review = { id: 't0', title: 'Old work', status: 'review', stageAt: 300 };
  let d = ST.describe({ ...live, review, reviewWaitingFor: 'tech lead review' });
  assert.deepEqual(ST.parts(d), ['In review', '"Old work"', 'waiting for tech lead review']);
  assert.equal(d.anchor, 300);
  d = ST.describe({ ...live, working: true, review, doing: task });
  assert.equal(d.state, 'working'); assert.equal(d.task.id, 't1');
});

test('describe: idle and stopped are anchored on last output; no task is said plainly', () => {
  let d = ST.describe({ ...live });
  assert.deepEqual(ST.parts(d), ['Idle', 'no task']);
  assert.equal(d.anchor, 1000);
  d = ST.describe({ live: false, doing: task, lastOutputAt: 900 });
  assert.deepEqual(ST.parts(d, { live: false }), ['Stopped', '"Add CSV export"']);
  assert.deepEqual(ST.parts(ST.describe({ live: false }), { live: false }), ['Stopped']);
});

test('tracker keeps "since" until state, task or blocker changes', () => {
  const tr = ST.makeTracker();
  const working = ST.describe({ ...live, working: true, doing: task, activity: 'reading a.js' });
  assert.equal(tr.since('a', working, 10_000), 10_000);
  const stillWorking = ST.describe({ ...live, working: true, doing: task, activity: 'editing a.js' });
  assert.equal(tr.since('a', stillWorking, 15_000), 10_000, 'a different activity is the same state');
  const other = ST.describe({ ...live, working: true, doing: { ...task, id: 't2' } });
  assert.equal(tr.since('a', other, 20_000), 20_000, 'new task restarts the clock');
  const idle = ST.describe({ ...live, lastOutputAt: 19_500 });
  assert.equal(tr.since('a', idle, 30_000), 19_500, 'idle counts from the last output');
  assert.equal(tr.since('b', working, 31_000), 31_000, 'agents are tracked separately');
  tr.forget('a');
  assert.equal(tr.since('a', working, 40_000), 40_000);
});

test('statusLine joins parts with a duration', () => {
  const d = ST.describe({ ...live, working: true, doing: task, activity: 'running tests (npm test)' });
  const sl = ST.statusLine(d, 1_000, 1_000 + 3 * 60e3);
  assert.equal(sl.text, 'Working · "Add CSV export" · running tests (npm test) · 3m');
  assert.equal(sl.state, 'working');
  assert.equal(sl.since, 1_000);
  const long = ST.describe({ ...live, doing: { id: 'x', title: 'A very long task title that keeps going and going and going' } });
  assert.ok(ST.parts(long)[1].length <= 42, 'task titles are clipped');
});

test('a paused agent says so, and who paused it, ahead of everything else', () => {
  const d = ST.describe({ paused: 'Captain', pausedAt: 50, live: false, doing: { id: 't1', title: 'Add CSV export' } });
  assert.deepEqual(ST.parts(d, { live: false }), ['Paused', '"Add CSV export"', 'paused by Captain']);
  assert.equal(d.anchor, 50);
  assert.equal(ST.describe({ paused: true, queued: true }).blocker.text, 'paused by the team');
});
