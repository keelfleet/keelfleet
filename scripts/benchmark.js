#!/usr/bin/env node
// What a team costs, measured: gives a real team a fixed task and reports the tokens and the engines' own cost
// estimate. IT SPENDS YOUR PLAN: every agent is a real CLI, signed in as you. It works in a temporary project and
// data folder, on its own port, and never touches your own Keelfleet.
//
//   node scripts/benchmark.js simple|complex|webapp [--server <checkout>] [--engine claude] [--max-usd 5] [--minutes 45] [--out file.json] [--keep] [--sandbox]
//
// --server: measure another checkout of Keelfleet (to compare two versions). The script plays the human: it accepts
// plans, allows requests rated low risk, refuses the rest, and approves finished work and the merge.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1]; };
const TESTS = {
  simple: {
    team: [['Captain', 'manager'], ['Builder', 'developer']], maxUsd: 5,
    title: 'Temperature converter',
    detail: 'A command-line temperature converter in Node.js, with no dependencies and no installs. "node convert.js 100 C F" prints 212. It supports C, F and K, and refuses bad input (not a number, unknown unit, below absolute zero) with a clear message and exit code 1. Tests run with "npm test" (node --test). Add a short README.',
  },
  complex: {
    team: [['Captain', 'manager'], ['Architect', 'lead'], ['Builder', 'developer'], ['Critic', 'reviewer'], ['Tester', 'qa']], maxUsd: 15,
    title: 'Bookmarks API',
    detail: 'A bookmarks REST API in Node.js using only built-in modules (no dependencies, no installs), listening on PORT. Bookmarks have url, title, tags and createdAt, and are kept in a JSON file. Create, read, update and delete; list with search by text, filter by tag, and pagination; validation with clear 400 errors; 404 for unknown ids. Tests run with "npm test" (node --test) and cover every endpoint. Add a README with example requests.',
  },
  // Like the five-agent web app of the v3 runs, without installs, so the script never has to allow one.
  webapp: {
    team: [['Captain', 'manager'], ['Architect', 'lead'], ['Builder', 'developer'], ['Critic', 'reviewer'], ['Tester', 'qa']], maxUsd: 8,
    title: 'Bookmarks web app',
    detail: 'A bookmarks web app to open in the browser, in Node.js using only built-in modules (no dependencies, no installs). "npm start" serves the page and its API on PORT (3000 by default). On the page: add a bookmark (address, title, tags), edit and delete it, search by text, filter by tag, and see clear messages for bad input. A JSON API under /api/bookmarks does the same; unknown ids give 404 and bad input 400. Bookmarks are kept in a file and survive a restart. Plain HTML, CSS and JavaScript, usable on a phone and by keyboard, with user text never run as HTML. Tests with node:test for the API and the page\'s logic, run by "npm test". A README says how to run it, and docs/api.md describes the API.',
  },
};
const name = argv[0]; const T = TESTS[name];
if (!T) { console.error('usage: node scripts/benchmark.js simple|complex|webapp [--server <checkout>] [--engine claude] [--max-usd n] [--minutes n] [--out file.json] [--keep] [--sandbox]'); process.exit(2); }

