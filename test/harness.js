// A Keelfleet server for one end-to-end test file: its own data folder, port and git repo.
// Fake engines from fake-engine.js stand in for agent CLIs.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const ROOT = path.join(__dirname, '..');
// Short paths: the fake prompt prints its cwd, and a wrapped line changes how prompts are grouped.
const TMP = process.platform === 'win32' ? os.tmpdir() : '/tmp';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GIT_ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

async function until(fn, ms = 15000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(200); }
  throw new Error(`timed out waiting for ${what}`);
}

function makeRepo(prefix = 'keelfleet-repo-') {
  const dir = fs.mkdtempSync(path.join(TMP, prefix));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir, env: { ...process.env, ...GIT_ENV } });
  return dir;
}
const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } }).trim();

const fake = path.join(__dirname, 'fake-engine.js');
const ENGINES = {
  fake: { label: 'Fake', bin: 'node', start: `node ${fake}`, resume: `node ${fake}`, paste: true, submitDelay: 150, nativeResume: false, ready: 'for shortcuts', flags: '', automated: true, modelFlag: '--model' },
};

// A stand-in for Claude Code gets a stand-in for its --help too: the tests need no CLI on this computer, and don't depend on its version.
const HELP = '--effort --strict-mcp-config --tools --settings --model --system-prompt --append-system-prompt --permission-mode --permission-prompt-tool --include-partial-messages --add-dir --allowedTools --disallowedTools --resume --continue --session-id';
const withHelp = (e) => (e && e.cliHelp === undefined && /^node /.test(e.chatStart || '') ? { ...e, cliHelp: HELP } : e);

// A port nothing listens on now (asked from the OS), so parallel test files never collide.
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer(); srv.unref(); srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

