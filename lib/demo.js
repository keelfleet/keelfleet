// Running a project's demo (A23): the app, from the main branch, on a free local port, in a folder inside the
// project's scratch space. Keelfleet owns the process, so it keeps running when the Captain's turn ends, and
// Stop really stops it. The server decides whether the command may run; this file only runs it.

const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const G = require('./git');
const { readLinked, write, straight } = require('./plainfile');
const MASK = require('./mask');

const START_MS = Number(process.env.KEELFLEET_DEMO_START_MS || 60000);
const running = new Map(); // projectId -> { child, stop }

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer(); srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});
const answers = (port, host) => new Promise((resolve) => {
  const c = net.connect({ port, host }); const end = (ok) => { c.destroy(); resolve(ok); };
  c.setTimeout(800, () => end(false)); c.on('connect', () => end(true)); c.on('error', () => end(false));
});

// ---------- packages (H10) ----------
// A fresh checkout has no node_modules. They come from a folder of this project whose lockfile is the same, or from an
// install you approve once for that lockfile. Only a lockfile's exact versions are ever installed.
const LOCKS = [['package-lock.json', 'npm ci'], ['npm-shrinkwrap.json', 'npm ci'], ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile'], ['yarn.lock', 'yarn install --frozen-lockfile']];
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex');
const read = (f) => { try { return readLinked(f); } catch { return null; } };
const packagesOf = (text) => { try { return JSON.parse(text).packages || null; } catch { return null; } };
// node_modules as a link to a folder outside the app's own. A branch, or an agent, can have put it there.
function noLinkedPackages(dir) {
  const mods = path.join(dir, 'node_modules'); let st; try { st = fs.lstatSync(mods); } catch { return; } if (!st.isSymbolicLink()) return;
  const top = fs.realpathSync(dir); let to = null; try { to = fs.realpathSync(mods); } catch { /* it leads nowhere */ }
  if (!to || !to.startsWith(`${top}${path.sep}`)) throw new Error(`node_modules in ${dir} is a link to ${to || 'a folder that isn\'t there'}, outside the app's own folder. The demo doesn't use it: take the link away, and let the demo install the packages of the lockfile.`);
}
// What the lockfile asks for: { file, command, hash }, or null when there is nothing to install. readFile(name) → text.
function needs(readFile) {
  for (const [file, command] of LOCKS) {
    const text = readFile(file); if (text == null) continue;
    const list = file.endsWith('.json') ? packagesOf(text) : null; if (list && !Object.keys(list).some((k) => k)) return null; // no dependencies at all
    return { file, command, hash: hash(text) };
  }
  return null;
}
// S07: what is in node_modules, as a short text that changes when any file in it is changed, added or taken away. It goes by size and
// change time, which a program can't set back. It only reads, and follows no link. The caches of dev servers aren't counted: prepare()
// takes them away before the packages are used again, since they would be run as well.
const CACHES = ['.cache', '.vite', '.vite-temp'];
async function packagesMark(mods) {
  const h = crypto.createHash('sha256'); const rows = []; const fsp = fs.promises;
  const walk = async (dir, rel) => { for (const e of await fsp.readdir(dir, { withFileTypes: true })) { if (!rel && CACHES.includes(e.name)) continue; const p = path.join(dir, e.name); const r = `${rel}/${e.name}`; const st = await fsp.lstat(p); if (st.isDirectory()) { rows.push(`${r}/`); await walk(p, r); } else rows.push(`${r}\0${st.size}\0${st.ctimeMs}\0${st.ino}\0${st.mode}${st.isSymbolicLink() ? `\0${await fsp.readlink(p)}` : ''}`); } };
  try { if (!(await fsp.lstat(mods)).isDirectory()) return null; await walk(mods, ''); } catch { return null; } for (const r of rows.sort()) h.update(`${r}\n`); return h.digest('hex');
}
// The install at the start of a demo command is Keelfleet's to run: "npm ci && npm start" → "npm start".
const withoutInstall = (command) => { const c = String(command).replace(/^\s*(npm (ci|install|i)|pnpm (install|i)|yarn( install)?)(\s+--?[\w-]+(=\S+)?)*\s*&&\s*/, ''); return c.trim() ? c : command; };
// S09: what a command prints, kept masked: a secret is found as it comes, also in pieces, and never cut in two by the limit.
function collect(child) {
  let kept = ''; const add = (t) => { kept = (kept + t).slice(-8000); };
  for (const s of [child.stdout, child.stderr]) { const m = MASK.stream(); let left = true; const end = () => { if (left) { left = false; add(m.end()); } }; s.setEncoding('utf8'); s.on('data', (d) => add(m.push(d))); s.on('end', end); }
  return { text: () => kept, say: (t) => add(MASK.mask(t)), tail: () => kept.trim().split('\n').slice(-12).join('\n') };
}
// A process can be reported as ended before the last of what it printed was read. So: its end, once its output has ended too. What it
// left running may hold that open, so this waits only so long.
const LAST_MS = 2000;
const ended = (child, done) => child.once('exit', (code) => { let over = false; let timer = null; const go = () => { if (over) return; over = true; clearTimeout(timer); done(code); }; timer = setTimeout(go, LAST_MS); child.once('close', go); });
const INSTALL_MS = Number(process.env.KEELFLEET_DEMO_INSTALL_MS || 10 * 60000);
const groups = new Map(); // projectId -> the process groups it started
const grouped = (projectId, pid) => { if (pid) groups.set(projectId, (groups.get(projectId) || new Set()).add(pid)); };
const launches = new Map(); // projectId -> the launch that counts
// run: how to start the command → { file, args, env, box }. It may take a while (a sandbox is tried first), and Stop counts meanwhile.
async function prepared(projectId, run) {
  const launch = {}; launches.set(projectId, launch); let r;
  try { r = await run(); } catch (e) { if (launches.get(projectId) !== launch) return null; launches.delete(projectId); throw e; }
  if (launches.get(projectId) === launch) { launches.delete(projectId); return r; } if (r.box) r.box.close(); return null;
}
async function install(projectId, { run: make, dir, onSpawn = () => {} }) {
  stop(projectId); const run = await prepared(projectId, make); if (!run) return { ok: false, stopped: true, output: '' };
  return new Promise((resolve) => {
    const child = begin(run, dir); const out = collect(child);
    const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* gone */ } }; let stopped = false; const job = { child, stop() { stopped = true; running.get(projectId) === job && running.delete(projectId); kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 3000).unref(); } };
    const timer = setTimeout(() => { out.say(`\nIt took longer than ${Math.round(INSTALL_MS / 60000)} minutes.`); kill('SIGKILL'); }, INSTALL_MS); let over = false;
    const end = (ok) => { if (over) return; over = true; if (run.box) run.box.close(); clearTimeout(timer); if (running.get(projectId) === job) running.delete(projectId); resolve({ ok: ok && !stopped, stopped, output: out.tail() }); };
    child.on('error', (e) => { out.say(e.message); end(false); }); ended(child, (code) => end(code === 0)); running.set(projectId, job); grouped(projectId, child.pid); if (child.pid) onSpawn(child.pid);
  });
}