const root = path.resolve(opt('server', path.join(__dirname, '..')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-bench-')); const repo = path.join(work, 'project'); const data = path.join(work, 'data');
  fs.mkdirSync(repo); fs.mkdirSync(data);
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Bench', GIT_AUTHOR_EMAIL: 'bench@example.com', GIT_COMMITTER_NAME: 'Bench', GIT_COMMITTER_EMAIL: 'bench@example.com' } });
  git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'Start');
  const port = await freePort(); const U = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [path.join(root, 'server.js')], { cwd: root, env: { ...process.env, KEELFLEET_DATA: data, KEELFLEET_PORT: String(port), KEELFLEET_PROJECTS_DIR: path.join(work, 'projects') }, stdio: 'ignore' });
  let over = false; server.on('exit', () => { over = true; });
  const stop = async () => { if (!over) { server.kill('SIGTERM'); for (let i = 0; i < 50 && !over; i++) await sleep(100); } if (!argv.includes('--keep')) fs.rmSync(work, { recursive: true, force: true }); };
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => stop().then(() => process.exit(1)));
  let token; for (let i = 0; i < 100 && !token; i++) { await sleep(100); try { token = fs.readFileSync(path.join(data, 'token'), 'utf8').trim(); await fetch(`${U}/`); } catch { token = null; } }
  const api = async (method, url, body) => { const r = await fetch(U + url, { method, headers: { 'content-type': 'application/json', 'x-keelfleet-token': token }, body: body ? JSON.stringify(body) : undefined }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(`${method} ${url}: ${j.error || r.status}`); return j; };
  const started = Date.now(); let last = ''; let moved = Date.now(); const log = (x) => { if (x !== last) { last = x; moved = Date.now(); console.log(`[${name} ${String(Math.round((Date.now() - started) / 1000)).padStart(4)}s] ${x}`); } };
  const human = { allowed: 0, refused: 0, questions: 0 }; let outcome = 'out of time'; let id;
  try {
    id = (await api('POST', '/api/projects', { path: repo, name })).id;
    await api('PATCH', `/api/projects/${id}`, { budget: { limit: Number(opt('max-usd', T.maxUsd)), unit: 'usd' } });
    // --sandbox: in sandbox mode. On macOS, Claude Code then needs CLAUDE_CODE_OAUTH_TOKEN (README, Sandbox mode).
    if (argv.includes('--sandbox')) await api('PATCH', `/api/projects/${id}`, { policy: { sandbox: true, envAllow: 'CLAUDE_CODE_OAUTH_TOKEN' } });
    const team = []; for (const [n, roleKey] of T.team) team.push(await api('POST', '/api/agents', { projectId: id, name: n, roleKey, engine: opt('engine', 'claude') }));
    const top = await api('POST', '/api/tasks', { projectId: id, title: T.title, detail: T.detail, agentId: team[0].id });
    const end = started + Number(opt('minutes', 45)) * 60000;
    while (Date.now() < end && !over) {
      const s = await api('GET', '/api/state'); const t = s.tasks.find((x) => x.id === top.id); const p = s.projects[0];
      const tries = [];
      for (const x of s.prompts) if (x.routedTo === 'human') { const no = x.risk !== 'low' || x.sensitive || x.kind === 'login'; human[no ? 'refused' : 'allowed']++; log(`${no ? 'refused' : 'allowed'}: ${(x.command || x.question).replace(/\s+/g, ' ').slice(0, 110)}`); tries.push(api('POST', `/api/prompts/${x.id}/answer`, { option: no ? 'deny' : x.options[0].n })); }
      for (const q of s.questions) if (q.status === 'open') { human.questions++; tries.push(api('POST', `/api/questions/${q.id}/answer`, { text: 'Approved. Go ahead with your plan and decide the details yourself.' })); }
      for (const q of p.teamPlans || []) if (q.status === 'open') tries.push(api('POST', `/api/projects/${id}/plans/${q.id}`, { accept: true }));
      if (s.tasks.some((x) => x.status === 'review' && x.stage === 'human')) tries.push(api('POST', `/api/projects/${id}/approve-all`, { ids: s.tasks.filter((x) => x.status === 'review' && x.stage === 'human').map((x) => x.id) }));
      for (const m of s.merges) if (m.status === 'open') tries.push(api('POST', `/api/merges/${m.id}/approve`, {}));
      for (const r of await Promise.allSettled(tries)) if (r.status === 'rejected') log(`not done: ${r.reason.message.slice(0, 200)}`);
      log(`${s.tasks.filter((x) => x.status === 'done').length}/${s.tasks.length} tasks done, $${p.usage.cost.toFixed(2)}, ${Math.round(p.usage.tokens / 1000)}k tokens`);
      if (t && t.status === 'done') { outcome = 'finished'; break; }
      if (p.budget && p.budget.stopped) { outcome = 'stopped by the budget'; break; }
      if (s.agents.some((a) => a.working || a.queued)) moved = Date.now();
      if (Date.now() - moved > 5 * 60000) { outcome = 'stalled: nobody worked for 5 minutes'; break; }
      await sleep(3000);
    }
    // Turns still running when the goal is done were paid for too: wait for them, at most 3 minutes.
    const tail = Date.now() + 180000; let unfinished = [];
    for (let calm = 0; calm < 3 && Date.now() < tail && !over;) { await sleep(2000); unfinished = (await api('GET', '/api/state')).agents.filter((a) => a.working || a.queued).map((a) => a.name); calm = unfinished.length ? 0 : calm + 1; }
    const all = (await api('GET', '/api/state')).tasks; const checks = all.filter((x) => (x.checkers || []).length).map((x) => ({ task: x.title, risk: x.risk && x.risk.level, by: x.checkers.map((c) => `${c.name}: ${c.done || 'pending'}`) }));
    const u = await api('GET', `/api/projects/${id}/usage`);
    let tests = 'no package.json'; if (fs.existsSync(path.join(repo, 'package.json'))) { try { execFileSync('npm', ['test'], { cwd: repo, stdio: 'pipe', timeout: 120000 }); tests = 'pass'; } catch { tests = 'fail'; } }
    const slim = (rows) => rows.map((x) => ({ label: x.label, tokens: x.tokens, cost: Number(x.cost.toFixed(4)), turns: x.turns }));
    const result = { test: name, outcome, projectTests: tests, minutes: Number(((Date.now() - started) / 60000).toFixed(1)), tokens: u.total.tokens, output: u.total.output, cost: Number(u.total.cost.toFixed(4)), turns: u.total.turns, cacheHitRate: u.hitRate && Number(u.hitRate.toFixed(3)), human, unfinished, tasks: all.length, checks, byAgent: slim(u.byAgent), byModel: slim(u.byModel), reasons: u.reasons.map((r) => `${Math.round(r.share * 100)}% ${r.text}`) };
    console.log(JSON.stringify(result, null, 2)); if (opt('out')) fs.writeFileSync(opt('out'), JSON.stringify(result, null, 2));
  } finally { await stop(); }
  process.exit(outcome === 'finished' ? 0 : 1);
})().catch((e) => { console.error(e.message); process.exit(1); });
