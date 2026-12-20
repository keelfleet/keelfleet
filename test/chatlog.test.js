// Chat history (lib/chatlog.js) and the chat settings in lib/engines.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createChatLog } = require('../lib/chatlog');
const E = require('../lib/engines');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-chatlog-'));

test('history survives a restart, updates keep the newest copy, and the file is private', () => {
  const dir = tmp();
  const log = createChatLog(dir);
  const e1 = log.append('abc1', { type: 'message', role: 'you', text: 'hi' });
  const e2 = log.append('abc1', { type: 'permission_request', status: 'open' });
  log.update('abc1', e2.id, { status: 'answered', answer: 'Allowed', by: 'You' });
  const again = createChatLog(dir).get('abc1');
  assert.deepEqual(again.map((e) => e.id), [e1.id, e2.id]);
  assert.equal(again[1].status, 'answered');
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'abc1.chat.jsonl')).mode & 0o777, 0o600);
});

test('only the newest events are kept, a large file is rewritten, and a torn line is skipped', () => {
  const dir = tmp();
  const log = createChatLog(dir, { keep: 5, maxFile: 2000 });
  for (let i = 0; i < 40; i++) log.append('abc2', { type: 'message', role: 'agent', text: `m${i} ${'x'.repeat(50)}` });
  assert.deepEqual(log.get('abc2').map((e) => e.text.split(' ')[0]), ['m35', 'm36', 'm37', 'm38', 'm39']);
  assert.ok(fs.statSync(path.join(dir, 'abc2.chat.jsonl')).size <= 2000 + 200);
  fs.appendFileSync(path.join(dir, 'abc2.chat.jsonl'), '{"id":"torn","ty');
  assert.equal(createChatLog(dir, { keep: 5 }).get('abc2').length, 5);
});

test('an agent id that is not hex never names a file, and forget removes the history', () => {
  const dir = tmp();
  const log = createChatLog(dir);
  log.append('../evil', { type: 'message', text: 'x' });
  assert.deepEqual(fs.readdirSync(dir), []);
  log.append('abc3', { type: 'message', text: 'x' });
  log.forget('abc3');
  assert.deepEqual(log.get('abc3'), []);
  assert.equal(fs.existsSync(path.join(dir, 'abc3.chat.jsonl')), false);
});

test('chat commands keep the terminal\'s safety flags; Codex chat is the app server', () => {
  const en = E.loadEngines(tmp());
  const ctx = { keelfleetDir: '/p/.keelfleet', dataDir: '/home/u/.keelfleet', cwd: '/p', model: 'sonnet' };
  const c = E.commandFor(en.claude, { mode: 'chat', ctx });
  for (const flag of ['--input-format stream-json', '--output-format stream-json', '--permission-prompt-tool stdio', "--add-dir '/p/.keelfleet'", '--disallowedTools', '--allowedTools', "--model 'sonnet'"]) assert.ok(c.includes(flag), flag);
  assert.ok(!c.includes('--dangerously'), 'never skips permissions');
  assert.match(E.commandFor(en.claude, { mode: 'chat', ctx, session: 'S1' }), /--resume 'S1'/);
  assert.match(E.commandFor(en.claude, { mode: 'chat', ctx, continueLast: true }), /stream-json --verbose --permission-prompt-tool stdio --continue /);
  assert.match(E.commandFor(en.claude, { resume: true, ctx, session: 'S1' }), /^claude --resume 'S1' /, 'back in the terminal, the chat\'s conversation');
  assert.equal(E.commandFor(en.codex, { mode: 'chat', ctx }), "codex app-server -c 'tool_output_token_limit=4000'", 'model and folders go through the protocol');
  assert.match(E.commandFor(en.codex, { resume: true, ctx, session: 'T1' }), /^codex resume 'T1'/);
});

test('which engines can chat, and the switches that turn chat off', () => {
  const dir = tmp();
  let en = E.loadEngines(dir);
  assert.equal(E.chatSupport(en.claude, null), null);
  assert.equal(E.chatSupport(en.codex, 'Commands:\n  app-server  Run the app server'), null);
  assert.match(E.chatSupport(en.codex, 'Commands:\n  exec'), /doesn't support chat mode/);
  assert.equal(E.chatSupport(en.gemini, null), null);
  assert.equal(E.chatSupport(en.opencode, null), null);
  assert.match(E.chatSupport({ label: 'My CLI' }, null), /My CLI has no chat mode .* runs in a terminal/);
  // An engines.json that replaces the terminal command keeps that engine in the terminal, unless it gives chatStart too.
  fs.writeFileSync(path.join(dir, 'engines.json'), JSON.stringify({ claude: { start: 'claude --my-flag' }, codex: { chatStart: 'my-codex app-server' }, chat: false }));
  en = E.loadEngines(dir);
  assert.match(E.chatSupport(en.claude, null), /sets its own Claude Code command/);
  assert.equal(E.chatSupport(en.codex, 'no app-server here'), null, 'its own chat command is trusted');
  assert.equal(en.chat, undefined, '"chat": false is a setting, not an engine');
  assert.deepEqual(E.chatAllowedByConfig(dir, {}), { on: false, why: 'Chat is turned off in engines.json ("chat": false).' });
  assert.equal(E.chatAllowedByConfig(tmp(), { KEELFLEET_CHAT: 'off' }).on, false);
  assert.equal(E.chatAllowedByConfig(tmp(), {}).on, true);
});

test('a Claude chat that cannot find its session counts as a lost conversation', () => {
  assert.ok(E.lostConversation('No conversation found with session ID: 1234'));
  assert.ok(E.lostConversation('No conversation found to continue'));
});

test('your own chat command is used to resume and continue too', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'engines.json'), JSON.stringify({ claude: { chatStart: 'my-claude {flags}' } }));
  const en = E.loadEngines(dir);
  const ctx = { keelfleetDir: '/p/.keelfleet', dataDir: '/d', cwd: '/p' };
  assert.match(E.commandFor(en.claude, { mode: 'chat', ctx, session: 'S' }), /^my-claude --resume 'S' --add-dir/);
  assert.match(E.commandFor(en.claude, { mode: 'chat', ctx, continueLast: true }), /^my-claude --continue --add-dir/);
});