// A demo can leave anything in its folder, also links, and a program of it may still run. So before Keelfleet looks at or
// deletes something there, the whole folder gets another name, next to it: no sandbox opens that one, so nothing in it changes any more.
const OLD = '.demo-old';
function setAside(projectPath, scratchRoot) {
  const dir = path.join(scratchRoot, '.demo'); const old = path.join(scratchRoot, OLD); const there = (f) => { try { return fs.lstatSync(f); } catch { return null; } };
  if (there(old) && there(dir)) G.dropWorktree(projectPath, old); // from a start that was stopped half-way
  const st = there(dir); if (!st) return old; if (!straight(projectPath, scratchRoot)) throw new Error(`${scratchRoot} is a link, or in a linked folder. Delete the link and try again.`);
  if (st.isDirectory()) fs.renameSync(dir, old); else fs.rmSync(dir, { force: true }); return old;
}
// A clean checkout of the main branch in <scratch>/demo (a repo), or the project's own folder (no repo). Packages an
// earlier demo installed there stay when the lockfile is still the same. untouched: nobody changed them since (packagesMark).
// The folders begin with a dot, as no teammate's scratch folder can.
// Returns { dir, need }: need is what still has to be installed, or null.
function prepare(projectPath, scratchRoot, branch, untouched = false) {
  if (!G.isRepo(projectPath)) { const need = needs((f) => read(path.join(projectPath, f))); return { dir: projectPath, need: need && !fs.existsSync(path.join(projectPath, 'node_modules')) ? need : null }; }
  if (!straight(projectPath, scratchRoot)) throw new Error(`${scratchRoot} is a link, or in a linked folder. Delete the link and try again.`);
  // S07: Node also looks for packages in the folders above. These two are where agents write; the project's own node_modules is yours.
  for (const d of [scratchRoot, path.dirname(scratchRoot)]) { const f = path.join(d, 'node_modules'); if (fs.existsSync(f)) throw new Error(`The demo would load packages from ${f}, where an agent can have put them. Delete that folder and try again.`); }
  const dir = path.join(scratchRoot, '.demo'); const mods = path.join(dir, 'node_modules'); const aside = path.join(scratchRoot, '.demo-modules'); const old = setAside(projectPath, scratchRoot); const was = path.join(old, 'node_modules');
  const real = (f) => { try { return fs.lstatSync(f).isDirectory(); } catch { return false; } };
  const before = needs((f) => read(path.join(old, f))); const keep = untouched && !!before && straight(projectPath, was) && real(was) && read(`${aside}.lock`) === before.hash;
  fs.rmSync(aside, { recursive: true, force: true }); if (keep) { fs.renameSync(was, aside); for (const c of CACHES) fs.rmSync(path.join(aside, c), { recursive: true, force: true }); }
  G.dropWorktree(projectPath, old); G.dropWorktree(projectPath, dir);
  fs.mkdirSync(scratchRoot, { recursive: true });
  const r = G.tryGit(projectPath, ['worktree', 'add', '--detach', '--quiet', dir, G.refOf(branch)]);
  if (!r.ok) throw new Error(`Couldn't check out ${branch} for the demo: ${r.out.slice(0, 300)}`);
  if (!straight(projectPath, dir)) throw new Error(`${dir} was replaced by a link while the demo was prepared, so nothing was started. Delete the link and try again.`);
  noLinkedPackages(dir);
  const need = needs((f) => read(path.join(dir, f))); const now = need && need.hash;
  if (keep && before.hash === now && !fs.existsSync(mods)) fs.renameSync(aside, mods); else { fs.rmSync(aside, { recursive: true, force: true }); fs.rmSync(`${aside}.lock`, { force: true }); }
  return { dir, need: !need || fs.existsSync(mods) ? null : need };
}
const installed = (scratchRoot, need) => write(path.join(scratchRoot, '.demo-modules.lock'), need.hash, scratchRoot); // these packages are whole: the next demo may keep them

