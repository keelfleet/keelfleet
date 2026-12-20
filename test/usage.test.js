// The usage meter, budgets and the Usage view's numbers (lib/usage.js), and the same end to end with a fake engine.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, until, TMP } = require('./harness');
const ARGV = path.join(fs.mkdtempSync(path.join(TMP, 'keelfleet-usage-')), 'argv.jsonl'); // what the fake CLI was started with
const U = require('../lib/usage');
const CHAT = require('../lib/chat');

const feed = (a, o) => a.onLine(JSON.stringify(o)).actions.filter((x) => x.type === 'usage');
test('E1: Claude totals run on for a conversation, so only what is new is counted; also after a restart', () => {
  const a = CHAT.claudeAdapter({});
  const result = (i, cost, extra = {}) => feed(a, { type: 'result', session_id: 'S', modelUsage: { sonnet: { inputTokens: i, outputTokens: i, cacheReadInputTokens: 10 * i, cacheCreationInputTokens: 0, costUSD: cost }, ...extra } })[0];
  let r = U.since(null, result(100, 0.1)); assert.equal(r.models.sonnet.input, 100);
  r = U.since(r.base, result(150, 0.15, { haiku: { inputTokens: 5, outputTokens: 1, costUSD: 0.001 } }));
  assert.equal(r.models.sonnet.input, 50); assert.equal(r.models.sonnet.cacheRead, 500); assert.ok(Math.abs(r.models.sonnet.cost - 0.05) < 1e-9); assert.equal(r.models.haiku.input, 5);
  const same = U.since(JSON.parse(JSON.stringify(r.base)), result(150, 0.15)); assert.equal(same.models.sonnet, undefined, 'nothing is counted twice after a restart');
  const again = U.since(r.base, result(20, 0.02)); assert.equal(again.models.sonnet.input, 20, 'totals that start again from zero are all new');
  assert.equal(U.since(r.base, { ...result(30, 0.03), session: 'T' }).models.sonnet.input, 30, 'a new conversation');
  // An older CLI without modelUsage: tokens of the turn, and a running price.
  const old = U.since({ id: 'S', models: {}, cost: 0.1 }, feed(a, { type: 'result', session_id: 'S', usage: { input_tokens: 7, output_tokens: 3 }, total_cost_usd: 0.14 })[0]);
  assert.equal(old.models.claude.input, 7); assert.ok(Math.abs(old.models.claude.cost - 0.04) < 1e-9);
});
test('E1: Codex and ACP engines: cached tokens are told apart, and tokens without a price are marked', () => {
  const c = CHAT.codexAdapter({ model: 'm1' }); c.start(); feed(c, { id: 1, result: {} }); feed(c, { id: 2, result: { thread: { id: 'T' }, model: 'codex-x' } });
  const u = feed(c, { method: 'thread/tokenUsage/updated', params: { threadId: 'T', tokenUsage: { total: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 9, reasoningOutputTokens: 4, totalTokens: 109 }, last: {} } } })[0];
  assert.deepEqual(U.since(null, u).models['codex-x'], { input: 20, output: 9, cacheRead: 80, cacheWrite: 0, cost: 0, unpriced: 109 });
  const open = (o) => { const a = CHAT.createAdapter('acp', { cwd: '/w', ...o }); a.start(); feed(a, { id: 1, result: { protocolVersion: 1, agentCapabilities: {} } }); feed(a, { id: 2, result: { sessionId: 'S' } }); a.send('hi'); return a; };
  const g = feed(open({ label: 'Gemini CLI', cacheInInput: true }), { id: 3, result: { stopReason: 'end_turn', usage: { inputTokens: 100, cachedReadTokens: 60, outputTokens: 5, thoughtTokens: 2 }, _meta: { quota: { model_usage: [{ model: 'pro-x', token_count: { input_tokens: 100 } }] } } } })[0];
  assert.deepEqual(U.since(null, g).models['pro-x'], { input: 40, output: 7, cacheRead: 60, cacheWrite: 0, cost: 0, unpriced: 107 });
  const o = open({ label: 'OpenCode' }); o.onLine(JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: 'usage_update', used: 1, size: 2, cost: { amount: 0.3, currency: 'USD' } } } }));
  const x = U.since({ id: 'S', models: {}, cost: 0.1 }, feed(o, { id: 3, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } } })[0]).models['OpenCode default'];
  assert.equal(x.unpriced, 0); assert.ok(Math.abs(x.cost - 0.2) < 1e-9);
});
test('E11: the report adds up, says what came from the cache, and gives at most three reasons, each with a fix', () => {
  const rows = []; const dev = { id: 'd', name: 'Dev', roleKey: 'developer', engine: 'claude' }; const rev = { id: 'r', name: 'Rev', roleKey: 'reviewer', engine: 'claude' };
  U.add(rows, { agent: dev, task: { id: 't1', title: 'API' } }, 'claude-opus-5-5', { ...U.zero(), input: 100, output: 1000, cacheRead: 90000, cost: 0.9, turns: 3 });
  U.add(rows, { agent: rev, task: { id: 't1', title: 'API' } }, 'sonnet', { ...U.zero(), input: 100, output: 100, cacheRead: 800, cost: 0.1 });
  U.add(rows, { agent: dev, task: null }, 'sonnet', { ...U.zero(), input: 10, unpriced: 10 });
  const r = U.report(rows);
  for (const k of ['byAgent', 'byTask', 'byModel']) assert.equal(r[k].reduce((s, x) => s + x.tokens, 0), r.total.tokens, k);
  assert.equal(r.byAgent[0].label, 'Dev'); assert.equal(r.byTask[0].label, 'API'); assert.ok(r.hitRate > 0.99);
  assert.equal(r.reasons.length, 3); assert.ok(r.reasons.every((x) => x.text && x.fix)); assert.ok(r.reasons.some((x) => /Dev does routine work on a top model/.test(x.text)));
  assert.deepEqual(U.report([]).reasons, []);
  for (let i = 0; i < U.MAX_ROWS + 50; i++) U.add(rows, { agent: dev, task: { id: `x${i}`, title: 'x' } }, 'sonnet', { ...U.zero(), input: 1 });
  assert.ok(rows.length <= U.MAX_ROWS + 3); assert.equal(U.total(rows).input, r.total.input + U.MAX_ROWS + 50, 'old rows are folded, never lost');
});
test('E2: budget levels, what is accepted, and the words', () => {
  const at = (cost) => U.budgetState({ limit: 10, unit: 'usd', from: { cost: 5 } }, { cost, tokens: 1 }).level;
  assert.deepEqual([at(5), at(12.9), at(13), at(15)], ['ok', 'ok', 'warn', 'over']); assert.equal(U.budgetState(undefined, {}), null);
  assert.deepEqual(U.checkBudget({ limit: '2.5', unit: 'usd' }), { budget: { limit: 2.5, unit: 'usd' } }); assert.deepEqual(U.checkBudget(null), { budget: null });
  for (const b of [{ limit: 0, unit: 'usd' }, { limit: 'x', unit: 'usd' }, { limit: 5, unit: 'eur' }]) assert.ok(U.checkBudget(b).error);
  assert.equal(U.text({ tokens: 1234567, cost: 0.842 }), '1.23M tokens · ~$0.84'); assert.equal(U.text({ tokens: 950, cost: 0 }), '950 tokens · no price');
});

