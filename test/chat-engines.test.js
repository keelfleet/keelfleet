// Gemini CLI and OpenCode in the Chat view, end to end, with a fake ACP process for each (test/fake-acp.js):
// routing and risk rules, falling back to the terminal, and staying in Chat when an agent changes engine.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, until, TMP } = require('./harness');
const E = require('../lib/engines');

const ACP = path.join(__dirname, 'fake-acp.js'); const TERM = path.join(__dirname, 'fake-engine.js');
const LOG = path.join(fs.mkdtempSync(path.join(TMP, 'keelfleet-acp-')), 'runs.jsonl');
const term = { bin: 'node', start: `node ${TERM}`, resume: `node ${TERM}`, ready: 'for shortcuts', submitDelay: 100, automated: true };
const acp = (args) => ({ ...term, chat: 'acp', chatStart: `node ${ACP} ${args}` });
// Only the binary is swapped for gemini and opencode: their chat options and environment are the real ones.
const ENGINES = { gemini: acp('--as gemini'), opencode: acp('--as opencode'), opencode2: { ...acp('--as opencode --version-is 2.0.1'), label: 'OpenCode 2', chatOpts: { label: 'OpenCode', major: 1 } },
  signedout: { ...acp('--die'), label: 'Signed out' }, plain: { ...term, label: 'Plain' } };
let K, REPO, PID;
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const add = (name, engine, x = {}) => ok(K.api('POST', '/api/agents', { projectId: PID, name, engine, roleKey: 'developer', ...x }));
const events = async (id) => (await K.api('GET', `/api/agents/${id}/chat`)).body.events;
const said = (id, re) => until(async () => (await events(id)).some((e) => e.type === 'message' && e.role === 'agent' && re.test(e.text)), 15000, `reply ${re}`);
const send = (id, text) => ok(K.api('POST', `/api/agents/${id}/send`, { text }));
const open = (id) => until(async () => (await K.state()).prompts.find((x) => x.agentId === id && x.status === 'open'), 15000, 'a permission request');
test.before(async () => {
  REPO = makeRepo();
  K = await startServer({ engines: ENGINES, env: { FAKE_ACP_LOG: LOG, KEELFLEET_CHAT_START_MS: '8000' } });
  PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'acp' }))).id;
  await ok(K.api('PATCH', `/api/projects/${PID}`, { policy: { route: 'human' } }));
});
test.after(() => K && K.stop());

for (const [name, engine] of [['Gem', 'gemini'], ['Ocean', 'opencode']]) {
  test(`${engine}: starts in Chat, replies, and its requests follow the same risk rules as any other engine`, async () => {
    const { id, mode } = await add(name, engine);
    assert.equal(mode, 'chat'); await said(id, /^echo: /); const a = await K.agent(name);
    // A command that only reads goes ahead at once.
    await send(a.id, '!perm git status'); await said(a.id, /^done: git status/);
    assert.ok((await events(a.id)).some((e) => e.type === 'permission_request' && e.auto && e.title === 'git status'));
    // A risky one waits for the human, with the whole command on the card.
    const cmd = 'rm -rf old-build && echo gone > result.txt';
    await send(a.id, `!perm ${cmd}`); let pr = await open(a.id);
    assert.deepEqual([pr.command, pr.risk, pr.routedTo], [cmd, 'high', 'human']);
    await ok(K.api('POST', `/api/prompts/${pr.id}/answer`, { option: 'deny' })); await said(a.id, /^not allowed: rm -rf/);
    assert.ok(!fs.existsSync(path.join(a.cwd, 'result.txt')));
    await send(a.id, `!perm ${cmd}`); pr = await open(a.id);
    await ok(K.api('POST', `/api/prompts/${pr.id}/answer`, { option: '1' })); await said(a.id, /^done: rm -rf/);
    assert.ok(fs.existsSync(path.join(a.cwd, 'result.txt')));
    // Writing outside the project is high risk as well.
    await send(a.id, '!edit /etc/hosts'); pr = await open(a.id); assert.equal(pr.risk, 'high');
    await ok(K.api('POST', `/api/prompts/${pr.id}/answer`, { option: 'deny' }));
  });
}

test('opencode: its chat process is always told to ask, and only that process', async () => {
  const runs = fs.readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const of = (as) => runs.find((r) => r.argv.includes(as));
  const rules = JSON.parse(of('opencode').permission);
  assert.deepEqual([rules['*'], rules.bash, rules.webfetch, rules.external_directory['*'], rules.task, rules.question], ['ask', 'ask', 'ask', 'ask', 'deny', 'deny']);
  assert.equal(rules.read['*.env'], 'ask');
  assert.equal(of('gemini').permission, null);
});

