// The programs agents leave running: servers, watchers and the like (F8). Keelfleet lists the processes on this computer
// and follows the ones an agent's shell commands started, also after the shell that started them is gone. It only ever
// stops a process it saw an agent start, and only while its start time is still the same (a number can be used again).
// Rules are plain functions over `ps` text; the tracker at the end runs ps, lsof and kill.
const { execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { parse } = require('./shellparse');

// "  123  1  123 Fri Dec 18 02:00:10 2026  node src/server.js"
function parsePs(text) {
  const out = [];
  for (const l of String(text || '').split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(l);
    if (m) out.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), start: m[4].replace(/\s+/g, ' '), command: m[5].trim() });
  }
  return out;
}
const base = (c) => path.basename(String(c).split(/\s+/)[0]).replace(/^-/, '');
const isShell = (c) => /^(sh|bash|zsh|dash|ksh|fish|sandbox-exec)$/.test(base(c));
// Short-lived helpers and Keelfleet's own commands: never reported, never stopped.
const isHelper = (c) => /^(caffeinate|ps|lsof|sleep|crew|git)$/.test(base(c)) || /\/bin\/(crew|trim-output)(\s|$)/.test(c);
// Everything an agent's shell commands started. root: its CLI's process. The CLI's own helpers (its tool servers) are
// its direct children and not under a shell, so they are left out.
function startedBy(list, root) {
  const kids = new Map(); for (const p of list) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
  const out = []; const walk = (pid, inShell, depth) => { if (depth > 40) return; for (const p of kids.get(pid) || []) { const sh = inShell || isShell(p.command); if (sh && !isHelper(p.command)) out.push(p); walk(p.pid, sh, depth + 1); } };
  walk(root, false, 0); return out;
}
const same = (a, b) => a.pid === b.pid && a.start === b.start;
// What to show of a set of processes: not the shells and npm wrappers around the program itself.
function shown(list) {
  const real = list.filter((p) => !isShell(p.command)); const ids = new Set(real.map((p) => p.ppid));
  return real.filter((p) => !(ids.has(p.pid) && /\b(npm|npx|pnpm|yarn|nodemon)\b/.test(p.command)) || p.port);
}

// Does this command start a program that keeps running? Returns the part that does, or null.
const RUNS_ON = /^(start|dev|serve|server|watch|preview|start:\w+|dev:\w+)$/;
const SERVERS = new Set(['vite', 'nodemon', 'http-server', 'serve', 'live-server', 'uvicorn', 'gunicorn', 'flask', 'webpack-dev-server', 'json-server', 'caddy', 'nginx']);
function startsServer(command) {
  const r = parse(command); if (!r.ok) return null;
  for (const c of r.commands) {
    const w = c.words.map((x) => x.text); while (w.length && /^(env|exec|nohup|time|command|npx|setsid)$/.test(w[0]) || /^[A-Za-z_]\w*=/.test(w[0] || '')) w.shift();
    const name = path.basename(w[0] || ''); const a = w.slice(1); const plain = a.filter((x, i) => !x.startsWith('-') && !/^--?(prefix|C|cwd|dir)$/.test(a[i - 1] || '')); const text = c.words.map((x) => x.text).join(' ').slice(0, 120);
    if (/^(npm|pnpm|yarn|bun)$/.test(name) && (RUNS_ON.test(plain[0] || '') || (/^run(-script)?$/.test(plain[0] || '') && RUNS_ON.test(plain[1] || '')))) return text;
    if (/^(node|bun|deno|tsx|ts-node)$/.test(name) && !a.includes('--test') && (a.some((x) => /^--watch/.test(x)) || /(^|\/)(server|serve|dev-server)\.(m|c)?[jt]s$/.test(plain[0] || ''))) return text;
    if (/^python[\d.]*$/.test(name) && /^(http\.server|uvicorn|flask)$/.test(a[a.indexOf('-m') + 1] || '') && a.includes('-m')) return text;
    if (SERVERS.has(name) || (/^(next|astro|nuxt|remix|rails)$/.test(name) && /^(dev|start|server|s)$/.test(plain[0] || ''))) return text;
  }
  return null;
}

// H11: a program that is meant to keep running: one of the servers and watchers above, whatever else answers on a port,
// or what such a command started.
// Anything else (a test runner, a script) is short-lived: never listed as running, and stopped when the agent's turn
// ends if it outlived its command.
const TEST_RUN = /(^|\s)--test(-[\w-]+)?(\s|=|$)|\.(test|spec)\.[cm]?[jt]sx?(\s|$)|(^|[\s/])(jest|vitest|mocha|ava|tap|pytest|playwright|cypress)(\s|$)|\b(npm|pnpm|yarn|bun)( run)? t(est)?(:\S+)?(\s|$)|\b(go|cargo) test\b/;
// Was it started by a test run? Written down when it is first seen: later the test run may be gone and it is not.
function inTest(list, p, root) { const by = new Map(list.map((x) => [x.pid, x])); for (let x = p, i = 0; x && x.pid !== root && i < 40; x = by.get(x.ppid), i++) if (TEST_RUN.test(x.command)) return true; return false; }
function servers(list) {
  const by = new Map(list.map((p) => [p.pid, p])); const own = (p) => !!p.port || !!startsServer(isShell(p.command) ? p.command.replace(/^\S+\s+(-\w+\s+)*/, '') : p.command);
  const test = (p) => { for (let x = p, i = 0; x && i < 40; x = by.get(x.ppid), i++) if (x.test || TEST_RUN.test(x.command)) return true; return false; };
  const keep = new Set(list.filter((p) => own(p) && !test(p)).map((p) => p.pid));
  for (const p of list) for (let x = by.get(p.ppid), i = 0; x && i < 40; x = by.get(x.ppid), i++) if (keep.has(x.pid)) { if (!test(p)) keep.add(p.pid); break; } // what a server started
  for (const p of list) if (keep.has(p.pid)) for (let x = by.get(p.ppid), i = 0; x && i < 40; x = by.get(x.ppid), i++) keep.add(x.pid); // and the shells around it
  return list.filter((p) => keep.has(p.pid));
}

