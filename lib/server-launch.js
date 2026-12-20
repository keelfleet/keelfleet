// Starting the programs that run an agent's work: its CLI, and the demos. What they get of your environment (K2), and in
// sandbox mode (S03) what the operating system lets them touch. The one AI program that starts elsewhere is the short question to
// an approver (lib/server-requests.js): it has no tools, and runs outside the sandbox.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { envAllow, agentEnv, envKept, cleanShell, sayEnvKept, sandboxed, sandboxMeans, prepareAgent, prepareDemo, launch, closeBoxes, dropOldBoxes };
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const AGENTENV = require('./agentenv');
const DEMO = require('./demo');
const DENY = require('./denylist');
const ENGINESLIB = require('./engines');
const G = require('./git');
const PLAIN = require('./plainfile');
const RTK = require('./rtk');
const SB = require('./sandbox');
const { openProxy, openBridge } = require('./sandboxproxy');
const { BIN_DIR, DATA_DIR, ENGINES, PORT, ROOT } = require('./server-state');
const { logEvent } = require('./server-push');
const { branchOf, keelfleetDir, scratchDir } = require('./server-files');
const { guardFile } = require('./server-skills');

// ---------- the environment ----------
function envAllow(p) { return (p && p.policy && p.policy.envAllow) || []; }
// S03: names every project's agents get, next to Keelfleet's own list.
const PASSED = (() => { const r = AGENTENV.parseAllow(process.env.KEELFLEET_AGENT_ENV || ''); if (r.error) console.error(`KEELFLEET_AGENT_ENV is ignored: ${r.error}`); return r.names || []; })();
const passed = (p) => [...PASSED, ...envAllow(p)];
function agentEnv(p) { return AGENTENV.forAgent(process.env, passed(p)).env; }
function envKept(p) { return AGENTENV.forAgent(process.env, passed(p)).removed.filter((n) => n !== 'KEELFLEET_TOKEN'); }
// The command line for your login shell, which may set those variables again before the agent's CLI starts.
// keep: names that were set for this start, and aren't on the list of every agent.
function cleanShell(cmd, p, keep = []) { return AGENTENV.wrap(cmd, { node: process.execPath, script: path.join(BIN_DIR, 'clean-env'), allow: [...passed(p), ...keep], shell: process.env.SHELL || 'bash' }); }
function sayEnvKept(p) { // once for each set of names
  const l = envKept(p); const sig = l.join(); if (!l.length || p.envTold === sig) return; p.envTold = sig;
  logEvent('project', `Kept out of the agents' environment, because they look like secrets: ${l.slice(0, 12).join(', ')}${l.length > 12 ? ` and ${l.length - 12} more` : ''}. Does the team, or the AI tool it signs in with, need one? Add its name in Team settings.`, { projectId: p.id });
}

