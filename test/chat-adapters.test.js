// Chat view adapters (lib/chat.js): recorded sessions of the real CLIs replay through them.
// Fixtures (test/fixtures/chat/*.jsonl): {"dir":"in"|"out","msg":{…}} per line; "in" is what the host sent,
// "out" what the CLI printed. Recorded with Claude Code 2.1 and Codex CLI 0.177, trimmed and anonymised.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const CHAT = require('../lib/chat');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'chat', `${name}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
// Feed every "out" line; answer permission requests with allow (or not). Returns everything the adapter produced.
function replay(adapter, lines, allow = true) {
  const r = { events: [], actions: [], writes: [...adapter.start().writes] };
  for (const l of lines) {
    if (l.dir !== 'out') continue;
    const o = adapter.onLine(JSON.stringify(l.msg));
    r.events.push(...o.events); r.actions.push(...o.actions); r.writes.push(...o.writes);
    for (const x of o.actions) if (x.type === 'permission') r.writes.push(...adapter.answer(x.key, allow).writes);
  }
  r.parsed = r.writes.map((w) => JSON.parse(w));
  return r;
}
const types = (list) => list.map((x) => x.type);

test('Claude: a permission request becomes one permission action; allow sends back the original input', () => {
  const a = CHAT.claudeAdapter({ cwd: '/work/proj' });
  const r = replay(a, fixture('claude-allow'));
  const perms = r.actions.filter((x) => x.type === 'permission');
  assert.equal(perms.length, 1);
  assert.equal(perms[0].tool, 'Bash');
  assert.equal(perms[0].title, 'echo hi > hello.txt');
  assert.ok(perms[0].sensitiveText.includes('hello.txt'), 'the request text is checked for secrets');
  const reply = r.parsed.find((w) => w.type === 'control_response');
  assert.equal(reply.response.request_id, perms[0].key);
  assert.equal(reply.response.response.behavior, 'allow');
  assert.deepEqual(reply.response.response.updatedInput, perms[0].input, 'allow passes the tool input back unchanged');
  // What the chat shows: the two tools, their results, and the answer.
  assert.deepEqual(r.events.filter((e) => e.type === 'tool_call').map((e) => e.title), ['ls', 'echo hi > hello.txt']);
  assert.ok(r.events.filter((e) => e.type === 'tool_result').every((e) => e.ok));
  assert.ok(r.events.some((e) => e.type === 'message' && e.role === 'agent' && /hello\.txt/.test(e.text)));
  assert.equal(r.actions.find((x) => x.type === 'session').id, '00000000-0000-4000-8000-000000000001');
  assert.deepEqual(r.actions.filter((x) => x.type === 'turn').map((x) => x.state), ['start', 'end', 'start', 'end']);
});

test('Claude: deny sends behavior deny with a message, and the tool shows as failed', () => {
  const a = CHAT.claudeAdapter({ cwd: '/work/proj' });
  const r = replay(a, fixture('claude-deny'), false);
  const reply = r.parsed.find((w) => w.type === 'control_response');
  assert.equal(reply.response.response.behavior, 'deny');
  assert.ok(reply.response.response.message);
  assert.equal(reply.response.response.updatedInput, undefined);
  const results = r.events.filter((e) => e.type === 'tool_result');
  assert.equal(results.at(-1).ok, false);
});

test('Claude: without the stdio permission tool, requests are auto-denied and nothing asks Keelfleet', () => {
  const r = replay(CHAT.claudeAdapter({}), fixture('claude-auto-denied'));
  assert.equal(r.actions.filter((x) => x.type === 'permission').length, 0);
  assert.equal(r.writes.length, 0);
  assert.ok(r.events.some((e) => e.type === 'tool_result' && !e.ok));
});

test('Claude: a resumed session keeps its id', () => {
  const r = replay(CHAT.claudeAdapter({}), fixture('claude-resume'));
  assert.equal(r.actions.find((x) => x.type === 'session').id, '00000000-0000-4000-8000-000000000001');
  assert.ok(r.events.some((e) => e.type === 'message' && /hello\.txt/.test(e.text)));
});

