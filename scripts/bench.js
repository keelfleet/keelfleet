#!/usr/bin/env node
// Fixed workloads with fake AI CLIs, to compare two versions of Keelfleet. Costs nothing and touches only a temporary folder.
//   node scripts/bench.js <folder of a checkout with node_modules> [parts, e.g. start,api,load,git,page,text]
// Prints JSON. Run it alone on the machine, a few times, and compare medians.
const fs = require('fs'); const path = require('path'); const net = require('net'); const cp = require('child_process');
if (process.env.BENCH_COUNT) { preload(); return; }
if (process.argv[2] === '--fake') { fake(); return; }

const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..')); const PARTS = (process.argv[3] || 'start,api,load,git,page,text').split(',');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const now = () => performance.now(); const round = (n) => +n.toFixed(1);
const until = async (f, what, ms = 60000) => { const end = now() + ms; for (;;) { const v = await f(); if (v) return v; if (now() > end) throw new Error(`timed out: ${what}`); await sleep(25); } };
const pct = (list) => { const l = [...list].sort((a, b) => a - b); const at = (p) => round(l[Math.min(l.length - 1, Math.floor(l.length * p))] || 0); return { n: l.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) }; };
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (dir, ...a) => cp.execFileSync('git', a, { cwd: dir, encoding: 'utf8', env: ENV }).trim();
const words = (n) => 'The quick brown fox edits src/server.js and runs the tests again. '.repeat(Math.ceil(n / 66)).slice(0, n); const id = (i) => (i + 0xa00000000000).toString(16);
const dirs = []; process.on('exit', () => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
function tmp() { const d = fs.realpathSync(fs.mkdtempSync('/tmp/kf-bench-')); dirs.push(d); for (const x of ['home', 'data', 'projects']) fs.mkdirSync(path.join(d, x)); return d; }
function repo(dir, files) {
  fs.mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q', '-b', 'main');
  for (let i = 0; i < files; i++) { const f = path.join(dir, 'src', `d${i % 40}`, `f${i}.js`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `const a${i} = 1;\n`.repeat(40)); }
  git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'init'); return dir;
}
// 3 projects, 21 teammates with a worktree each, 200 tasks, 1000 events, 2000 usage rows.
function bigState(d) {
  const t = Date.now(); const s = { projects: [], agents: [], tasks: [], events: [], lessons: [], questions: [], prompts: [], merges: [], trash: [] }; const roles = ['manager', 'developer', 'reviewer', 'qa'];
  for (let i = 0; i < 3; i++) s.projects.push({ id: id(i), name: `Project ${i}`, path: repo(path.join(d, 'projects', `p${i}`), 200), createdAt: t, git: true, policy: { route: 'captain' }, allow: [], teamPlans: [], usage: { since: t, rows: [] } });
  for (let i = 0; i < 21; i++) {
    const p = s.projects[i % 3]; const cwd = path.join(p.path, '.keelfleet', 'worktrees', `agent-${i}`); git(p.path, 'worktree', 'add', '-q', '-b', `keelfleet/agent-${i}`, cwd, 'main'); fs.writeFileSync(path.join(cwd, `n${i}.js`), '1\n'); git(cwd, 'add', '-A'); git(cwd, 'commit', '-q', '-m', 'w');
    s.agents.push({ id: id(100 + i), projectId: p.id, name: `Agent${i}`, slug: `agent-${i}`, engine: 'claude', mode: 'chat', roleKey: roles[Math.min(3, Math.floor(i / 3))], level: i < 3 ? 'manager' : 'member', purpose: words(80), isolate: true, baseBranch: 'main', cwd, hasRun: true, createdAt: t });
  }
  for (let i = 0; i < 200; i++) { const a = s.agents[i % 12]; const done = i < 186; s.tasks.push({ id: id(1000 + i), projectId: a.projectId, agentId: a.id, title: `Task ${i} ${words(40)}`, detail: words(600), status: done ? 'done' : 'todo', top: false, priority: 'medium', createdBy: 'You', at: t - i * 6e4, createdAt: t - i * 6e4, doneAt: done ? t - i * 5e4 : undefined, summary: words(900), files: Array.from({ length: 12 }, (_, k) => `src/d${k}/f${i}.js`), approvals: [], comments: Array.from({ length: 4 }, (_, k) => ({ by: 'Critic', at: t, text: words(500 + k) })) }); }
  for (let i = 0; i < 1000; i++) s.events.push({ id: id(9000 + i), at: t - i * 1000, kind: 'task', text: words(140), projectId: s.projects[i % 3].id, agentId: s.agents[i % 12].id });
  for (let i = 0; i < 2000; i++) { const a = s.agents[i % 12]; s.projects.find((p) => p.id === a.projectId).usage.rows.push({ a: a.id, name: a.name, role: a.roleKey, t: id(1000 + (i % 200)), title: 'Task', m: `model-${i % 10}`, input: 1000, output: 200, cacheRead: 8000, cacheWrite: 500, cost: 0.01, turns: 1 }); }
  fs.writeFileSync(path.join(d, 'data', 'state.json'), JSON.stringify(s), { mode: 0o600 }); return s;
}
async function server(d, extra = {}, samePort = 0) {
  const port = samePort || await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => r(p)); }); });
  const fakeCmd = `node ${__filename} --fake {flags}`; fs.writeFileSync(path.join(d, 'data', 'engines.json'), JSON.stringify({ claude: { bin: 'node', cliHelp: '--effort --strict-mcp-config --tools --settings --model --system-prompt', chatStart: fakeCmd, start: fakeCmd, resume: fakeCmd } }));
  const env = { ...ENV, HOME: path.join(d, 'home'), KEELFLEET_DATA: path.join(d, 'data'), KEELFLEET_PROJECTS_DIR: path.join(d, 'projects'), KEELFLEET_PORT: String(port), KEELFLEET_START_SPACING_MS: '100', KEELFLEET_CHECKPOINT_MIN: '0', KEELFLEET_CAPTAIN_STEPS: 'off', BENCH_COUNT: path.join(d, 'count.json'), ...extra };
  for (const k of Object.keys(env)) if (/^(CLAUDE|KEELFLEET_(URL|AGENT_TOKEN|TOKEN))/.test(k)) delete env[k];
  const log = fs.openSync(path.join(d, 'log'), 'a'); const t0 = now(); const proc = cp.spawn(process.execPath, ['-r', __filename, path.join(ROOT, 'server.js')], { env, stdio: ['ignore', log, log], cwd: d }); let gone = false; proc.on('exit', () => { gone = true; }); process.on('exit', () => { if (!gone) proc.kill('SIGKILL'); });
  await until(async () => { if (gone) throw new Error(fs.readFileSync(path.join(d, 'log'), 'utf8').slice(-600)); try { return (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch { return false; } }, 'start'); const startMs = now() - t0;
  const token = fs.readFileSync(path.join(d, 'data', 'token'), 'utf8').trim();
  const api = async (method, url, body, h = { 'x-keelfleet-token': token }) => { const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'content-type': 'application/json', ...h }, body: body ? JSON.stringify(body) : undefined }); const text = await r.text(); if (!r.ok) throw new Error(`${method} ${url} ${r.status} ${text.slice(0, 200)}`); return JSON.parse(text); };
  const cpu = () => cp.execFileSync('ps', ['-o', 'time=', '-p', String(proc.pid)], { encoding: 'utf8' }).trim().split(':').map(Number).reduce((x, y) => x * 60 + y, 0); const rss = () => Number(cp.execFileSync('ps', ['-o', 'rss=', '-p', String(proc.pid)], { encoding: 'utf8' })) / 1024;
  const count = async () => { await sleep(250); return JSON.parse(fs.readFileSync(path.join(d, 'count.json'), 'utf8')); };
  return { port, token, startMs, api, cpu, rss, count, stop: async () => { proc.kill('SIGTERM'); const end = now() + 8000; while (!gone && now() < end) await sleep(25); if (!gone) proc.kill('SIGKILL'); } };
}
const minus = (a, b) => ({ git: a.git - b.git, gitBlockedMs: round(a.blockedMs - b.blockedMs), stateWrites: a.writes - b.writes, stateWritesIdentical: a.same - b.same });
function listen(s) { const { WebSocket } = require(path.join(ROOT, 'node_modules', 'ws')); const ws = new WebSocket(`ws://127.0.0.1:${s.port}/ws?token=${s.token}`, ['keelfleet', `key.${s.token}`]); /* the address is for versions before 0.4 */ const got = { n: 0, bytes: 0, states: 0, biggest: 0 }; ws.on('message', (m) => { got.n++; got.bytes += m.length; if (String(m.subarray(0, 15)) === '{"type":"state"') { got.states++; got.biggest = Math.max(got.biggest, m.length); } }); return new Promise((r) => ws.on('open', () => r({ ws, got }))); }