test('the real commands: what is started, what it needs, and which versions stay in the terminal', () => {
  const en = E.loadEngines(fs.mkdtempSync(path.join(TMP, 'keelfleet-noeng-'))); const ctx = { keelfleetDir: '/p/.keelfleet', cwd: '/p', model: 'some-model' };
  assert.equal(E.commandFor(en.gemini, { mode: 'chat', ctx }), "gemini --acp --include-directories '/p/.keelfleet' --model 'some-model'");
  assert.equal(E.commandFor(en.opencode, { mode: 'chat', ctx }), 'opencode acp', 'its model goes through the protocol');
  assert.equal(E.chatSupport(en.gemini, '--acp  Starts the agent in ACP mode'), null);
  assert.match(E.chatSupport(en.gemini, '--experimental-acp'), /Gemini CLI version doesn't support chat mode/);
  assert.equal(E.chatSupport(en.opencode, '  opencode acp    start ACP server'), null);
  assert.ok(!/yolo|dangerously|auto_edit/.test(JSON.stringify([en.gemini.chatStart, en.opencode.chatStart])));
});

test('C3, S03: a chat that cannot start says why in one line, and moves to the terminal only when you allow it', async () => {
  for (const [name, engine, why] of [['Newer', 'opencode2', /OpenCode 2\.0\.1 is not supported in chat yet/], ['Out', 'signedout', /exited before chat started.*sign in first/]]) {
    const a = await add(name, engine);
    const held = await until(async () => { const x = await K.agent(name); return x.status === 'error' ? x : null; }, 20000, `${name} waits for you`);
    assert.equal(held.live, false); assert.equal(held.mode, 'chat'); assert.equal(held.chatFallback.ask, true); assert.match(held.chatFallback.why, why); assert.match(held.lastError, /Keelfleet checks only what .* asks about.*Run in the terminal/);
    const one = (await events(a.id)).filter((e) => e.type === 'error' && e.fatal); assert.equal(one.length, 1); assert.ok(one[0].text.includes(`${name} doesn't move there by itself`)); assert.ok(!one[0].text.includes('\n'));
    assert.equal((await fetch(`${K.U}/api/agents/${a.id}/mode`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': K.agentToken(a.id) }, body: '{"mode":"terminal"}' })).status, 401, 'an agent can\'t allow it');
    await ok(K.api('POST', `/api/agents/${a.id}/start`)); await until(async () => { const x = await K.agent(name); return x.status === 'error' && x.chatFallback.at > held.chatFallback.at; }, 20000, 'Retry tries Chat again, not the terminal');
    await ok(K.api('POST', `/api/agents/${a.id}/mode`, { mode: 'terminal' })); await ok(K.api('POST', `/api/agents/${a.id}/start`));
    const b = await until(async () => { const x = await K.agent(name); return x.modeNow === 'terminal' && x.live ? x : null; }, 20000, `${name} in the terminal`);
    assert.ok(!b.chatFallback.ask, 'nothing is asked any more'); assert.equal(b.chatFallback.why, held.chatFallback.why); assert.equal(b.mode, 'terminal');
  }
});

test('C4: changing engine keeps an agent in Chat when the new one has it, also after a terminal-only engine', async () => {
  const gem = await K.agent('Gem');
  const move = async (engine, mode) => { await ok(K.api('POST', `/api/agents/${gem.id}/edit`, { engine })); return until(async () => { await K.answerPrompts(); const x = await K.agent('Gem'); return x.engine === engine && x.live && !x.switching && x.modeNow === mode ? x : null; }, 25000, `${engine} in ${mode}`); };
  await move('opencode', 'chat');
  await until(async () => (await events(gem.id)).some((e) => e.role === 'keelfleet' && /HAND-OFF: you were moved from Gemini CLI to OpenCode/.test(e.text)), 10000, 'the handoff note');
  await move('plain', 'terminal'); await move('gemini', 'chat');
  // One that fell back because of its old engine's chat gets Chat again on the new one.
  const out = await K.agent('Out'); await ok(K.api('POST', `/api/agents/${out.id}/edit`, { engine: 'gemini' }));
  await until(async () => { const x = await K.agent('Out'); return x.engine === 'gemini' && x.live && x.modeNow === 'chat'; }, 20000, 'Out back in Chat');
  // One you put in the terminal yourself stays there.
  const t = await add('Classic', 'gemini', { mode: 'terminal' }); await ok(K.api('POST', `/api/agents/${t.id}/stop`)); await ok(K.api('POST', `/api/agents/${t.id}/edit`, { engine: 'opencode' }));
  assert.equal((await K.agent('Classic')).modeNow, 'terminal');
});

test('a restarted agent goes back to its own conversation', async () => {
  const a = await K.agent('Ocean'); const before = a.chatSession; assert.match(before, /^ses_/);
  await ok(K.api('POST', `/api/agents/${a.id}/stop`)); await until(async () => !(await K.agent('Ocean')).live, 8000, 'stopped');
  await ok(K.api('POST', `/api/agents/${a.id}/start`)); await until(async () => (await K.agent('Ocean')).live, 8000, 'started');
  await send(a.id, 'still there?'); await said(a.id, /^echo: still there\?/);
  assert.equal((await K.agent('Ocean')).chatSession, before);
});