test('Claude: send writes one stream-json user line; answering twice or an unknown key writes nothing', () => {
  const a = CHAT.claudeAdapter({});
  const [w] = a.send('line one\nline two').writes;
  assert.deepEqual(JSON.parse(w), { type: 'user', message: { role: 'user', content: 'line one\nline two' }, parent_tool_use_id: null, session_id: '' });
  a.onLine(JSON.stringify({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'x' } } }));
  assert.equal(a.answer('r1', true).writes.length, 1);
  assert.equal(a.answer('r1', true).writes.length, 0, 'a request is answered once');
  assert.equal(a.answer('nope', false).writes.length, 0);
  assert.equal(a.interrupt().signal, 'SIGINT');
});

test('Claude: control requests Keelfleet does not handle get an error reply, never silence', () => {
  const a = CHAT.claudeAdapter({});
  const o = a.onLine(JSON.stringify({ type: 'control_request', request_id: 'h1', request: { subtype: 'hook_callback' } }));
  assert.equal(JSON.parse(o.writes[0]).response.subtype, 'error');
  assert.equal(o.actions.length, 0);
});

test('Claude: output that is not stream-json is flagged only until JSON is seen', () => {
  const a = CHAT.claudeAdapter({});
  assert.equal(a.onLine('Welcome to zsh').actions[0].type, 'bad');
  a.onLine(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's' }));
  assert.equal(a.ok, true);
  assert.equal(a.onLine('stray text').actions.length, 0, 'later noise is ignored, not a reason to fall back');
});

