// M5–M7: keeping state small, pruning old data, and git without blocking. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const SLIM = require('../lib/slim');
const G = require('../lib/git');
const E = require('../lib/engines');

test('slimTask keeps the latest comments, clips long texts and counts them all', () => {
  const comments = Array.from({ length: 50 }, (_, i) => ({ by: 'x', text: i === 49 ? 'y'.repeat(5000) : `c${i}` }));
  const t = { id: 't1', title: 'T', summary: 's'.repeat(3000), comments };
  const s = SLIM.slimTask(t);
  assert.equal(s.commentCount, 50);
  assert.equal(s.comments.length, SLIM.MAX_COMMENTS);
  assert.equal(s.comments[0].text, 'c30');
  assert.equal(s.comments.at(-1).text.length, SLIM.MAX_TEXT + 1);
  assert.equal(s.summary.length, SLIM.MAX_TEXT + 1);
  assert.equal(t.comments.length, 50, 'the stored task is not changed');
  assert.equal(t.comments[49].text.length, 5000);
  assert.deepEqual(SLIM.slimTask({ id: 'a' }).comments, []);
});

test('pruneState drops old events and closed prompts, never open ones', () => {
  const now = 10 * 864e5;
  const state = {
    events: Array.from({ length: SLIM.MAX_EVENTS + 500 }, (_, i) => ({ id: i })),
    prompts: [
      { id: 'open-old', status: 'open', at: 0 },
      { id: 'closed-old', status: 'closed', at: 0, closedAt: 1 },
      ...Array.from({ length: SLIM.MAX_CLOSED_PROMPTS + 50 }, (_, i) => ({ id: `recent${i}`, status: 'answered', closedAt: now - 1000 + i })),
    ],
  };
  const removed = SLIM.pruneState(state, now);
  assert.equal(state.events.length, SLIM.MAX_EVENTS);
  assert.equal(state.events[0].id, 500, 'the newest events are kept');
  assert.ok(state.prompts.some((p) => p.id === 'open-old'));
  assert.ok(!state.prompts.some((p) => p.id === 'closed-old'));
  assert.equal(state.prompts.filter((p) => p.status !== 'open').length, SLIM.MAX_CLOSED_PROMPTS);
  assert.ok(state.prompts.some((p) => p.id === `recent${SLIM.MAX_CLOSED_PROMPTS + 49}`), 'the newest closed prompts are kept');
  assert.equal(removed, 500 + 1 + 50);
  assert.equal(SLIM.pruneState(state, now), 0);
});

test('tryGitAsync gives the same answers as tryGit, without blocking', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kf-git-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  let ticked = false; setImmediate(() => { ticked = true; });
  const p = G.tryGitAsync(dir, ['status', '--porcelain']);
  const r = await p;
  assert.ok(ticked, 'the event loop ran while git did');
  assert.deepEqual(r, G.tryGit(dir, ['status', '--porcelain']));
  const bad = await G.tryGitAsync(dir, ['rev-parse', '--verify', 'nope']);
  assert.equal(bad.ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('warmHelp fills the --help cache so codex flags are read without a blocking call', async () => {
  const h = await E.warmHelp('definitely-not-a-cli-xyz');
  assert.equal(typeof h, 'string');
  assert.equal(await E.warmHelp('definitely-not-a-cli-xyz'), h, 'cached');
});
