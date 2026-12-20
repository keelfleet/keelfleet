// End-to-end tests for the Chat view (docs/design-chat-view.md), on their own server (test/harness.js).
// "Claude Code" here is test/fake-structured.js, which speaks the same stream-json and permission protocol,
// so the real CLI never runs. Its terminal mode is test/fake-engine.js.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { WebSocket } = require('ws');
const { startServer, makeRepo, until, sleep, TMP } = require('./harness');

const FAKE_CHAT = path.join(__dirname, 'fake-structured.js');
const FAKE_TERM = path.join(__dirname, 'fake-engine.js');
const ARGV_LOG = path.join(fs.mkdtempSync(path.join(TMP, 'keelfleet-chat-')), 'argv.jsonl');
const TERM_LOG = path.join(path.dirname(ARGV_LOG), 'terminal.jsonl'); // the real arguments: what a log shows is cut to the width
// Claude Code, played by the fakes: chat mode, terminal mode, and resuming either.
// The real default chat command, with the fake in place of the claude binary: the flags under test are Keelfleet's own.
const DEFAULT_CHAT = require('../lib/engines').loadEngines(fs.mkdtempSync(path.join(TMP, 'keelfleet-noeng-'))).claude.chatStart;
const CLAUDE = {
  bin: 'node', chatStart: DEFAULT_CHAT.replace(/^claude /, `node ${FAKE_CHAT} `),
  start: `node ${FAKE_TERM} {flags}`, resume: `node ${FAKE_TERM} {flags}`, resumeSession: `node ${FAKE_TERM} --session {session} {flags}`, ready: 'for shortcuts',
};
const ENGINES = {
  claude: CLAUDE,
  // A CLI whose "structured" output is plain text: chat must fall back to the terminal.
  // The same with Claude Code itself, which Keelfleet checks in its terminal too.
  oldclaude: { ...CLAUDE, label: 'Old Claude', bin: 'claude', chat: 'claude', chatStart: `node ${FAKE_CHAT} --garbage {flags}`, automated: true },
  garbled: { ...CLAUDE, label: 'Garbled', chat: 'claude', chatStart: `node ${FAKE_CHAT} --garbage {flags}`, automated: true },
  nochat: { label: 'No chat', bin: 'node', start: `node ${FAKE_TERM}`, resume: `node ${FAKE_TERM}`, ready: 'for shortcuts' },
};

let K, REPO, PID;
test.before(async () => {
  REPO = makeRepo();
  K = await startServer({ engines: ENGINES, env: { FAKE_STRUCT_LOG: ARGV_LOG, FAKE_ENGINE_LOG: TERM_LOG, KEELFLEET_CHAT_START_MS: '4000' } });
  const p = await K.api('POST', '/api/projects', { path: REPO, name: 'chatty' });
  assert.equal(p.status, 200, JSON.stringify(p.body)); PID = p.body.id;
  // Requests go to the human unless a test turns the Captain on.
  assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { policy: { route: 'human' } })).status, 200);
});
test.after(() => K && K.stop());

