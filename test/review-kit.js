// What the end-to-end tests for the two reviews share: a server of its own for each, with fakes instead of the AI CLIs.
const assert = require('node:assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { WebSocket } = require('ws');
const { startServer, makeRepo, git, until, TMP } = require('./harness');

const ROOT = path.join(__dirname, '..'); const FAKE = path.join(__dirname, 'fake-claude.js'); const tmp = (p) => fs.mkdtempSync(path.join(TMP, p)); const now = () => Date.now();
const claude = (habits = '') => ({ bin: 'node', chatStart: `node ${FAKE} ${habits} -p {flags}`, cliHelp: '--effort --strict-mcp-config --tools --settings --model' });
const ok = async (p) => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
// A server, a project and its team: names by role.
async function open(t, { team = {}, habits = '', env = {}, data, project = {}, engines = {} } = {}) {
  const K = await startServer({ data, env: { KEELFLEET_WAKE_MS: '200', ...env }, engines: { claude: claude(habits), ...engines } }); t.after(() => K.stop()); t.after(() => { if (!K.exited()) K.proc.kill('SIGKILL'); });
  if (data) return { K };
  const REPO = project.path || makeRepo(); const PID = (await ok(K.api('POST', '/api/projects', { path: REPO, name: 'Shop' }))).id;
  const add = (name, roleKey, more = {}) => ok(K.api('POST', '/api/agents', { projectId: PID, name, roleKey, engine: 'claude', ...more }));
  const T = {}; for (const [name, role] of Object.entries(team)) await add(name, role);
  const live = async (...names) => { for (const n of names) T[n] = await until(async () => { const a = await K.agent(n); return a && a.live && !a.working ? a : null; }, 20000, `${n} runs`); };
  await live(...Object.keys(team));
  const said = async (a) => (await K.api('GET', `/api/agents/${a.id}/chat`)).body.events.filter((e) => e.role === 'keelfleet').map((e) => e.text);
  const task = async (id) => (await K.state()).tasks.find((x) => x.id === id);
  const work = (a, f, text = '1\n') => { fs.mkdirSync(path.dirname(path.join(a.cwd, f)), { recursive: true }); fs.writeFileSync(path.join(a.cwd, f), text); git(a.cwd, 'add', '-A'); git(a.cwd, 'commit', '-q', '-m', f); };
  return { K, PID, REPO, T, add, live, said, task, work, proj: async () => (await K.state()).projects.find((x) => x.id === PID) };
}
// A state.json as Keelfleet left it when it closed.
function saved({ agents, tasks, policy = {}, extra = {} }) {
  const data = tmp('kf-data-'); const repo = makeRepo();
  fs.writeFileSync(path.join(data, 'state.json'), JSON.stringify({ projects: [{ id: 'aa', name: 'x', path: repo, git: true, policy: { route: 'captain', ...policy } }],
    agents: agents.map((a) => ({ projectId: 'aa', slug: a.name.toLowerCase(), purpose: '', engine: 'claude', command: '', isolate: true, mode: 'chat', status: 'stopped', createdAt: 1, hasRun: true, ...a })),
    tasks: tasks.map((t) => ({ projectId: 'aa', title: t.id, detail: '', priority: 'medium', createdBy: 'You', createdAt: now(), comments: [], approvals: [], top: false, ...t })), ...extra }));
  return data;
}
const raw = (K, method, url, headers = {}, body) => new Promise((resolve, reject) => { const r = http.request({ agent: false, host: '127.0.0.1', port: K.PORT, method, path: url, headers: { 'content-type': 'application/json', ...headers } }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: t })); }); r.on('error', reject); r.end(body); });
const wsOpen = (K, key = K.H, opts = {}, url = '/ws') => new Promise((resolve) => { const ws = new WebSocket(`ws://127.0.0.1:${K.PORT}${url}`, key === null ? [] : ['keelfleet', `key.${key}`], opts); const got = []; ws.got = got; ws.on('message', (m) => got.push(String(m))); ws.on('open', () => resolve({ ws, got, open: true })); ws.on('error', () => resolve({ ws, got, open: false })); });

module.exports = { ROOT, FAKE, tmp, now, claude, ok, open, saved, raw, wsOpen };
