// The chat adapter for CLIs that speak ACP (Gemini CLI, OpenCode), against a fake CLI process for each.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawn } = require('node:child_process');
const CHAT = require('../lib/chat');
const FAKE = path.join(__dirname, 'fake-acp.js');
const OPTS = { gemini: { label: 'Gemini CLI', titleIsCommand: true }, opencode: { label: 'OpenCode', major: 1, modelInProtocol: true } };

// Runs the fake CLI behind a real adapter, the way the server does.
function talk(as, { args = [], ...opts } = {}) {
  const a = CHAT.createAdapter('acp', { cwd: '/w', ...OPTS[as], ...opts });
  const child = spawn(process.execPath, [FAKE, '--as', as, ...args], { stdio: ['pipe', 'pipe', 'ignore'] });
  const t = { a, child, events: [], actions: [], wrote: [], write(r) { for (const w of r.writes) { t.wrote.push(JSON.parse(w)); child.stdin.write(`${w}\n`); } } };
  let buf = ''; let wake = () => {};
  child.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const r = a.onLine(buf.slice(0, i)); buf = buf.slice(i + 1); t.events.push(...r.events); t.actions.push(...r.actions); t.write(r); } wake(); });
  t.until = async (f, what) => { const end = Date.now() + 8000; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise((r) => { wake = r; setTimeout(r, 100); }); } };
  t.ended = (n = 1) => t.until(() => t.actions.filter((x) => x.type === 'turn' && x.state === 'end').length >= n, `turn ${n} to end`);
  t.perm = () => t.until(() => t.actions.find((x) => x.type === 'permission'), 'a permission request');
  t.write(a.start());
  return t;
}
const using = (as, opts, f) => async () => { const t = talk(as, opts); try { await f(t); } finally { t.child.kill(); } };

for (const as of ['gemini', 'opencode']) {
  test(`${as}: streamed pieces become one reply, and messages wait for their turn`, using(as, {}, async (t) => {
    t.write(t.a.send('hello there')); t.write(t.a.send('second message'));
    assert.equal(t.a.queued, 2, 'nothing is sent before the conversation is open');
    await t.ended(2);
    assert.deepEqual(t.events.filter((e) => e.type === 'message').map((e) => e.text), ['echo: hello there', 'echo: second message']);
    assert.equal(t.wrote.filter((w) => w.method === 'session/prompt').length, 2);
    assert.ok(t.actions.some((x) => x.type === 'session' && /^ses_/.test(x.id)));
  }));

  test(`${as}: a permission request carries the whole command; allowing it says "once", never "always"`, using(as, {}, async (t) => {
    const cmd = `echo ${'long '.repeat(60)}&& echo end`;
    t.write(t.a.send(`!perm ${cmd}`));
    const p = await t.perm();
    assert.equal(p.command, cmd); assert.equal(p.tool, 'command'); assert.ok(p.sensitiveText.includes(cmd));
    t.write(t.a.answer(p.key, true)); await t.ended();
    assert.deepEqual(t.wrote.find((w) => w.result).result.outcome, { outcome: 'selected', optionId: as === 'gemini' ? 'proceed_once' : 'once' });
    const call = t.events.find((e) => e.type === 'tool_call'); const res = t.events.find((e) => e.type === 'tool_result');
    assert.equal(call.command, cmd); assert.equal(res.toolId, call.toolId); assert.equal(res.ok, true); assert.match(res.text, /end/);
    assert.equal(t.events.filter((e) => e.type === 'tool_call').length, 1, 'shown once, however many updates arrive');
  }));

  test(`${as}: denying stops the command and lets the agent carry on`, using(as, {}, async (t) => {
    t.write(t.a.send('!perm rm -rf build')); const p = await t.perm();
    t.write(t.a.answer(p.key, false)); await t.ended();
    assert.equal(t.events.find((e) => e.type === 'tool_result').denied, true);
    assert.ok(t.events.some((e) => e.type === 'message' && /not allowed/.test(e.text)));
    assert.deepEqual(t.a.answer(p.key, true).writes, [], 'a second answer does nothing');
  }));

  test(`${as}: interrupting ends the turn and answers what was still open`, using(as, {}, async (t) => {
    t.write(t.a.send('!hang')); await t.until(() => t.wrote.some((w) => w.method === 'session/prompt'), 'the prompt');
    t.write(t.a.interrupt()); await t.ended();
    t.write(t.a.send('!perm echo x')); await t.perm();
    t.write(t.a.interrupt()); await t.ended(2);
    assert.deepEqual(t.wrote.filter((w) => w.result).pop().result, { outcome: { outcome: 'cancelled' } });
    assert.equal(t.a.busy, false);
  }));

  test(`${as}: resuming keeps the conversation and does not repeat old replies`, using(as, { threadId: 'ses_old' }, async (t) => {
    t.write(t.a.send('go on')); await t.ended();
    assert.equal(t.a.resumed, true);
    assert.ok(t.wrote.some((w) => w.method === (as === 'gemini' ? 'session/load' : 'session/resume')));
    assert.deepEqual(t.events.filter((e) => e.type === 'message').map((e) => e.text), ['echo: go on']);
  }));

  test(`${as}: editing a file outside the folder names that file`, using(as, {}, async (t) => {
    t.write(t.a.send('!edit /etc/hosts')); const p = await t.perm();
    assert.equal(p.tool, 'edit'); assert.equal(p.input.path, '/etc/hosts'); assert.equal(p.command, undefined);
    t.write(t.a.answer(p.key, false)); await t.ended();
  }));
}