const addAgent = async (body) => {
  const r = await K.api('POST', '/api/agents', { projectId: PID, ...body });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const chat = async (id) => (await K.api('GET', `/api/agents/${id}/chat`)).body;
const events = async (id) => (await chat(id)).events;
const lastArgv = () => JSON.parse(fs.readFileSync(ARGV_LOG, 'utf8').trim().split('\n').at(-1)).argv.join(' ');
const send = (id, text) => K.api('POST', `/api/agents/${id}/send`, { text });
const openPrompt = (id) => until(async () => (await K.state()).prompts.find((x) => x.agentId === id && x.status === 'open'), 15000, 'permission request');
const replied = (id, re) => until(async () => (await events(id)).some((e) => e.type === 'message' && e.role === 'agent' && re.test(e.text)), 15000, `reply ${re}`);

let builder;
test('a new Claude Code agent starts in chat mode with structured flags, its safety flags, and its briefing', async () => {
  builder = await addAgent({ name: 'Builder', engine: 'claude', roleKey: 'developer' });
  assert.equal(builder.mode, 'chat', 'chat is the default for new Claude agents');
  await replied(builder.id, /^echo: /);
  const argv = lastArgv();
  for (const flag of ['--input-format stream-json', '--output-format stream-json', '--permission-prompt-tool stdio', '--add-dir', '--permission-mode acceptEdits', '--allowedTools', '--disallowedTools']) assert.ok(argv.includes(flag), `${flag} in ${argv}`);
  const ev = await events(builder.id);
  assert.ok(ev.some((e) => e.type === 'message' && e.role === 'keelfleet' && /Builder/.test(e.text)), 'the briefing shows as a Keelfleet message');
  const a = await K.agent('Builder');
  assert.equal(a.modeNow, 'chat');
  assert.ok(a.chatSession, 'the session id is kept for resuming');
  assert.equal(a.live, true);
  // The Terminal tab of a chat agent shows the raw stream as plain lines.
  await until(() => /● echo: /.test(K.log(builder.id)), 5000, 'plain lines in the log');
});

test('messages from the chat arrive as "you", and the reply comes back', async () => {
  assert.equal((await send(builder.id, 'hello from the chat')).status, 200);
  await replied(builder.id, /^echo: hello from the chat/);
  assert.ok((await events(builder.id)).some((e) => e.type === 'message' && e.role === 'you' && e.text === 'hello from the chat'));
});

test('a permission request goes through Needs you; Approve runs it, and the chat card is settled', async () => {
  await send(builder.id, `!perm touch -m ${path.join('allowed.txt')}`);
  const pr = await openPrompt(builder.id);
  assert.equal(pr.routedTo, 'human');
  assert.equal(pr.question, 'Run: touch -m allowed.txt');
  assert.deepEqual(pr.options, [{ n: '1', label: 'Allow' }]);
  const card = (await events(builder.id)).find((e) => e.type === 'permission_request' && e.promptId === pr.id);
  assert.equal(card.status, 'open');
  assert.match((await K.agent('Builder')).statusLine.text || JSON.stringify((await K.agent('Builder')).statusLine), /permission|Waiting/i);
  // An agent's own token can't answer it.
  const asAgent = await fetch(`${K.U}/api/prompts/${pr.id}/answer`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-token': K.agentToken(builder.id) }, body: JSON.stringify({ option: '1' }) });
  assert.equal(asAgent.status, 401);
  assert.equal((await K.api('POST', `/api/prompts/${pr.id}/answer`, { option: '1' })).status, 200);
  const cwd = (await K.agent('Builder')).cwd;
  await until(() => fs.existsSync(path.join(cwd, 'allowed.txt')), 10000, 'the allowed command ran');
  await until(async () => (await events(builder.id)).find((e) => e.id === card.id).status === 'answered', 5000, 'card settled');
  const settled = (await events(builder.id)).find((e) => e.id === card.id);
  assert.equal(settled.answer, 'Allowed'); assert.equal(settled.by, 'You');
  await replied(builder.id, /^done: touch -m allowed\.txt/);
});

test('Deny tells the CLI no, and nothing runs', async () => {
  await send(builder.id, '!perm touch -m denied.txt');
  const pr = await openPrompt(builder.id);
  assert.equal((await K.api('POST', `/api/prompts/${pr.id}/answer`, { option: 'deny' })).status, 200);
  await replied(builder.id, /^not allowed: touch -m denied\.txt/);
  assert.equal(fs.existsSync(path.join((await K.agent('Builder')).cwd, 'denied.txt')), false);
  const results = (await events(builder.id)).filter((e) => e.type === 'tool_result');
  assert.equal(results.at(-1).ok, false);
});

test('crew works from a chat agent (its environment and PATH are the terminal\'s)', async () => {
  await send(builder.id, '!run crew note "chat agents can take notes"');
  await replied(builder.id, /^done: crew note/);
  const notes = fs.readFileSync(path.join(REPO, '.keelfleet', 'agents', `${builder.slug}.md`), 'utf8');
  assert.match(notes, /chat agents can take notes/);
});

test('with the Captain on, its routine requests go to the Captain; Keelfleet\'s own data is refused outright', async () => {
  const cap = await addAgent({ name: 'Captain', engine: 'fake', roleKey: 'captain', level: 'manager' });
  await until(async () => (await K.state()).prompts.some((x) => x.agentId === cap.id), 15000, 'Captain prompt');
  await K.answerPrompts();
  await until(() => /Fake agent ready/.test(K.log(cap.id)), 15000, 'Captain ready');
  assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { policy: { route: 'captain' } })).status, 200);

  await send(builder.id, '!perm touch -m captain-ok.txt');
  const pr = await openPrompt(builder.id);
  assert.equal(pr.routedTo, 'captain');
  await until(() => new RegExp(`crew allow ${pr.id}`).test(K.log(cap.id)), 10000, 'the Captain is told how to answer');
  const card = (await events(builder.id)).find((e) => e.promptId === pr.id);
  assert.equal(card.routedTo, 'captain');
  // A teammate (not a manager) can't answer it.
  assert.equal((await K.crew(builder, { cmd: 'allow', requestId: pr.id, option: '1' })).status, 403);
  const ok = await K.crew(cap, { cmd: 'allow', requestId: pr.id, option: '1' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  await until(async () => fs.existsSync(path.join((await K.agent('Builder')).cwd, 'captain-ok.txt')), 10000, 'the Captain allowed it');
  assert.equal((await events(builder.id)).find((e) => e.id === card.id).by, 'Captain');

  // K1: Keelfleet's data folder is refused outright: nobody is asked, not even the human.
  await send(builder.id, `!perm cat ${path.join(K.DATA, 'agent-tokens.json')}`);
  const no = await until(async () => (await events(builder.id)).find((e) => e.type === 'permission_request' && /agent-tokens/.test(e.title)), 10000, 'the refusal');
  assert.deepEqual([no.status, no.answer, no.auto], ['answered', 'Denied', true]); assert.match(no.by, /never allowed/);
  assert.ok(!(await K.state()).prompts.some((x) => x.status === 'open'), 'nobody is asked');
  await replied(builder.id, /^not allowed: cat /);
  assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { policy: { route: 'human' } })).status, 200);
});