const RUN = {
  async start() { const d = tmp(); bigState(d); const l = []; for (let i = 0; i < 5; i++) { const s = await server(d); l.push(s.startMs); await s.stop(); } return { startMs: pct(l).p50 }; },
  async api() {
    const d = tmp(); bigState(d); const s = await server(d); await sleep(7000); const state = []; const small = []; for (let i = 0; i < 300; i++) { let t = now(); await s.api('GET', '/api/state'); state.push(now() - t); t = now(); await fetch(`http://127.0.0.1:${s.port}/health`); small.push(now() - t); }
    const { ws, got } = await listen(s); await sleep(1500); const n = { ...got }; const c0 = await s.count(); const u = s.cpu(); await sleep(20000); const c1 = await s.count(); const r = { stateMs: pct(state), healthMs: pct(small), idle20s: { pushes: got.n - n.n, MB: round((got.bytes - n.bytes) / 1e6), cpuS: round(s.cpu() - u), ...minus(c1, c0) }, rssMB: round(s.rss()) }; ws.close(); await s.stop(); return r;
  },
  // N teammates work at the same time: 100 tool calls each, one every 50 ms.
  async load() {
    const out = {}; for (const n of [1, 5, 10, 20]) {
      const d = tmp(); const st = bigState(d); const s = await server(d, { BENCH_CALLS: '100' }); const team = st.agents.slice(0, n); for (const a of team) await s.api('POST', `/api/agents/${a.id}/start`); await until(async () => { const x = (await s.api('GET', '/api/state')).agents; return team.every((a) => { const y = x.find((z) => z.id === a.id); return y.live && !y.working; }); }, 'the team runs'); await sleep(1500);
      const { ws, got } = await listen(s); await sleep(500); const before = { ...got }; const c0 = await s.count(); const u = s.cpu(); const t0 = now(); const lat = []; let on = true; const probe = (async () => { while (on) { const t = now(); await fetch(`http://127.0.0.1:${s.port}/health`); lat.push(now() - t); await sleep(20); } })();
      await Promise.all(team.map((a) => s.api('POST', `/api/agents/${a.id}/send`, { text: 'BURST' }))); await Promise.all(team.map((a) => until(async () => (await s.api('GET', `/api/agents/${a.id}/chat`)).events.some((e) => e.text === 'BURST DONE'), 'the burst'))); const sec = (now() - t0) / 1000; on = false; await probe; const c1 = await s.count();
      out[`agents${n}`] = { seconds: round(sec), messagesPerS: round((got.n - before.n) / sec), MB: round((got.bytes - before.bytes) / 1e6), statePushes: got.states - before.states, biggestPushKB: round(got.biggest / 1024), cpuS: round(s.cpu() - u), rssMB: round(s.rss()), loopDelayMs: c1.delay, healthMs: pct(lat), ...minus(c1, c0) }; ws.close(); await s.stop();
    } return out;
  },
  async git() {
    const d = tmp(); const r = repo(path.join(d, 'projects', 'r'), 2000); const s = await server(d); const p = await s.api('POST', '/api/projects', { path: r, name: 'g' }); const team = []; for (const [name, roleKey] of [['Dev', 'developer'], ['Ann', 'developer'], ['Crit', 'reviewer']]) team.push(await s.api('POST', '/api/agents', { projectId: p.id, name, engine: 'claude', roleKey }));
    const all = await until(async () => { const x = (await s.api('GET', '/api/state')).agents; return x.every((a) => a.live && a.cwd && !a.working) ? x : null; }, 'the team runs'); for (const n of ['Dev', 'Ann']) { const a = all.find((x) => x.name === n); for (let i = 0; i < 10; i++) { fs.writeFileSync(path.join(a.cwd, `${n}${i}.js`), 'export const x = 1;\n'.repeat(60)); git(a.cwd, 'add', '-A'); git(a.cwd, 'commit', '-q', '-m', `c${i}`); } }
    const t = await s.api('POST', '/api/tasks', { projectId: p.id, title: 'Build it', agentId: team[0].id }); await sleep(1500); const tokens = JSON.parse(fs.readFileSync(path.join(d, 'data', 'agent-tokens.json'), 'utf8'));
    const step = async (f) => { const c0 = await s.count(); const lat = []; let on = true; const probe = (async () => { while (on) { const q = now(); await fetch(`http://127.0.0.1:${s.port}/health`); lat.push(now() - q); await sleep(2); } })(); await sleep(50); const q = now(); await f(); const ms = now() - q; await sleep(300); on = false; await probe; return { requestMs: round(ms), worstOtherRequestMs: pct(lat).max, ...minus(await s.count(), c0) }; };
    const finish = await step(() => s.api('POST', '/api/crew', { cmd: 'done', taskId: t.id, text: 'built it; tests pass' }, { 'x-keelfleet-agent-token': tokens[team[0].id] })); const merge = await step(() => s.api('POST', `/api/agents/${team[1].id}/merge`, {})); await s.stop(); return { finish, merge };
  },
  // What the page does for one update of the big project: parse, render, lay out. 15 updates per view.
  async page() {
    const { findChrome, launch } = require(path.join(__dirname, '..', 'test', 'browser.js')); const bin = findChrome(); if (!bin) return 'no Chrome'; const d = tmp(); const st = bigState(d); let s = await server(d); const page = await launch(bin); const out = {};
    try {
      const url = `http://127.0.0.1:${s.port}/?token=${s.token}`; await page.go(url); await page.eval("localStorage.setItem('keelfleet-onboarded','1'); return 1");
      for (const view of ['simple', 'dev']) {
        await page.eval(`localStorage.setItem('keelfleet-view','${view}'); return 1`); await page.go(url); await page.until("document.querySelector('#conn').textContent === 'connected'");
        await page.eval("const P = WebSocket.prototype; const o = Object.getOwnPropertyDescriptor(P, 'onmessage'); window.__t = []; Object.defineProperty(P, 'onmessage', { ...o, set(f) { o.set.call(this, (m) => { const a = performance.now(); f(m); document.body.getBoundingClientRect(); if (String(m.data).startsWith('{\"type\":\"state\"')) window.__t.push(performance.now() - a); }); } }); return 1");
        const { port } = s; await s.stop(); await page.until("document.querySelector('#conn').textContent !== 'connected'"); s = await server(d, {}, port); await page.until("document.querySelector('#conn').textContent === 'connected'", 20000); await sleep(1500); await page.eval('window.__t = []; return 1');
        for (let i = 0; i < 15; i++) { await s.api('PATCH', `/api/tasks/${st.tasks[190].id}`, { title: `Renamed ${view} ${i}` }); await sleep(400); }
        out[view] = { updateMs: pct(await page.eval('return window.__t')), nodes: await page.eval("return document.querySelectorAll('*').length") };
      }
    } finally { await page.close(); await s.stop(); } return out;
  },
  // What teammates are told at their start, and the skills: characters / 4 is close enough to compare versions.
  async text() {
    const d = tmp(); const r = repo(path.join(d, 'projects', 'r'), 20); const s = await server(d); const p = await s.api('POST', '/api/projects', { path: r, name: 'g' }); const tok = (x) => Math.round(x.length / 4); const out = {};
    for (const roleKey of ['manager', 'developer', 'reviewer', 'qa']) { const a = await s.api('POST', '/api/agents', { projectId: p.id, name: `x${roleKey}`, engine: 'claude', roleKey }); await until(async () => { const x = (await s.api('GET', '/api/state')).agents.find((y) => y.id === a.id); return x.live && !x.working; }, roleKey); const said = async () => (await s.api('GET', `/api/agents/${a.id}/chat`)).events.filter((e) => e.role === 'keelfleet').map((e) => e.text); const first = await said();
      await s.api('POST', `/api/agents/${a.id}/stop`); await until(async () => !(await s.api('GET', '/api/state')).agents.find((y) => y.id === a.id).live, 'stopped'); await s.api('POST', '/api/tasks', { projectId: p.id, title: 'Add a footer', detail: words(300), agentId: a.id }); await s.api('POST', `/api/agents/${a.id}/start`); await until(async () => (await said()).length > first.length, 'its task'); await sleep(500); out[roleKey] = { briefTokens: tok(first.join('\n')), resumeWithTaskTokens: tok((await said()).slice(first.length).join('\n')) }; }
    await s.stop(); const skills = path.join(ROOT, 'skills', 'defaults'); out.skills = Object.fromEntries(fs.readdirSync(skills).filter((n) => fs.existsSync(path.join(skills, n, 'SKILL.md'))).map((n) => [n, tok(fs.readFileSync(path.join(skills, n, 'SKILL.md'), 'utf8'))])); return out;
  },
};
(async () => { const out = {}; for (const p of PARTS) out[p] = await RUN[p](); console.log(JSON.stringify(out, null, 1)); process.exit(0); })().catch((e) => { console.error(e); process.exit(1); });