const PS = ['-axo', 'pid=,ppid=,pgid=,lstart=,command='];
const ENV = { ...process.env, LC_ALL: 'C' };
const run = (bin, args) => new Promise((resolve) => execFile(bin, args, { encoding: 'utf8', env: ENV, maxBuffer: 32e6, timeout: 8000 }, (_, out) => resolve(String(out || ''))));
// roots(): [{ id, pid, mark }] the agents running now; mark: the KEELFLEET_RUN value in their environment.
// file: where what is running is written down, so a Keelfleet that was killed can clean up at its next start.
function makeTracker({ file, prefix, onChange = () => {} }) {
  const known = new Map(); // `${pid}|${start}` -> { pid, start, command, agentId, at, port }
  const strangers = new Set(); // processes without a parent that turned out not to be an agent's
  let busy = null; let first = true;
  const key = (p) => `${p.pid}|${p.start}`;
  const write = () => { try { fs.writeFileSync(file, JSON.stringify([...known.values()].map(({ pid, start, agentId, command }) => ({ pid, start, agentId, command: command.slice(0, 200) }))), { mode: 0o600 }); } catch { /* next time */ } };
  // A process whose shell is gone belongs to the agent named in its environment.
  async function owner(p) { const m = new RegExp(`(?:^|\\s)KEELFLEET_RUN=${prefix}:(\\w+)(?=\\s|$)`).exec(await run('ps', ['eww', '-o', 'command=', '-p', String(p.pid)])); return m ? m[1] : null; }
  async function scanNow(roots) {
    const list = parsePs(await run('ps', PS)); if (!list.length) return; // no ps here (Windows): nothing is tracked
    const live = new Map(list.map((p) => [key(p), p])); const before = [...known.keys()].join();
    for (const k of known.keys()) if (!live.has(k)) known.delete(k);
    for (const r of roots) for (const p of startedBy(list, r.pid)) if (!known.has(key(p))) known.set(key(p), { ...p, agentId: r.id, at: Date.now(), test: inTest(list, p, r.pid) });
    for (const p of list) if (p.ppid === 1 && !known.has(key(p)) && !strangers.has(key(p)) && !isHelper(p.command)) {
      if (first) { strangers.add(key(p)); continue; } // there before Keelfleet looked
      const id = await owner(p); if (id && !roots.some((r) => r.pid === p.pid)) known.set(key(p), { ...p, agentId: id, at: Date.now() }); else strangers.add(key(p));
    }
    first = false; for (const k of strangers) if (!live.has(k)) strangers.delete(k);
    if (known.size) {
      const ports = new Map(); let pid = 0;
      for (const l of (await run('lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-p', [...known.values()].map((p) => p.pid).join(','), '-Fpn'])).split('\n')) { if (l[0] === 'p') pid = Number(l.slice(1)); const m = /^n.*:(\d+)$/.exec(l); if (m && !ports.has(pid)) ports.set(pid, Number(m[1])); }
      for (const p of known.values()) p.port = ports.get(p.pid) || p.port;
    }
    if ([...known.keys()].join() !== before) { write(); onChange(); }
  }
  const scan = (roots) => { if (!busy) busy = scanNow(roots()).catch(() => {}).finally(() => { busy = null; }); return busy; };
  const alive = (p) => { try { process.kill(p.pid, 0); return true; } catch { return false; } };
  async function stop(list) {
    const now = new Map(parsePs(await run('ps', PS)).map((p) => [key(p), p])); const mine = list.filter((p) => now.has(key(p))); // still the same process
    const sig = (s) => { for (const p of mine) { try { process.kill(p.pid, s); } catch { /* gone */ } } };
    sig('SIGTERM'); for (let i = 0; i < 20 && mine.some(alive); i++) await new Promise((r) => setTimeout(r, 100));
    if (mine.some(alive)) { const then = new Map(parsePs(await run('ps', PS)).map((p) => [key(p), p])); for (const p of mine) if (then.has(key(p))) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } } await new Promise((r) => setTimeout(r, 150)); }
    for (const p of list) if (!alive(p)) known.delete(key(p));
    write(); onChange(); return mine.filter((p) => !alive(p));
  }
  return {
    scan, stop,
    of: (agentId) => [...known.values()].filter((p) => p.agentId === agentId),
    find: (pid) => [...known.values()].find((p) => p.pid === pid) || null,
    // Keelfleet is closing: no time to wait.
    stopAllNow() { if (known.size) { const now = new Set(parsePs((() => { try { return execFileSync('ps', PS, { encoding: 'utf8', env: ENV, maxBuffer: 32e6 }); } catch { return ''; } })()).map(key)); for (const p of known.values()) if (now.has(key(p))) { try { process.kill(p.pid, 'SIGTERM'); } catch { /* gone */ } } } known.clear(); write(); },
    add(agentId, p) { known.set(key(p), { ...p, agentId, at: Date.now() }); write(); },
    // What the last Keelfleet left behind because it was killed: stopped now.
    async cleanUp() { let old = []; try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } return Array.isArray(old) && old.length ? stop(old) : []; },
  };
}
module.exports = { servers, parsePs, startedBy, shown, startsServer, isHelper, same, makeTracker };