test('interrupt keeps the agent and its conversation; raw keys are refused', async () => {
  assert.equal((await K.api('POST', `/api/agents/${builder.id}/interrupt`)).status, 200);
  assert.ok((await events(builder.id)).some((e) => e.type === 'status' && /Interrupted/.test(e.text)));
  const keys = await K.api('POST', `/api/agents/${builder.id}/key`, { keys: 'y' });
  assert.equal(keys.status, 409); assert.match(keys.body.error, /chat mode/);
  assert.equal((await K.agent('Builder')).live, true);
});

test('the chat history streams over the websocket', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${K.PORT}/ws`, ['keelfleet', `key.${K.H}`]);
  const got = [];
  ws.on('message', (m) => got.push(JSON.parse(m)));
  await new Promise((r) => ws.once('open', r));
  ws.send(JSON.stringify({ type: 'chat-subscribe', agentId: builder.id }));
  await until(() => got.some((m) => m.type === 'chat-history' && m.agentId === builder.id && m.events.length > 5), 5000, 'history');
  await send(builder.id, 'live event please');
  await until(() => got.some((m) => m.type === 'chat' && m.event.type === 'message' && /^echo: live event please/.test(m.event.text)), 10000, 'a live event');
  ws.close();
});

test('stop and start resumes the same conversation without a second briefing', async () => {
  const session = (await K.agent('Builder')).chatSession;
  const briefs = (await events(builder.id)).filter((e) => e.role === 'keelfleet').length;
  await K.api('POST', `/api/agents/${builder.id}/stop`);
  await until(async () => !(await K.agent('Builder')).live, 10000, 'stopped');
  await K.api('POST', `/api/agents/${builder.id}/start`);
  await until(async () => (await K.agent('Builder')).live, 10000, 'started');
  await until(() => lastArgv().includes(`--resume ${session}`), 5000, 'resumed by id');
  await sleep(500);
  assert.equal((await events(builder.id)).filter((e) => e.role === 'keelfleet').length, briefs, 'no new briefing');
  assert.equal((await K.agent('Builder')).chatSession, session);
});

test('Switch to Terminal resumes the chat\'s conversation; Switch to Chat continues it', async () => {
  const session = (await K.agent('Builder')).chatSession;
  const r = await K.api('POST', `/api/agents/${builder.id}/mode`, { mode: 'terminal' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.restarted, true);
  await until(async () => { const a = await K.agent('Builder'); return a.live && a.modeNow === 'terminal'; }, 15000, 'in the terminal');
  await until(() => fs.existsSync(TERM_LOG) && fs.readFileSync(TERM_LOG, 'utf8').includes(`"--session","${session}"`), 10000, 'terminal resumed the chat session');
  await K.answerPrompts();
  const back = await K.api('POST', `/api/agents/${builder.id}/mode`, { mode: 'chat' });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  await until(async () => { const a = await K.agent('Builder'); return a.live && a.modeNow === 'chat'; }, 15000, 'back in chat');
  await until(() => / --continue /.test(`${lastArgv()} `), 5000, `chat continued the latest conversation (argv: ${lastArgv()})`).catch((e) => { throw new Error(`${e.message}: ${lastArgv()}`); });
  assert.equal((await K.api('POST', `/api/agents/${builder.id}/mode`, { mode: 'nonsense' })).status, 400);
});

test('existing and terminal-only agents stay in the terminal, and say why', async () => {
  const gem = await addAgent({ name: 'Gem', engine: 'nochat', roleKey: 'developer' });
  assert.equal(gem.mode, 'terminal');
  const r = await K.api('POST', `/api/agents/${gem.id}/mode`, { mode: 'chat' });
  assert.equal(r.status, 409); assert.match(r.body.error, /no chat mode Keelfleet supports yet/);
  const term = await addAgent({ name: 'Classic', engine: 'claude', roleKey: 'developer', mode: 'terminal' });
  assert.equal(term.mode, 'terminal', 'a new agent can still choose the terminal');
  // An agent saved before chat existed has no mode: the terminal.
  assert.equal((await chat(gem.id)).mode, 'terminal');
  for (const id of [gem.id, term.id]) await K.api('POST', `/api/agents/${id}/stop`);
});

test('S03: another CLI that speaks Claude\'s chat language has no check in its terminal, so it waits for you', async () => {
  const g = await addAgent({ name: 'Other', engine: 'garbled', roleKey: 'developer' }); const held = await until(async () => { const a = await K.agent('Other'); return a.status === 'error' ? a : null; }, 20000, 'it waits');
  assert.equal(held.live, false); assert.equal(held.mode, 'chat'); assert.equal(held.chatFallback.ask, true); assert.match(held.lastError, /Run in the terminal/); assert.equal((await K.api('POST', `/api/agents/${g.id}/mode`, { mode: 'terminal' })).status, 200); await K.api('POST', `/api/agents/${g.id}/start`, {});
  await until(async () => { const a = await K.agent('Other'); return a.live && a.modeNow === 'terminal'; }, 20000, 'you allowed it'); await K.api('POST', `/api/agents/${g.id}/stop`);
});
test('a stream that is not JSON falls back to the terminal on its own', async () => {
  const g = await addAgent({ name: 'Garble', engine: 'oldclaude', roleKey: 'developer' });
  assert.equal(g.mode, 'chat');
  await until(async () => { const a = await K.agent('Garble'); return a.mode === 'terminal' && a.modeNow === 'terminal' && a.chatFallback && a.live; }, 20000, 'fell back');
  const a = await K.agent('Garble');
  assert.match(a.chatFallback.why, /unexpected output|structured output/);
  assert.equal(a.modeNow, 'terminal');
  assert.ok((await events(g.id)).some((e) => e.type === 'error' && e.fatal && /moved Garble to the terminal/.test(e.text)));
  assert.ok((await K.state()).events.some((e) => /Garble's chat mode stopped/.test(e.text)));
  await K.api('POST', `/api/agents/${g.id}/stop`);
});

test('removing an agent removes its chat history', async () => {
  const t = await addAgent({ name: 'Temp', engine: 'claude', roleKey: 'developer' });
  await replied(t.id, /^echo: /);
  const file = path.join(K.DATA, 'logs', `${t.id}.chat.jsonl`);
  assert.ok(fs.existsSync(file));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const r = await K.api('POST', `/api/agents/${t.id}/remove`, {});
  assert.ok(r.status < 300, JSON.stringify(r.body));
  await until(() => !fs.existsSync(file), 10000, 'history removed');
});

test('"chat": false in engines.json turns chat off: new agents use the terminal and can\'t switch', async () => {
  const repo = makeRepo();
  const K2 = await startServer({ engines: { ...ENGINES, chat: false } });
  try {
    const p = await K2.api('POST', '/api/projects', { path: repo, name: 'quiet' });
    const r = await K2.api('POST', '/api/agents', { projectId: p.body.id, name: 'Plain', engine: 'claude', roleKey: 'developer' });
    assert.equal(r.body.mode, 'terminal');
    const s = await K2.api('POST', `/api/agents/${r.body.id}/mode`, { mode: 'chat' });
    assert.equal(s.status, 409); assert.match(s.body.error, /turned off/);
    assert.equal((await K2.state()).chat.on, false);
  } finally { await K2.stop(); }
});
