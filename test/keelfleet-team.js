// A server with a fake team, shared by test/keelfleet.test.js and test/keelfleet-projects.test.js: one file took three
// minutes, as long as all the others together (Q11). Each file has its own server, data folder and repository.
const assert = require('node:assert');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
let PORT, U; // a free one, asked for in boot()
// Keep paths short: the fake prompt prints its cwd, and a line wider than the 120-column terminal
// wraps differently per agent name, which would split one grouped request into several (macOS
// os.tmpdir() is /var/folders/…, long enough to wrap).
const TMP = process.platform === 'win32' ? os.tmpdir() : '/tmp';
const DATA = fs.mkdtempSync(path.join(TMP, 'keelfleet-data-'));
const REPO = fs.mkdtempSync(path.join(TMP, 'keelfleet-repo-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server, H;

const api = async (method, url, body) => raw(method, url, await require('./harness').asPage(raw, method, url, body));
async function raw(method, url, body) {
  const r = await fetch(U + url, { method, headers: { 'content-type': 'application/json', 'x-keelfleet-token': H }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}
const state = async () => (await api('GET', '/api/state')).body;
const agent = async (name) => (await state()).agents.find((a) => a.name === name);
const log = (id) => { try { return fs.readFileSync(path.join(DATA, 'logs', `${id}.log`), 'utf8'); } catch { return ''; } };
async function until(fn, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(200); }
  throw new Error(`timed out waiting for ${what}`);
}
async function say(name, text) { const a = await agent(name); return api('POST', `/api/agents/${a.id}/send`, { text }); }

async function boot() {
  PORT = await require('./harness').freePort(); U = `http://127.0.0.1:${PORT}`;
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: REPO });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: REPO });
  fs.writeFileSync(path.join(DATA, 'engines.json'), JSON.stringify({
    fake: { label: 'Fake', bin: 'node', start: `node ${path.join(__dirname, 'fake-engine.js')}`, resume: `node ${path.join(__dirname, 'fake-engine.js')}`, paste: true, submitDelay: 150, nativeResume: false, ready: 'for shortcuts', flags: '', automated: true, modelFlag: '--model' },
    fake2: { label: 'Fake Two', bin: 'node', start: `node ${path.join(__dirname, 'fake-engine.js')}`, resume: `node ${path.join(__dirname, 'fake-engine.js')}`, paste: true, submitDelay: 150, nativeResume: false, ready: 'for shortcuts', flags: '', automated: true, modelFlag: '-m' },
    stale: { label: 'Stale', bin: 'node', start: `node ${path.join(__dirname, 'fake-engine.js')}`, resume: `node ${path.join(__dirname, 'fake-engine.js')} --no-conversation`, paste: true, submitDelay: 150, nativeResume: true, ready: 'for shortcuts', flags: '', automated: true },
    ghost: { label: 'Ghost CLI', bin: 'definitely-not-installed-xyz', start: 'definitely-not-installed-xyz', flags: '' },
  }));
  server = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, KEELFLEET_DATA: DATA, KEELFLEET_PORT: String(PORT), KEELFLEET_START_SPACING_MS: '600', KEELFLEET_CHECKPOINT_MIN: '0', KEELFLEET_UNKNOWN_SCREEN_MS: '3000', KEELFLEET_PROJECTS_DIR: path.join(DATA, 'projects'),
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }, stdio: 'ignore' });
  await until(() => fs.existsSync(path.join(DATA, 'token')), 5000, 'token');
  H = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
  await until(async () => { try { return (await fetch(U + '/api/state', { headers: { 'x-keelfleet-token': H } })).ok; } catch { return false; } }, 8000, 'server');
  return { PORT, U, H, server };
}
const stop = () => { if (server) server.kill('SIGTERM'); };
// The project and its four teammates, all running. Returns the project's id.
async function team() {
  const p = await api('POST', '/api/projects', { path: REPO, name: 'demo' });
  assert.equal(p.status, 200); const PID = p.body.id; pid = PID;
  assert.equal(p.body.policy.route, 'captain');
  for (const [name, roleKey] of [['Captain', 'manager'], ['Architect', 'lead'], ['Builder', 'developer'], ['QA', 'qa']]) {
    const r = await api('POST', '/api/agents', { projectId: PID, name, roleKey, engine: 'fake' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  const s = await state();
  assert.ok(s.agents.some((a) => a.queued), 'later agents should be queued');
  await until(async () => (await state()).agents.every((a) => a.live), 15000, 'all agents live');
  return PID;
}
let pid;

// Risk-based review. Builder's branch builds up across these tests, and risk covers the whole
// unmerged branch (that is what a merge would bring in).
const WT = () => path.join(REPO, '.keelfleet', 'worktrees', 'builder');
function commit(files, msg) {
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(WT(), f)), { recursive: true }); fs.writeFileSync(path.join(WT(), f), text); }
  execFileSync('git', ['add', '-A', '--', ...Object.keys(files)], { cwd: WT() });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', msg], { cwd: WT() });
}
const taskById = async (id) => (await state()).tasks.find((x) => x.id === id);
// A new task may start a new conversation (E5); the fake CLI then asks its startup question again: allow it.
const got = async (name, taskId) => { const a = await agent(name); await until(async () => { await answerOpenPrompts(); return new RegExp(`GOT: .*${taskId}`).test(log(a.id).replace(/\r?\n/g, '')) && (await agent(name)).live; }, 20000, `${name} has task ${taskId}`); };
async function finish(title, summary) {
  const b = await agent('Builder');
  const t = await api('POST', '/api/tasks', { projectId: pid, title, agentId: b.id });
  await got('Builder', t.body.id);
  await say('Builder', `!crew done "${summary}"`);
  return t.body.id;
}

async function answerOpenPrompts() {
  for (const pr of (await state()).prompts.filter((p) => p.status === 'open')) await api('POST', `/api/prompts/${pr.id}/answer`, { option: '1' });
}
// Run crew cmd as an agent and wait for its reply in that agent's terminal.
async function cmd(name, text, expect) {
  const a = await agent(name);
  const before = log(a.id).length;
  await say(name, `!crew cmd "${text}"`);
  // typed commands wait behind anything else queued for that terminal (e.g. routed permission requests)
  return until(() => { const out = log(a.id).slice(before).replace(/\r?\n/g, ' '); return expect.test(out) ? out : null; }, 30000, `${name}: ${text}`);
}
const lastComment = async (id) => { const t = await taskById(id); return (t.comments || [])[t.comments.length - 1] || {}; };

const useToken = (t) => { H = t; }; // after it was changed in a test
module.exports = { useToken, ROOT, TMP, DATA, REPO, sleep, api, state, agent, log, until, say, boot, stop, team, WT, commit, taskById, got, finish, answerOpenPrompts, cmd, lastComment };
