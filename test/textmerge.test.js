// H6: saving memory or lessons keeps what agents appended meanwhile (lib/textmerge.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { mergeEdit, hashOf } = require('../lib/textmerge');

const base = '# Memory\n- uses Postgres\n';

test('unchanged since loading: your edit is saved as is', () => {
  assert.deepEqual(mergeEdit(base, base, '# Memory\n- uses Postgres 16\n'), { text: '# Memory\n- uses Postgres 16\n' });
  assert.deepEqual(mergeEdit(base, base, ''), { text: '' }, 'clearing is allowed');
});

test('lines appended meanwhile are kept after your edit', () => {
  const added = '- deploys on Fridays  _(Builder, 2026-12-17)_\n';
  assert.deepEqual(mergeEdit(base, base + added, '# Memory\n- uses Postgres 16\n'), { text: `# Memory\n- uses Postgres 16\n${added}` });
  // your edit has no trailing newline
  assert.deepEqual(mergeEdit(base, base + added, '# Memory'), { text: `# Memory\n${added}` });
  // the loaded text had no trailing newline, and the append started with one
  assert.deepEqual(mergeEdit('# M', '# M\n- x\n', '# Mem'), { text: '# Mem\n- x\n' });
  // you already copied their line in
  assert.deepEqual(mergeEdit(base, base + added, `# Memory\n${added}`), { text: `# Memory\n${added}` });
  // a whitespace-only append is not worth keeping
  assert.deepEqual(mergeEdit(base, `${base}\n`, 'x'), { text: 'x' });
});

test('any other change since loading is a conflict', () => {
  assert.deepEqual(mergeEdit(base, '# Memory\n- uses MySQL\n', '# Memory\n- uses Postgres 16\n'), { conflict: true });
  assert.deepEqual(mergeEdit(base, '', 'mine'), { conflict: true }, 'emptied by someone else');
  assert.deepEqual(mergeEdit(base, `- first\n${base}`, 'mine'), { conflict: true }, 'prepended');
  // the same edit made twice is not a conflict
  assert.deepEqual(mergeEdit(base, 'same', 'same'), { text: 'same' });
});

test('hashOf is a stable sha256', () => {
  assert.equal(hashOf(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.notEqual(hashOf('a'), hashOf('b'));
});