// ---------- sandbox mode ----------
function sandboxed(p) { return !!(p && p.policy && p.policy.sandbox); }
const onPath = (bin, dirs) => dirs.map((d) => path.join(d, bin)).find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } });
const IMAGE = process.env.KEELFLEET_SANDBOX_IMAGE || '';
// What this computer has for it: { kind, tool } or { why }. Asked with every state push, so it is remembered for a while.
let means = null;
function sandboxMeans() { if (!means || Date.now() - means.at > 30000) means = { at: Date.now(), ...findMeans() }; return means; }
function findMeans() {
  const dirs = [...String(process.env.PATH || '').split(path.delimiter), '/usr/bin', '/usr/local/bin'].filter(path.isAbsolute);
  if (process.platform === 'darwin') return fs.existsSync('/usr/bin/sandbox-exec') ? { kind: 'mac', tool: '/usr/bin/sandbox-exec' } : { why: 'this version of macOS has no sandbox-exec' };
  if (process.platform !== 'linux') return { why: `Keelfleet has no sandbox for ${process.platform}` };
  const bwrap = onPath('bwrap', dirs); if (bwrap) return { kind: 'bwrap', tool: bwrap };
  const tool = onPath('podman', dirs) || onPath('docker', dirs); if (!tool) return { why: 'Bubblewrap isn\'t installed. Install the package bubblewrap' };
  return IMAGE ? { kind: 'container', tool } : { why: 'Bubblewrap isn\'t installed. Install the package bubblewrap, or set KEELFLEET_SANDBOX_IMAGE to a container image that holds your AI CLI and Node' };
}
// What each CLI needs: hosts, and where its sign-in is (in your home, or in a variable you let through).
const NEEDS = {
  claude: { hosts: ['api.anthropic.com'], vars: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'], files: { '.claude/.credentials.json': 'read' },
    how: 'Claude Code\'s sign-in is in the macOS Keychain, which the sandbox keeps closed. Run "claude setup-token", start Keelfleet with the result in CLAUDE_CODE_OAUTH_TOKEN, and add that name to the variables agents may see' },
  codex: { hosts: ['api.openai.com', 'chatgpt.com', 'auth.openai.com'], vars: ['OPENAI_API_KEY', 'CODEX_API_KEY'], files: { '.codex/auth.json': 'write' }, how: 'Codex isn\'t signed in with a file (~/.codex/auth.json). Run "codex login"' }, // write: it renews its sign-in there
  gemini: { hosts: ['generativelanguage.googleapis.com', 'cloudcode-pa.googleapis.com', 'oauth2.googleapis.com'], vars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], files: { '.gemini/oauth_creds.json': 'write', '.gemini/google_accounts.json': 'read' }, how: 'Gemini CLI isn\'t signed in with a file (~/.gemini/oauth_creds.json). Run "gemini" once' },
  opencode: { hosts: ['models.dev'], vars: [], files: { '.local/share/opencode/auth.json': 'read' }, how: 'OpenCode has no sign-in file (~/.local/share/opencode/auth.json). Run "opencode auth login"' },
};
const OWN = { // file -> text, or null for an empty folder
  claude: { '.claude/settings.json': () => '{}\n' }, codex: { '.codex/config.toml': () => '', '.codex/rules': null },
  gemini: { '.gemini/settings.json': (env) => JSON.stringify({ security: { auth: { selectedType: env.GEMINI_API_KEY ? 'gemini-api-key' : 'oauth-personal' } } }), '.gemini/policies': null }, opencode: { '.config/opencode': null },
};
const REGISTRIES = ['registry.npmjs.org', 'registry.yarnpkg.com'];
const kindOf = (a) => { const e = ENGINES[a.engine]; return ENGINESLIB.isClaude(e) ? 'claude' : e && NEEDS[e.bin] ? e.bin : null; };
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const within = (dir, p) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
const run = (file, args, opts = {}) => new Promise((resolve) => execFile(file, args, { encoding: 'utf8', timeout: 20000, ...opts }, (err, out, text) => resolve({ ok: !err, out: String(out || ''), err: String(text || '').trim() || (err ? err.message : '') })));
// Your PATH, as your login shell sets it. Inside the sandbox no login shell runs: it would read your startup files.
let shellPath = null;
async function pathOf() {
  if (shellPath && Date.now() - shellPath.at < 60000) return shellPath.dirs; const mark = 'KF_PATH=';
  const r = await run(process.env.SHELL || 'bash', ['-lc', `printf '\\n${mark}%s\\n' "$PATH"`], { env: AGENTENV.forAgent(process.env).env }); const line = r.out.split('\n').filter((l) => l.startsWith(mark)).at(-1);
  const dirs = (line ? line.slice(mark.length) : String(process.env.PATH || '')).split(/[: ]/).filter(path.isAbsolute); shellPath = { at: Date.now(), dirs }; return dirs;
}
// Folders of tools that live in your home. Only these, and only to read: version managers, which hold programs and nothing of yours.
const MANAGERS = ['.nvm', '.volta', '.pyenv', '.rbenv', '.asdf', '.rustup', '.bun', '.deno', '.sdkman', '.local/share/mise', '.local/share/fnm', '.local/share/pnpm', 'Library/pnpm'];
function toolPlaces(dirs, bins, home) {
  const out = new Set();
  for (const d of dirs.map(real).filter((d) => d && within(home, d))) { const m = MANAGERS.find((x) => within(path.join(home, x), d)); if (m) out.add(path.join(home, m)); else if (path.basename(d) === 'bin' && path.dirname(d) !== home) out.add(d); }
  for (const b of bins) { // the CLI itself, where its link leads
    const at = b && real(b); if (!at) continue; const i = at.lastIndexOf('/node_modules/');
    out.add(i < 0 ? at : at.slice(0, i + 14) + at.slice(i + 14).split('/').slice(0, at[i + 14] === '@' ? 2 : 1).join('/'));
  }
  return [...out].map((p) => ({ path: p, may: 'read' }));
}
const EXTRA = String(process.env.KEELFLEET_SANDBOX_READ || '').split(path.delimiter).filter(Boolean);
function commonPlaces(dirs, bins) {
  const home = real(os.homedir()); const data = real(DATA_DIR); const l = toolPlaces(dirs, [process.execPath, ...bins], home);
  for (const d of ['bin', 'lib', 'node_modules', 'package.json']) { const at = real(path.join(ROOT, d)); if (at) l.push({ path: at, may: 'read' }); }
  for (const d of EXTRA) { // your own choice, but never a place that holds sign-ins (KF-F02)
    const at = real(d); if (!at) continue; const off = within(at, real(home)) ? null : DENY.HOME_PLACES.map(([f]) => real(path.resolve(home, f))).find((f) => f && (within(f, at) || within(at, f)));
    if (off) throw new Error(`KEELFLEET_SANDBOX_READ names ${d}, and ${off} is ${off === at ? 'that' : 'there'}. No agent may read it, so nothing was started. Take it off that list.`); l.push({ path: at, may: 'read' });
  }
  return [...l, { path: data, may: 'none' }];
}
// The repository's git folder: to read, and to write only what a commit on the agent's own branch needs.
function gitPlaces(p, a, cwd, kind) {
  const r = G.tryGit(p.path, ['rev-parse', '--git-common-dir']); const git = r.ok && real(path.resolve(p.path, r.out.trim())); if (!git) return { places: [], files: [] };
  const l = [{ path: git, may: 'read' }]; if (!a || !a.isolate || cwd === real(p.path)) return { places: l, files: [] };
  const own = real((/^gitdir: (.+)$/m.exec(PLAIN.read(path.join(cwd, '.git'), cwd)) || [])[1] || '');
  if (!own || path.dirname(own) !== path.join(git, 'worktrees')) throw new Error(`${cwd}/.git doesn't point to this project's git folder.`);
  l.push({ path: path.join(git, 'objects'), may: kind === 'mac' ? 'add' : 'write' }, ...['info', 'pack'].map((f) => ({ path: path.join(git, 'objects', f), may: 'read' })), { path: own, may: 'write' }, ...['commondir', 'gitdir', 'config.worktree'].map((f) => ({ path: path.join(own, f), may: 'read' })), { path: path.join(cwd, '.git'), may: 'read' });
  const branch = `refs/heads/${branchOf(a)}`; const files = [path.join(git, branch), path.join(git, `${branch}.lock`), path.join(git, 'logs', branch)]; if (kind === 'mac') return { places: l, files };
  // Linux: git replaces the file, which needs the folder. The teammates' branches in it stay as they are.
  for (const f of [files[0], files[2]]) { const dir = path.dirname(f); fs.mkdirSync(dir, { recursive: true }); l.push({ path: dir, may: 'write' }, ...fs.readdirSync(dir).map((n) => path.join(dir, n)).filter((x) => x !== f).map((x) => ({ path: x, may: 'read' }))); }
  return { places: l, files: [] };
}
const told = new Set();