test('gemini: a conversation that is gone starts a new one and says so', using('gemini', { threadId: 'gone' }, async (t) => {
  t.write(t.a.send('hi')); await t.ended();
  assert.ok(t.actions.some((x) => x.type === 'lost')); assert.equal(t.a.resumed, false);
}));

test('opencode: a version whose permission settings are unknown is refused before anything is sent', using('opencode', { args: ['--version-is', '2.0.1'] }, async (t) => {
  t.write(t.a.send('hi'));
  const bad = await t.until(() => t.actions.find((x) => x.type === 'bad'), 'a refusal');
  assert.equal(bad.fatal, true); assert.match(bad.why, /OpenCode 2\.0\.1 is not supported in chat yet/);
  assert.deepEqual(t.wrote.map((w) => w.method), ['initialize']);
}));

test('opencode: the chosen model is set through the protocol, before the first message', using('opencode', { model: 'cohere/command-r-plus' }, async (t) => {
  t.write(t.a.send('hi')); await t.ended();
  const m = t.wrote.map((w) => w.method);
  assert.ok(m.indexOf('session/set_model') > 0 && m.indexOf('session/set_model') < m.indexOf('session/prompt'));
}));

// Messages the fake CLI never sends.
const open = (opts) => { const a = CHAT.createAdapter('acp', { cwd: '/w', ...opts }); a.start(); const feed = (o) => a.onLine(JSON.stringify({ jsonrpc: '2.0', ...o }));
  feed({ id: 1, result: { protocolVersion: 1, agentInfo: { version: '1.0.0' }, agentCapabilities: {} } }); feed({ id: 2, result: { sessionId: 'S' } }); return { a, feed }; };

test('a run request without a readable command has no command, so it is rated high', () => {
  const { feed } = open(OPTS.opencode);
  const p = feed({ id: 9, method: 'session/request_permission', params: { sessionId: 'S', toolCall: { toolCallId: 't', title: 'bash', kind: 'execute', rawInput: {} }, options: [] } }).actions[0];
  assert.equal(p.tool, 'command'); assert.equal(p.command, undefined);
  assert.equal(require('../lib/cmdrisk').assess(p, { project: '/w', cwd: '/w', roots: ['/w'] }).level, 'high');
});

test('when only "always" is offered, allowing is refused rather than made permanent', () => {
  const { a, feed } = open(OPTS.gemini);
  const p = feed({ id: 9, method: 'session/request_permission', params: { toolCall: { toolCallId: 't', title: 'ls', kind: 'execute' }, options: [{ optionId: 'x', kind: 'allow_always', name: 'Always' }] } }).actions[0];
  assert.deepEqual(JSON.parse(a.answer(p.key, true).writes[0]).result, { outcome: { outcome: 'cancelled' } });
});

test('unknown requests get an error, another protocol version is refused, and a failed turn says why', () => {
  const { a, feed } = open(OPTS.gemini);
  assert.equal(JSON.parse(feed({ id: 5, method: 'fs/read_text_file', params: {} }).writes[0]).error.code, -32601);
  a.send('hi'); const r = feed({ id: 3, error: { code: 429, message: 'You exceeded your usage limit' } });
  assert.match(r.events[0].text, /usage limit/); assert.ok(r.actions.some((x) => x.type === 'limit')); assert.equal(a.busy, false);
  const b = CHAT.createAdapter('acp', { ...OPTS.gemini }); b.start();
  assert.match(b.onLine(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 2 } })).actions[0].why, /version 2/);
});
