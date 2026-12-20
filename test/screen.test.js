// M12: permission-prompt detection (lib/screen.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const SC = require('../lib/screen');

const READY = /for shortcuts/;
const claudePrompt = [
  'Bash command',
  '  npm install left-pad',
  'Do you want to proceed?',
  '❯ 1. Yes',
  "  2. Yes, and don't ask again for npm install commands",
  '  3. No, and tell Claude what to do differently (esc)',
  '',
  'Esc to cancel',
].join('\n');

test('a CLI permission prompt at the bottom of the screen is detected, with the command it is about', () => {
  const b = SC.detectBlock(`some earlier output\n${claudePrompt}\n\n`, { ready: READY });
  assert.equal(b.kind, 'prompt');
  assert.deepEqual(b.options.map((o) => o.n), ['1', '2', '3']);
  assert.match(b.question, /Do you want to proceed\? Command: .*npm install left-pad/);
});

test('the same text printed by an agent\'s command, with the CLI\'s input box below it, is not a prompt', () => {
  const spoof = `${claudePrompt}\n\n> \n? for shortcuts\n`;
  assert.equal(SC.detectBlock(spoof, { ready: READY }), null);
});

test('options far above the bottom of the screen are not a prompt', () => {
  const far = `${claudePrompt}\n${Array.from({ length: 10 }, (_, i) => `log line ${i}`).join('\n')}\n`;
  assert.equal(SC.detectBlock(far, { ready: READY }), null);
});

test('options must be numbered 1, 2, 3…', () => {
  const odd = 'Do you want to proceed?\n  3. Maybe\n  4. Later\nEsc to cancel\n';
  assert.equal(SC.detectBlock(odd), null);
  const list = 'Steps done:\n 1. built\n 2. tested\nAll good.\n';
  assert.equal(SC.detectBlock(list), null, 'a numbered list without a prompt hint');
});

test('a hint far from the options does not make a list a prompt', () => {
  const t = ['Do you want coffee?', ...Array.from({ length: 12 }, (_, i) => `note ${i}`), ' 1. first', ' 2. second', ''].join('\n');
  assert.equal(SC.detectBlock(t), null);
});

test('sign-in screens are detected', () => {
  const b = SC.detectBlock('Error: Invalid API key · Please run /login\n');
  assert.equal(b.kind, 'login');
});

test('unnumbered menus with a cursor are detected', () => {
  const t = 'Do you trust the files in this folder?\n\n ❯ Yes, proceed\n   No, exit\n\nEnter to confirm · Esc to exit\n';
  const b = SC.detectBlock(t);
  assert.equal(b.kind, 'prompt'); assert.ok(b.nav);
  assert.deepEqual(b.options.map((o) => o.label), ['Yes, proceed', 'No, exit']);
});

test('looksBlocked spots a waiting screen that detectBlock does not know', () => {
  assert.ok(SC.looksBlocked('Some new CLI wording\nApprove this edit? (y/n)\n'));
  assert.ok(SC.looksBlocked('Choose a theme\n> dark\nEnter to confirm\n'));
  assert.ok(!SC.looksBlocked('working…\n? for shortcuts\n'));
});