// What the page sends along when you approve something: which state of the task, merge, demo or branch you saw. A test that
// sends its own, or uses raw(), leaves that out.
async function asPage(raw, method, url, body) {
  const m = /^\/api\/(tasks|merges|projects|agents)\/([\w-]+)(?:\/(demo\/approve|approve-all|approve|merge))?$/.exec(url); const b = body || {}; let more = {};
  if (!m || !(m[3] || (method === 'PATCH' && b.status === 'done')) || 'tip' in b || 'sig' in b) return body;
  const s = (await raw('GET', '/api/state')).body; const [, kind, id, action] = m; const x = (s[kind] || []).find((y) => y.id === id); if (!x) return body;
  if (kind === 'tasks') more = { sig: x.sig }; else if (kind === 'merges') more = { sig: x.sig || x.tip }; else if (action === 'demo/approve') more = { at: (x.demo || {}).at };
  else if (action === 'approve-all') more = { sigs: Object.fromEntries(s.tasks.map((t) => [t.id, t.sig])) };
  else if (action === 'merge') { const p = s.projects.find((y) => y.id === x.projectId); try { more = { tip: execFileSync('git', ['rev-parse', '--verify', '-q', `refs/heads/${x.branch}`], { cwd: p.path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }; } catch { more = { tip: '' }; } }
  return { ...more, ...b };
}

// Starts a server. Returns helpers bound to it; call stop() when done.
// engines: more engines.json entries (e.g. a fake structured CLI for chat mode), merged over the fake engine.
async function startServer({ env = {}, data, engines = {} } = {}) {
  const PORT = await freePort();
  const U = `http://127.0.0.1:${PORT}`;
  const DATA = data || fs.mkdtempSync(path.join(TMP, 'keelfleet-data-'));
  const HOME = path.join(DATA, 'home'); fs.mkdirSync(HOME, { recursive: true }); // your own folders stay out of it
  fs.writeFileSync(path.join(DATA, 'engines.json'), JSON.stringify({ ...ENGINES, ...Object.fromEntries(Object.entries(engines).map(([n, e]) => [n, withHelp(e)])) }));
  // For a test that needs Claude Code installed: the last one on the PATH, so a real one, or one a test brings, comes first. In the files a login shell reads.
  if ((env.HOME || HOME) !== os.homedir()) for (const f of ['.profile', '.bash_profile', '.zprofile']) { const at = path.join(env.HOME || HOME, f); if (!fs.existsSync(at)) fs.writeFileSync(at, `export PATH="$PATH:${path.join(ROOT, 'test', 'bin')}"\n`); }
  const proc = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    env: { ...process.env, HOME, GIT_CONFIG_GLOBAL: path.join(env.HOME || HOME, '.gitconfig'), CLAUDE_CONFIG_DIR: path.join(DATA, 'claude-home'), KEELFLEET_DATA: DATA, KEELFLEET_PORT: String(PORT), KEELFLEET_START_SPACING_MS: '300', KEELFLEET_CHECKPOINT_MIN: '0', KEELFLEET_CAPTAIN_STEPS: 'off',
      KEELFLEET_AGENT_ENV: 'FAKE_STRUCT_LOG FAKE_NEXT_DIR FAKE_ASK_LOG FAKE_ENGINE_LOG FAKE_ACP_LOG FAKE_STRUCT_NO_CONTINUE', // what the fake CLIs read (S03)
      KEELFLEET_PROJECTS_DIR: path.join(DATA, 'projects'), ...GIT_ENV, ...env },
    stdio: 'ignore',
  });
  let exited = false; proc.on('exit', () => { exited = true; });
  await until(() => fs.existsSync(path.join(DATA, 'token')), 8000, 'token');
  const H = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
  async function raw(method, url, body, headers = {}) {
    const r = await fetch(U + url, { method, headers: { 'content-type': 'application/json', 'x-keelfleet-token': H, ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { j = text; }
    return { status: r.status, body: j, headers: r.headers };
  }
  const api = async (method, url, body, headers) => raw(method, url, await asPage(raw, method, url, body), headers);
  await until(async () => { try { return (await fetch(U + '/api/state', { headers: { 'x-keelfleet-token': H } })).ok; } catch { return false; } }, 10000, 'server');
  const state = async () => (await api('GET', '/api/state')).body;
  const agent = async (name) => (await state()).agents.find((a) => a.name === name);
  const log = (id) => { try { return fs.readFileSync(path.join(DATA, 'logs', `${id}.log`), 'utf8'); } catch { return ''; } };
  const agentToken = (id) => JSON.parse(fs.readFileSync(path.join(DATA, 'agent-tokens.json'), 'utf8'))[id];
  // Calls /api/crew as an agent, the way bin/crew does.
  // An approval and a PASS name the commit under review, as the request tells an agent to; say: exactly: true to leave that to the test.
  async function crew(a, { exactly, ...body }) {
    const pass = body.cmd === 'comment' && /^PASS/.test(body.text || '') && !/\b[0-9a-f]{12,64}\b/.test(body.text);
    if (!exactly && (pass || (body.cmd === 'approve' && !body.commit))) { const t = (await state()).tasks.find((x) => x.id === body.taskId); const c = t && t.commit && t.commit.slice(0, 12); if (c) body = pass ? { ...body, text: body.text.replace(/^PASS/, `PASS ${c}`) } : { ...body, commit: c }; }
    const r = await fetch(U + '/api/crew', { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-agent-token': agentToken(a.id) }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }
  // Answer every open prompt with option 1, so fake agents reach their ready screen.
  async function answerPrompts() {
    for (const p of (await state()).prompts.filter((x) => x.status === 'open')) await api('POST', `/api/prompts/${p.id}/answer`, { option: '1' });
  }
  async function stop() {
    if (exited) return;
    const done = new Promise((r) => proc.once('exit', r));
    proc.kill('SIGTERM');
    await Promise.race([done, sleep(5000)]);
  }
  return { U, PORT, DATA, H, proc, raw, api, state, agent, log, crew, agentToken, answerPrompts, stop, exited: () => exited };
}

module.exports = { asPage, freePort, startServer, makeRepo, git, until, sleep, TMP, GIT_ENV };