// ---------- a box ----------
// One sandbox for one start: { run(argv), close() }. Whoever asked for it owns it, and closes it unless a session took it over.
// What is still open when Keelfleet ends is closed then; what a crash left in /tmp goes at the next start.
const open = new Set();
function closeBoxes() { for (const b of [...open]) b.close(); }
const TMP = '/tmp'; // short: a socket's path must stay under about 100 characters
function dropOldBoxes() {
  let l = []; try { l = fs.readdirSync(TMP); } catch { return; }
  for (const n of l) {
    const pid = Number((/^kf-(\d+)-\w{6}$/.exec(n) || [])[1]); if (!pid || pid === process.pid) continue; const at = path.join(TMP, n);
    try { const st = fs.lstatSync(at); if (!st.isDirectory() || st.uid !== process.getuid()) continue; } catch { continue; }
    try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') fs.rmSync(at, { recursive: true, force: true }); }
  }
}
// Names that would send a CLI to your own settings, or around the proxy: an agent in a box doesn't get them.
const ELSEWHERE = ['ZDOTDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'GEMINI_CLI_SYSTEM_DEFAULTS_PATH', 'ALL_PROXY', 'all_proxy'];
// Opens the ways out, prepares the private home, and tries the walls. Throws when it isn't safe; then nothing stays open.
async function build(p, { name, cwd, places, files = [], hosts, env, home, port, keelfleet = false, agentId }) {
  const means = sandboxMeans(); if (!means.kind) throw new Error(`Sandbox mode is on for this project, but ${means.why}. ${name} doesn't start without it.`);
  const extra = SB.parseHosts((p.policy && p.policy.sandboxHosts) || []); const list = [...new Set([...hosts, ...(extra.hosts || [])])];
  const closers = []; const box = { close() { open.delete(box); for (const f of closers.splice(0).reverse()) try { f(); } catch { /* closed */ } } }; open.add(box);
  try {
    const tmp = real(fs.mkdtempSync(path.join(TMP, `kf-${process.pid}-`))); closers.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const refused = (h) => { const id = `${p.id} ${name} ${h}`; if (told.has(id)) return; told.add(id); logEvent('flag', `The sandbox kept ${name} from ${h}. Does it need it? Add it to the sandbox's hosts in Team settings.`, { projectId: p.id, agentId }); };
    const own = means.kind !== 'mac'; // a network of its own: sockets in its temporary folder lead out
    const ways = []; const sock = (n) => path.join(tmp, 'net', n); let proxyPort;
    if (own) {
      fs.mkdirSync(path.join(tmp, 'net')); proxyPort = PORT === 3128 ? 3129 : 3128;
      const x = await openProxy({ hosts: list, refused, at: sock('out') }); closers.push(x.close); ways.push([proxyPort, sock('out')]);
      if (keelfleet) { const b = await openBridge(sock('keelfleet'), PORT); closers.push(b.close); ways.push([PORT, sock('keelfleet')]); }
    } else { const x = await openProxy({ hosts: list, refused }); closers.push(x.close); proxyPort = x.port; }
    const ports = [...(keelfleet ? [PORT] : []), proxyPort, ...(extra.ports || [])];
    const noHome = places.find((x) => x.may !== 'none' && within(x.path, real(os.homedir()))); if (noHome) throw new Error(`The sandbox can't open ${noHome.path}: your home folder is in it.`);
    const plan = (more) => SB.check({ places: SB.settle([...places, ...more, { path: tmp, may: 'write' }]), files, ports: ports.includes('*') ? ['*'] : [...new Set(ports)], tmp, cwd });
    const proxy = `http://127.0.0.1:${proxyPort}`; const here = '127.0.0.1,localhost';
    const vars = { ...env, SHELL: '/bin/bash', HOME: home.at, TMPDIR: tmp, TMP: tmp, TEMP: tmp, CLAUDE_CODE_TMPDIR: tmp, KEELFLEET_SANDBOX: means.kind,
      HTTPS_PROXY: proxy, https_proxy: proxy, HTTP_PROXY: proxy, http_proxy: proxy, NO_PROXY: here, no_proxy: here, NODE_USE_ENV_PROXY: '1' };
    const wrap = wrapper({ means, vars, ways, closers });
    const inside = (walls, what, json) => { const w = wrap(walls, [process.execPath, INSIDE, what, JSON.stringify({ ways, ...json })]); return run(w.file, w.args, { env: w.env, cwd }); };
    // The server has more rights than the agent, so it never writes into the agent's own home: a link left there would lead it
    // to a file of yours. That happens inside the walls, where a link leads nowhere the agent couldn't go anyway.
    const made = await inside(plan([]), 'home', { home: home.at, files: home.files });
    if (!made.ok) throw new Error(`${name}'s private home couldn't be prepared: ${(made.err || made.out).split('\n').at(-1).slice(0, 300)}`);
    const locked = home.files.filter((x) => x.locked).map((x) => path.join(home.at, x.file)); const odd = locked.find((f) => real(f) !== f); if (odd) throw new Error(`${odd} was replaced while ${name} started. Press Start again.`);
    const walls = plan(locked.map((f) => ({ path: f, may: 'read' })));
    await tryWalls({ p, plan: walls, inside, cwd, tmp, home: home.at, locked, open: [...(keelfleet ? [PORT] : []), proxyPort] });
    if (port && own) { const b = await openBridge(port, sock('in')); closers.push(b.close); ways.push([sock('in'), port]); } // a demo's port, seen from outside
    box.run = (argv, opts) => wrap(walls, argv, opts); return box;
  } catch (e) { box.close(); throw e; }
}
const INSIDE = path.join(real(BIN_DIR), 'sandbox-run');
// wrap(walls, argv, { tty, env }): how to start argv behind these walls → { file, args, env }
function wrapper({ means, vars, ways, closers }) {
  const look = { exists: fs.existsSync, isDir: (f) => { try { return fs.statSync(f).isDirectory(); } catch { return false; } } };
  return (walls, argv, { tty = false, env = {} } = {}) => {
    const all = { ...env }; for (const n of ELSEWHERE) delete all[n]; Object.assign(all, vars);
    if (means.kind === 'mac') return { file: means.tool, args: ['-p', SB.macProfile(walls), ...argv], env: all };
    const first = argv[1] === INSIDE ? argv : [process.execPath, INSIDE, 'run', JSON.stringify({ ways }), ...argv];
    if (means.kind === 'bwrap') return { file: means.tool, args: [...SB.bwrapArgs(walls, look), '--', ...first], env: all };
    // Killing the docker command doesn't end the container, so that is done by name. The image has a PATH of its own.
    const tag = `keelfleet-${process.pid}-${Math.random().toString(36).slice(2, 10)}`; closers.push(() => spawn(means.tool, ['rm', '-f', tag], { stdio: 'ignore', detached: true }).on('error', () => {}).unref());
    const args = SB.containerArgs(walls, { ...look, tool: path.basename(means.tool), image: IMAGE, uid: process.getuid(), gid: process.getgid(), tty, tag, names: Object.keys(all).filter((n) => n !== 'PATH') });
    const json = JSON.stringify({ ...JSON.parse(first[3]), bin: real(BIN_DIR) }); return { file: means.tool, args: [...args, 'node', first[1], first[2], json, ...first.slice(4)], env: all };
  };
}
// The self-test, behind the very same walls: each one is tried with marker files of Keelfleet's own.
async function tryWalls({ p, plan, inside, cwd, tmp, home, locked, open: mustReach }) {
  const marks = [];
  const mark = (root, dir) => {
    if (!PLAIN.straight(root, dir)) throw new Error(`${dir} is a link, or in a linked folder. Delete the link, then press Start again.`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const f = path.join(dir, `check-${process.pid}-${Math.random().toString(36).slice(2, 10)}`); fs.writeFileSync(f, 'marker', { mode: 0o600, flag: 'wx' }); marks.push(f); return real(f);
  };
  const srv = net.createServer((s) => s.destroy()); await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
  try {
    const data = real(DATA_DIR); const mine = real(os.homedir()); const kf = real(keelfleetDir(p)); const trees = path.join(kf, 'worktrees');
    const opened = plan.places.filter((x) => x.may !== 'none').map((x) => x.path);
    const unread = [mark(data, path.join(data, 'sandbox-check')), mark(p.path, path.join(kf, 'tmp', '.sandbox-check'))];
    const unwritten = [path.join(data, 'sandbox-check', `w-${process.pid}`), path.join(real(p.path), `.keelfleet-check-${process.pid}`), path.join(mine, `.keelfleet-check-${process.pid}`)].filter((f) => !plan.places.some((x) => x.may === 'write' && within(x.path, f)));
    const r = await inside(plan, 'check', {
      unread, unwritten, locked, unlisted: [mine, data, ...(fs.existsSync(trees) ? [trees] : [])], known: [...opened, ...SB.parents([home, ...opened])], // a mount shows the folders above it
      pid: process.pid, ownPids: process.platform === 'linux', closed: plan.ports.includes('*') ? [] : [srv.address().port], open: mustReach, tmp, cwd });
    let said = null; try { said = JSON.parse(r.out.trim().split('\n').at(-1)); } catch { /* it didn't run */ }
    const bad = said && said.checked ? [...said.bad] : [`it didn't start (${(r.err || r.out).split('\n').slice(-2).join(' ').slice(0, 300)})`];
    for (const f of unwritten) if (fs.existsSync(f)) { bad.push(`it can write to ${path.dirname(f)}`); fs.rmSync(f, { force: true }); }
    if (bad.length) throw new Error(`The sandbox didn't pass its test: ${bad.join('; ')}. Nothing was started. Sandbox mode stays on for this project.`);
  } finally { for (const f of marks) fs.rmSync(f, { force: true }); srv.close(); }
}
// The plan for a home of its own, in its scratch folder, with your sign-in for this one CLI and nothing else of yours:
// { at, files, places }. files: what bin/sandbox-run puts there. locked: the agent can't change it.
function homeFor(scratch, kind, env) {
  const home = { at: path.join(scratch, 'home'), files: [], places: [] }; const need = NEEDS[kind]; if (!need) return home;
  let found = need.vars.some((n) => env[n]);
  for (const [file, may] of Object.entries(need.files)) {
    const from = real(path.join(os.homedir(), file)); home.files.push({ file, link: from }); // null: an old one goes
    if (from) { home.places.push({ path: from, may }); if (!file.endsWith('accounts.json')) found = true; }
  }
  if (!found) throw new Error(`The agent can't sign in inside the sandbox. ${need.how}.`);
  // The CLI's own settings could allow commands by themselves, so each start has Keelfleet's, and the agent can't change them.
  for (const [file, text] of Object.entries(OWN[kind] || {})) home.files.push({ file, text: text === null ? null : text(env), locked: true });
  if (kind === 'claude') home.files.push({ file: '.claude.json', text: '{"hasCompletedOnboarding":true}' }); // it writes here itself
  return home;
}
async function gitEnv(p, dirs) { // who commits, and nothing that rewrites the whole repository
  const who = (k) => { const r = p.git ? G.tryGit(p.path, ['config', k]) : { ok: false }; return r.ok ? r.out.trim() : ''; }; const set = [['gc.auto', '0'], ['maintenance.auto', 'false'], ...['user.name', 'user.email'].map((k) => [k, who(k)]).filter(([, v]) => v)];
  const out = { GIT_CONFIG_COUNT: String(set.length) }; set.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  let tools = null; if (process.platform === 'darwin' && onPath('git', dirs) === '/usr/bin/git') { const r = await run('/usr/bin/xcode-select', ['-p']); tools = r.ok && real(path.join(r.out.trim(), 'usr', 'bin')); } // the real git: the one in /usr/bin looks it up each time, in places that are closed
  return { vars: out, tools };
}
// A folder of the project's that is opened for writing: the folder itself, never what a link there leads to.
function ownFolder(p, dir) { if (!PLAIN.straight(p.path, dir)) throw new Error(`${dir} is a link, or in a linked folder. Delete the link, then press Start again.`); fs.mkdirSync(dir, { recursive: true }); return real(dir); }
// Both give the box, or null when the project has no sandbox.
async function prepareAgent(a, p, cwd) {
  if (!sandboxed(p)) return null; const kind = kindOf(a); const dirs = await pathOf(); const scratch = ownFolder(p, scratchDir(p, a)); const at = real(cwd); const top = real(p.path); const kf = real(keelfleetDir(p));
  const git = p.git ? gitPlaces(p, a, at, sandboxMeans().kind) : { places: [], files: [] }; const home = homeFor(scratch, kind, agentEnv(p)); const g = await gitEnv(p, dirs);
  const places = [
    ...commonPlaces(dirs, [onPath((ENGINES[a.engine] || {}).bin || '', dirs)]), ...git.places, ...home.places,
    { path: kf, may: 'read' }, { path: path.join(kf, 'worktrees'), may: 'none' }, { path: path.join(kf, 'tmp'), may: 'none' }, // the team's notes, not its work
    { path: scratch, may: 'write' }, { path: at, may: at !== top || !p.git ? 'write' : 'read' },
    ...[guardFile(a), RTK.fileOf(DATA_DIR, a.engine)].filter((f) => f && fs.existsSync(f)).map((f) => ({ path: real(f), may: 'read' })),
  ];
  return build(p, { name: a.name, cwd: at, places, files: git.files, hosts: kind ? NEEDS[kind].hosts : [], home, keelfleet: true, agentId: a.id, env: { ...g.vars, PATH: [BIN_DIR, g.tools, ...dirs].filter(Boolean).join(path.delimiter) } });
}
async function prepareDemo(p, dir, { install = false, port } = {}) {
  if (!sandboxed(p)) return null; const dirs = await pathOf(); const at = p.git ? ownFolder(p, dir) : real(dir); const kf = real(keelfleetDir(p)); const scratch = ownFolder(p, path.join(keelfleetDir(p), 'tmp', '.demo-run')); DEMO.noLinkedPackages(at); const g = await gitEnv({ git: false }, dirs);
  const places = [...commonPlaces(dirs, []), { path: kf, may: 'none' }, { path: at, may: 'write' }, { path: scratch, may: 'write' }];
  return build(p, { name: 'the demo', cwd: at, places, hosts: install ? REGISTRIES : [], home: homeFor(scratch, null, {}), port, env: { PATH: [g.tools, ...dirs].filter(Boolean).join(path.delimiter) } });
}
// How to start cmd: { file, args, env, box }. box: from prepareAgent or prepareDemo. In sandbox mode there is no start without one.
function launch(box, p, cmd, env, { tty = false, demo = false } = {}) {
  const own = { ...env }; if (box && demo) for (const n of Object.values(NEEDS).flatMap((x) => x.vars)) delete own[n]; // a demo in a sandbox needs no AI tool's sign-in
  if (box) return { ...box.run(['/bin/sh', '-c', cmd], { tty, env: own }), box };
  if (sandboxed(p)) throw new Error('Sandbox mode is on, but the sandbox isn\'t ready. Press Start again.');
  return { file: process.env.SHELL || 'bash', args: ['-lc', cleanShell(cmd, p, [...(demo ? ['PORT', 'HOST', 'BROWSER'] : []), ...Object.keys(env).filter((n) => AGENTENV.OURS.has(n))])], env: own, box: null };
}