// Starts command in dir. onChange({ status, ... }) reports 'running' ({ port }), 'failed' ({ error }) or 'stopped'.
// Returns null when it was stopped (or the project deleted) before its process began.
async function start(projectId, { run: make, dir, onChange, startMs = START_MS, onSpawn = () => {} }) {
  let port; stop(projectId); const run = await prepared(projectId, async () => { port = await freePort(); return make(port); }); if (!run) return null;
  const close = () => { if (run.box) run.box.close(); };
  const child = begin(run, dir); child.on('error', close); child.on('exit', close);
  const out = collect(child); let state = 'starting'; let stopped = false; let gone = false; const startedAt = Date.now();
  const kill = (sig) => { try { process.kill(-child.pid, sig); } catch { /* gone */ } };
  const tail = out.tail;
  const job = { child, port, output: out.text,
    stop() { if (stopped) return; stopped = true; clearInterval(timer); running.get(projectId) === job && running.delete(projectId); kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 3000).unref(); } };
  const fail = (error) => { if (stopped || state === 'failed') return; state = 'failed'; job.stop(); onChange({ status: 'failed', error, output: tail() }); };
  child.on('error', (e) => fail(e.message));
  child.on('exit', () => { gone = true; if (!stopped) kill('SIGTERM'); }); // what it left running
  ended(child, (code) => {
    if (stopped) return;
    if (state === 'running') { job.stop(); onChange({ status: 'stopped', error: `It stopped by itself (code ${code}).`, output: tail() }); } else fail(`It stopped before it answered on its port (code ${code}).`);
  });
  let asking = false;
  const timer = setInterval(async () => {
    if (asking || stopped || gone || state !== 'starting') return; asking = true;
    const up = await answers(port, '127.0.0.1') || await answers(port, '::1'); asking = false;
    if (stopped || gone || state !== 'starting') return;
    if (up) { state = 'running'; clearInterval(timer); onChange({ status: 'running', port, output: tail() }); } else if (Date.now() - startedAt > startMs) fail(`Nothing answered on port ${port} within ${Math.round(startMs / 1000)} seconds. The command must use the PORT variable.`);
  }, 250);
  running.set(projectId, job); grouped(projectId, child.pid); onSpawn(child.pid);
  return port;
}
// Stops it and waits until nothing it started is left: what its folder has doesn't change any more after that.
async function halt(projectId) {
  stop(projectId); const pids = groups.get(projectId) || new Set(); const lives = () => [...pids].filter((pid) => { try { process.kill(-pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } });
  for (const end = Date.now() + 8000; lives().length;) { if (Date.now() > end) throw new Error('The last demo is still running and can\'t be stopped, so no new one was started.'); await new Promise((r) => setTimeout(r, 25)); }
  groups.delete(projectId);
}
function stop(projectId) { launches.delete(projectId); const j = running.get(projectId); if (!j) return false; j.stop(); return true; }
function stopAll() { launches.clear(); for (const j of [...running.values()]) { j.stop(); try { process.kill(-j.child.pid, 'SIGKILL'); } catch { /* gone */ } } }

// A process of the box it runs in: when it can't even begin, the box is closed.
function begin(run, dir) { try { return spawn(run.file, run.args, { cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: run.env }); } catch (e) { if (run.box) run.box.close(); throw e; } }
module.exports = { busy: (projectId) => groups.has(projectId), halt, setAside, noLinkedPackages, needs, packagesMark, withoutInstall, install, installed, prepare, start, stop, stopAll };
