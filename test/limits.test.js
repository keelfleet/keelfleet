// L5 and L10: limits on agent text, and constant-time token checks. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { tooLong, LIMITS } = require('../lib/limits');
const { sameToken } = require('../lib/secrets');

test('tooLong: crew text, titles and details have limits', () => {
  assert.equal(tooLong('comment', { text: 'x'.repeat(LIMITS.text.comment) }), null);
  assert.match(tooLong('comment', { text: 'x'.repeat(LIMITS.text.comment + 1) }), /crew comment takes at most 4000/);
  assert.match(tooLong('ask', { text: 'x'.repeat(5000) }), /at most 4000/);
  assert.equal(tooLong('note', { text: 'x'.repeat(5000) }), null, 'notes may be longer');
  assert.match(tooLong('note', { text: 'x'.repeat(9000) }), /at most 8000/);
  assert.match(tooLong('task.add', { title: 'x'.repeat(201) }), /titles are at most 200/);
  assert.match(tooLong('task.add', { title: 'ok', detail: 'x'.repeat(4001) }), /details are at most 4000/);
  assert.equal(tooLong('team', {}), null);
  assert.equal(tooLong('tasks', undefined), null);
});

test('sameToken: equal tokens only, never empty or missing ones', () => {
  assert.equal(sameToken('abc123', 'abc123'), true);
  assert.equal(sameToken('abc124', 'abc123'), false);
  assert.equal(sameToken('abc', 'abc123'), false, 'different lengths');
  assert.equal(sameToken('', ''), false);
  assert.equal(sameToken(undefined, 'abc'), false);
  assert.equal(sameToken('abc', undefined), false);
});

test('M10: the access link or token is read from what you paste, and removed from the address', () => {
  const AX = require('../lib/access');
  assert.equal(AX.tokenFromInput('http://127.0.0.1:4777/?token=FAKE-TEST-TOKEN'), 'FAKE-TEST-TOKEN');
  assert.equal(AX.tokenFromInput('  FAKE-TEST-TOKEN '), 'FAKE-TEST-TOKEN');
  assert.equal(AX.tokenFromInput('http://x/?view=dev&token=FAKE-TEST-TOKEN#t'), 'FAKE-TEST-TOKEN');
  assert.equal(AX.tokenFromInput('not a token!'), '');
  assert.equal(AX.tokenFromInput(''), '');
  assert.equal(AX.urlWithoutToken('http://h:1/?token=abc&view=dev#x'), '/?view=dev#x');
  assert.equal(AX.urlWithoutToken('http://h:1/?token=abc'), '/');
  assert.equal(AX.tokenInUrl('http://h:1/#token=abc'), 'abc'); assert.equal(AX.tokenInUrl('http://h:1/?token=abc#x'), 'abc'); assert.equal(AX.tokenInUrl('http://h:1/#token=%'), ''); assert.equal(AX.tokenInUrl('http://h:1/'), '');
  assert.equal(AX.urlWithoutToken('http://h:1/?view=dev#token=abc'), '/?view=dev'); assert.equal(AX.tokenFromInput('http://127.0.0.1:4777/#token=FAKE-TEST-TOKEN'), 'FAKE-TEST-TOKEN');
});