// Loaded into the measured server: counts git calls, the time they block, state writes, and how late the event loop runs.
function preload() {
  const file = process.env.BENCH_COUNT; delete process.env.BENCH_COUNT; const c = { git: 0, blockedMs: 0, writes: 0, same: 0, delay: {} }; const write = fs.writeFileSync; let last = '';
  for (const k of ['execFileSync', 'spawnSync', 'execFile', 'spawn']) { const o = cp[k]; cp[k] = function (b, ...a) { const isGit = String(b).split('/').pop() === 'git'; if (isGit) c.git++; const t = performance.now(); try { return o.call(this, b, ...a); } finally { if (k.endsWith('Sync')) c.blockedMs += performance.now() - t; } }; }
  fs.writeFileSync = function (f, data, ...a) { if (/state\.json\.tmp$/.test(String(f))) { c.writes++; if (String(data) === last) c.same++; last = String(data); } return write.call(this, f, data, ...a); };
  const h = require('perf_hooks').monitorEventLoopDelay({ resolution: 10 }); h.enable(); setInterval(() => { c.delay = { p50: +(h.percentile(50) / 1e6).toFixed(1), p99: +(h.percentile(99) / 1e6).toFixed(1), max: +(h.max / 1e6).toFixed(1) }; try { write(`${file}.new`, JSON.stringify(c)); fs.renameSync(`${file}.new`, file); } catch { /* the folder is gone */ } }, 100).unref();
}
// An AI CLI that answers at once, and on "BURST" makes BENCH_CALLS tool calls.
function fake() {
  const sid = '11111111-1111-4111-8111-111111111111'; const say = (x) => process.stdout.write(`${JSON.stringify(x)}\n`); const a = (content) => say({ type: 'assistant', message: { role: 'assistant', content }, parent_tool_use_id: null, session_id: sid });
  const end = () => say({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: sid, modelUsage: { m: { inputTokens: 1000, outputTokens: 200, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01 } } }); let buf = ''; let began = false;
  process.stdin.setEncoding('utf8'); process.stdin.on('end', () => process.exit(0)); process.stdin.on('data', (x) => { buf += x; let j; while ((j = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, j); buf = buf.slice(j + 1); let m; try { m = JSON.parse(l); } catch { continue; } if (m.type !== 'user') continue; if (!began) { began = true; say({ type: 'system', subtype: 'init', session_id: sid, model: 'm' }); }
    if (!/BURST/.test(l)) { a([{ type: 'text', text: 'ready' }]); end(); continue; } let i = 0; const t = setInterval(() => { const tid = `t${i}`; a([{ type: 'tool_use', id: tid, name: 'Bash', input: { command: `git status # ${i}` } }]); say({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: 'line of output\n'.repeat(200) }] }, parent_tool_use_id: null, session_id: sid }); if (++i >= Number(process.env.BENCH_CALLS || 100)) { clearInterval(t); a([{ type: 'text', text: 'BURST DONE' }]); end(); } }, 50); } });
}