test('Claude: usage limits and failed turns are reported', () => {
  const a = CHAT.claudeAdapter({});
  a.send('hi');
  const o = a.onLine(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Claude usage limit reached. Try again at 5pm.' }));
  assert.ok(o.events.some((e) => e.type === 'error'));
  assert.ok(o.actions.some((x) => x.type === 'limit'));
  assert.ok(o.actions.some((x) => x.type === 'turn' && x.state === 'end'));
});

test('Codex: initialize, initialized, then a thread; an approval becomes a permission action', () => {
  const a = CHAT.codexAdapter({ cwd: '/work/proj' });
  const r = replay(a, fixture('codex-accept'));
  assert.deepEqual(r.parsed.slice(0, 3).map((w) => w.method), ['initialize', 'initialized', 'thread/start']);
  assert.equal(r.parsed[2].params.approvalPolicy, 'on-request');
  assert.equal(r.parsed[2].params.sandbox, 'workspace-write');
  const perm = r.actions.find((x) => x.type === 'permission');
  assert.equal(perm.title, 'echo hi > hello.txt');
  const reply = r.parsed.find((w) => w.result && w.result.decision);
  assert.equal(reply.result.decision, 'accept');
  assert.ok(r.actions.some((x) => x.type === 'ready'));
  assert.ok(r.events.some((e) => e.type === 'tool_result' && e.ok));
});

test('Codex: deny sends decline when offered, otherwise cancel; a declined command shows as denied', () => {
  const a = CHAT.codexAdapter({ cwd: '/work/proj' });
  const r = replay(a, fixture('codex-decline'), false);
  const reply = r.parsed.find((w) => w.result && w.result.decision);
  assert.equal(reply.result.decision, 'cancel', 'the recording offered no "decline"');
  assert.ok(r.events.some((e) => e.type === 'tool_result' && e.denied));
  const b = CHAT.codexAdapter({});
  b.onLine(JSON.stringify({ id: 7, method: 'item/commandExecution/requestApproval', params: { command: 'rm x', availableDecisions: ['accept', 'decline', 'cancel'] } }));
  assert.equal(JSON.parse(b.answer('codex-7', false).writes[0]).result.decision, 'decline');
});

test('Codex: a message sent before the thread exists waits, then starts the first turn', () => {
  const a = CHAT.codexAdapter({ cwd: '/w' });
  a.start();
  assert.equal(a.send('hello').writes.length, 0, 'queued');
  a.onLine(JSON.stringify({ id: 1, result: {} }));
  const o = a.onLine(JSON.stringify({ id: 2, result: { thread: { id: 'T1' } } }));
  const turn = o.writes.map((w) => JSON.parse(w)).find((w) => w.method === 'turn/start');
  assert.deepEqual(turn.params, { threadId: 'T1', input: [{ type: 'text', text: 'hello' }] });
  assert.equal(a.send('second').writes.length, 0, 'waits for the running turn');
  const done = a.onLine(JSON.stringify({ method: 'turn/completed', params: { turn: { id: 'u', status: 'completed' } } }));
  assert.equal(JSON.parse(done.writes[0]).params.input[0].text, 'second');
});

test('Codex: resume asks for the thread by id; a missing thread starts a new one', () => {
  const r = replay(CHAT.codexAdapter({ threadId: '00000000-0000-4000-8000-000000000001' }), fixture('codex-resume'));
  assert.equal(r.parsed[2].method, 'thread/resume');
  assert.ok(r.events.some((e) => e.type === 'message' && /hello\.txt/.test(e.text)));
  const b = CHAT.codexAdapter({ threadId: 'gone' });
  b.start();
  b.onLine(JSON.stringify({ id: 1, result: {} }));
  const o = b.onLine(JSON.stringify({ id: 2, error: { code: -1, message: 'no rollout found' } }));
  assert.ok(o.actions.some((x) => x.type === 'lost'));
  assert.equal(JSON.parse(o.writes[0]).method, 'thread/start');
});

test('Codex: continue after a terminal run lists the newest thread for the folder and resumes it', () => {
  const a = CHAT.codexAdapter({ cwd: '/w', continueLast: true, writableRoots: ['/w/.keelfleet'] });
  a.start();
  const init = a.onLine(JSON.stringify({ id: 1, result: {} })).writes.map((w) => JSON.parse(w));
  assert.deepEqual(init[1].params, { cwd: '/w', limit: 1, sortKey: 'updated_at' });
  const o = a.onLine(JSON.stringify({ id: 2, result: { data: [{ id: 'T9' }] } }));
  const resume = JSON.parse(o.writes[0]);
  assert.equal(resume.method, 'thread/resume');
  assert.equal(resume.params.threadId, 'T9');
  assert.deepEqual(resume.params.config, { 'sandbox_workspace_write.exclude_slash_tmp': true, 'sandbox_workspace_write.writable_roots': ['/w/.keelfleet'] });
});

test('Codex: server requests it does not handle get a JSON-RPC error', () => {
  const a = CHAT.codexAdapter({});
  const o = a.onLine(JSON.stringify({ id: 4, method: 'item/tool/requestUserInput', params: {} }));
  assert.equal(JSON.parse(o.writes[0]).error.code, -32601);
});

test('plain lines for the Terminal tab, and describing tools', () => {
  assert.equal(CHAT.plainLine({ type: 'tool_call', title: 'Edit a.js' }), '  ▸ Edit a.js');
  assert.match(CHAT.plainLine({ type: 'permission_request', title: 'rm x', routedTo: 'captain' }), /waiting for the Captain/);
  assert.equal(CHAT.describeTool('Edit', { file_path: '/w/src/a.js' }, '/w').title, 'Edit src/a.js');
  assert.deepEqual(CHAT.describeTool('Write', { file_path: '/w/b.md' }, '/w').files, ['b.md']);
  assert.ok(CHAT.clip('x'.repeat(10000), 100).length < 200);
});

test('S03: inside Keelfleet\'s sandbox Codex asks before every command, as its own sandbox is off there', () => {
  for (const name of ['codex-accept', 'codex-resume']) {
    const of = (more) => replay(CHAT.codexAdapter({ cwd: '/w', writableRoots: ['/w/x'], ...(name === 'codex-resume' ? { threadId: '00000000-0000-4000-8000-000000000001' } : {}), ...more }), fixture(name)).parsed.filter((w) => /^thread\/(start|resume)$/.test(w.method)).map((w) => [w.params.approvalPolicy, w.params.sandbox, !!w.params.config]);
    const inside = of({ sandboxed: true }); assert.ok(inside.length, name); for (const x of inside) assert.deepEqual(x, ['untrusted', 'danger-full-access', false], name); for (const x of of({})) assert.deepEqual(x, ['on-request', 'workspace-write', true], name);
  }
});