const CLI = path.join(__dirname, 'fake-structured.js');
let K, REPO, PID, dev, engines;
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const proj = async () => (await K.state()).projects.find((p) => p.id === PID);
const send = (a, text) => ok(K.api('POST', `/api/agents/${a.id}/send`, { text, track: false }));
const cost = async () => (await proj()).usage.cost;
test.before(async () => {
  REPO = makeRepo();
  engines = { paid: { label: 'Paid', bin: 'node', chat: 'claude', chatStart: `node ${CLI} {flags}`, start: `node ${CLI}`, resume: `node ${CLI}`, flags: '', automated: true, modelFlag: '--model' } };
  K = await startServer({ engines, env: { FAKE_STRUCT_LOG: ARGV } }); PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'money' }))).id;
  dev = await ok(K.api('POST', '/api/agents', { projectId: PID, name: 'Dev', roleKey: 'developer', engine: 'paid' }));
  await until(async () => (await cost()) >= 0.01, 15000, 'the first turn is counted');
});
test.after(() => K && K.stop());

test('E1: counted per agent, task and project, kept after a restart of the server', async () => {
  await ok(K.api('POST', '/api/tasks', { projectId: PID, title: 'Orders', agentId: dev.id }));
  await until(async () => (await cost()) >= 0.02, 8000, 'the task turn');
  const r = await ok(K.api('GET', `/api/projects/${PID}/usage`));
  assert.equal(r.total.turns, 2); assert.equal(r.total.tokens, 2 * 9700); assert.ok(r.byTask.some((t) => t.label === 'Orders' && t.tokens === 9700)); assert.equal(r.byAgent[0].label, 'Dev');
  const a = await K.agent('Dev'); assert.equal(a.usage.tokens, 2 * 9700); assert.equal(a.usageBase, undefined); assert.equal((await proj()).usage.rows, undefined, 'the pushes stay small');
  const data = K.DATA; await until(() => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8')).projects[0].usage?.rows.length === 2, 5000, 'saved');
  await K.stop(); K = await startServer({ data, engines, env: { FAKE_STRUCT_LOG: ARGV } });
  const p = await proj(); assert.equal(p.usage.tokens, 2 * 9700); assert.equal(p.usage.session.tokens, 0, 'the session total starts again');
});
test('E2: a warning at 80%, everyone paused at 100% with the reason, and nobody starts until it is raised', async () => {
  assert.equal((await K.api('PATCH', `/api/projects/${PID}`, { budget: { limit: -1, unit: 'usd' } })).status, 400);
  await ok(K.api('POST', `/api/agents/${dev.id}/start`)); await until(async () => (await K.agent('Dev')).live, 8000, 'started');
  await ok(K.api('PATCH', `/api/projects/${PID}`, { budget: { limit: 1, unit: 'usd' } })); assert.equal((await proj()).usage.budget.used, 0, 'counts from now');
  await send(dev, '!spend 0.85'); await until(async () => (await proj()).budget.warned, 8000, 'warned');
  assert.equal((await K.agent('Dev')).paused || false, false); assert.ok((await K.state()).events.some((e) => e.kind === 'budget' || /of the budget is used \(\$0\.85 of \$1\.00\)/.test(e.text)));
  await send(dev, '!spend 0.2'); await until(async () => (await proj()).budget.stopped, 8000, 'stopped');
  const a = await until(async () => { const x = await K.agent('Dev'); return x.paused && !x.live ? x : null; }, 8000, 'paused'); assert.equal(a.pausedBy, 'your budget');
  assert.match((await proj()).budget.stopped.text, /Everyone is paused: the budget is used up \(\$1\.05 of \$1\.00\)/);
  for (const [url, body] of [[`/api/agents/${dev.id}/start`], [`/api/agents/${dev.id}/unpause`], [`/api/projects/${PID}/pause`, { paused: false }]]) { const r = await K.api('POST', url, body); assert.equal(r.status, 409, url); assert.match(r.body.error, /Raise it or turn it off/); }
  await ok(K.api('PATCH', `/api/projects/${PID}`, { budget: { limit: 3, unit: 'usd' } })); assert.ok(Math.abs((await proj()).usage.budget.used - 1.05) < 1e-6, 'raising keeps the count');
  await ok(K.api('POST', `/api/projects/${PID}/pause`, { paused: false })); await until(async () => (await K.agent('Dev')).live, 8000, 'running again');
  // Read from its arguments: Keelfleet's log shortens a long command, so a long folder name would hide the flag.
  const started = () => JSON.parse(fs.readFileSync(ARGV, 'utf8').trim().split('\n').pop()).argv.join(' ');
  await until(() => /--max-budget-usd 1\.9\d/.test(started()), 5000, 'the engine gets what is left as its own limit');
});
