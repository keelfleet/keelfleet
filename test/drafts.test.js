// M4: half-typed text survives a dashboard rebuild (lib/drafts.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const DR = require('../lib/drafts');

function field(key, value) {
  return { dataset: { draft: key }, value, selectionStart: null, selectionEnd: null, focused: false,
    focus() { this.focused = true; }, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } };
}
function container(fields) { return { fields, querySelectorAll: () => container.cur.fields }; }

test('values and focus come back after the fields are rebuilt', () => {
  const answer = field('question:q1', 'Use port 80'); answer.selectionStart = 4; answer.selectionEnd = 8;
  const lesson = field('lesson:l1', 'edited lesson');
  const box = container([answer, lesson]); container.cur = box;
  // the rebuild makes new, empty fields (and drops one, adds another)
  const newAnswer = field('question:q1', ''), newOther = field('review:t9', '');
  const focused = DR.keep(box, () => { container.cur = { fields: [newAnswer, newOther] }; }, answer);
  assert.equal(newAnswer.value, 'Use port 80');
  assert.equal(newOther.value, '', 'a new field starts empty');
  assert.equal(focused, newAnswer); assert.ok(newAnswer.focused);
  assert.deepEqual([newAnswer.selectionStart, newAnswer.selectionEnd], [4, 8]);
});

test('fields without a draft key are ignored; nothing focused stays unfocused', () => {
  const plain = { dataset: {}, value: 'x' };
  const saved = DR.save([plain, field('a', '1')], null);
  assert.deepEqual(saved, { values: { a: '1' }, focus: null });
  const n = field('a', '');
  assert.equal(DR.restore(saved, [n]), null);
  assert.equal(n.value, '1'); assert.equal(n.focused, false);
});
