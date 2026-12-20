// L1, L4, L12: docs-folder code, the same folder twice, slugs and ambiguous task ids. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const L = require('../lib/lookup');
const RISK = require('../lib/risk');

test('L12: slugs count up instead of growing -2-2', () => {
  assert.equal(L.uniqueSlug('dev', new Set()), 'dev');
  assert.equal(L.uniqueSlug('dev', new Set(['dev'])), 'dev-2');
  assert.equal(L.uniqueSlug('dev', new Set(['dev', 'dev-2'])), 'dev-3');
  assert.equal(L.uniqueSlug('dev', new Set(['dev', 'dev-2', 'dev-3', 'dev-2-2'])), 'dev-4');
});

test('L12: a task id prefix that matches several tasks is refused, not guessed', () => {
  const tasks = [{ id: 'abc111', projectId: 'p', title: 'One' }, { id: 'abc222', projectId: 'p', title: 'Two' }, { id: 'abc333', projectId: 'q', title: 'Elsewhere' }];
  assert.deepEqual(L.matchTasks(tasks, 'p', 'abc1').map((t) => t.id), ['abc111']);
  const both = L.matchTasks(tasks, 'p', 'abc');
  assert.equal(both.length, 2, 'other projects never match');
  assert.match(L.ambiguous(both, 'abc'), /"abc" matches 2 tasks: abc111 "One", abc222 "Two"\. Use more of the id\./);
  assert.equal(L.ambiguous(L.matchTasks(tasks, 'p', 'abc111'), 'abc111'), null);
  assert.deepEqual(L.matchTasks(tasks, 'p', 'ab', 4), [], 'too short for crew');
  assert.deepEqual(L.matchTasks(tasks, 'p', ''), []);
  assert.equal(L.matchTasks([{ id: 'ab', projectId: 'p' }, { id: 'abc', projectId: 'p' }], 'p', 'ab').length, 1, 'an exact id wins');
});

test('L4: a folder and a symlink to it are the same folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kf-same-'));
  const real = path.join(dir, 'real'); fs.mkdirSync(real);
  const link = path.join(dir, 'link'); fs.symlinkSync(real, link);
  assert.ok(L.sameFolder(real, link));
  assert.ok(L.sameFolder(real, `${real}/`));
  assert.ok(L.sameFolder(real, path.join(real, 'x', '..')));
  assert.ok(!L.sameFolder(real, dir));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('L1: code in a docs folder is rated as code, not documentation', () => {
  const docs = RISK.assess({ files: [{ path: 'docs/guide.md', status: 'M', added: 3, deleted: 0, addedText: 'x' }] });
  assert.equal(docs.level, 'low');
  for (const f of ['docs/conf.py', 'docs/build.js', 'doc/plugin.ts']) {
    const r = RISK.assess({ files: [{ path: f, status: 'M', added: 3, deleted: 0, addedText: 'x' }] });
    assert.notEqual(r.level, 'low', `${f} must not be approved as docs`);
  }
  assert.equal(RISK.assess({ files: [{ path: 'docs/diagram.png', status: 'A', added: 0, deleted: 0, addedText: '' }] }).level, 'low');
});
