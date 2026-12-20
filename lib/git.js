// Thin git helpers. Every call is scoped to an explicit directory. Most work is written once, as a generator that yields the
// commands it needs: now(work) runs it at once, later(work) without blocking the server (P8). Never call one bare: it does
// nothing, and what it gives is always true.
const { execFile, spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { scrub } = require('./agentenv');
const PLAIN = require('./plainfile');

// Work with git is written once, as a generator: it yields each program to run, [file, args, options], and gets
// { ok, out, err, status, error } back. now() runs it at once, for small things. later() doesn't block the server (P8).
const LIMITS = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
function now(work) {
  let r = work.next(); while (!r.done) { const [file, args, o] = r.value; const x = spawnSync(file, args, { stdio: ['ignore', 'pipe', 'pipe'], ...LIMITS, ...o }); r = work.next({ ok: !x.error && x.status === 0, out: x.stdout || '', err: x.stderr || '', status: x.status, error: x.error || null }); }
  return r.value;
}
const running = new Set(); // what later() started and is still at it
function stopRunning() { for (const p of running) { for (const s of [p.stdout, p.stderr]) s.destroy(); p.kill('SIGTERM'); setTimeout(() => p.kill('SIGKILL'), 500); } } // its output is closed, because a hook that goes on would keep it open; git removes its locks first, but doesn't listen while it waits for a hook
// One that is given a list, and whose output is read as it comes: it can be larger than fits in memory.
const streamed = (file, args, { input, read, timeout, killSignal, env }) => new Promise((resolve) => {
  const p = spawn(file, args, { env, stdio: ['pipe', 'pipe', 'pipe'] }); running.add(p); let err = ''; let error = null;
  const timer = setTimeout(() => { error = Object.assign(new Error('it took too long'), { code: 'ETIMEDOUT' }); p.kill(killSignal); }, timeout);
  p.stdout.on('data', read); p.stderr.on('data', (d) => { if (err.length < 4000) err += d; }); p.stdin.on('error', () => {}); p.on('error', (e) => { error = e; });
  p.on('close', (status) => { clearTimeout(timer); running.delete(p); resolve({ ok: !error && status === 0, out: '', err, status, error }); }); p.stdin.end(input);
});
async function later(work) {
  let r = work.next();
  while (!r.done) {
    const [file, args, o] = r.value;
    const x = o.read ? await streamed(file, args, o) : await new Promise((resolve) => { const p = execFile(file, args, { ...LIMITS, ...o }, (e, out, err) => { running.delete(p); const late = e && e.killed && o.timeout && typeof e.code !== 'string'; resolve({ ok: !e, out: String(out || ''), err: String(err || ''), status: e ? (typeof e.code === 'number' ? e.code : null) : 0, error: e && typeof e.code !== 'number' ? Object.assign(e, late ? { code: 'ETIMEDOUT' } : {}) : null }); }); if (p.stdin) p.stdin.end(); running.add(p); });
    r = work.next(x);
  }
  return r.value;
}
// Looking never locks: without this, a `git status` of ours could make an agent's own commit fail ("index.lock: File exists").
// G12: git may run a project's own programs (its hooks, core.fsmonitor), so it gets no secrets from your environment,
// and never the file watcher, which would run just by looking. A push is made elsewhere, with what it needs to sign in.
// S15: nor does it run the project's hooks, or programs that the repository's own settings name, unless you say so: an agent may
// have written them, and this git is outside every check on agents. git-lfs is known, and so is what your own ~/.gitconfig names, too.
// Settings that apply in some folders only (includeIf) are refused as a whole: they can't be read here for the folder git works in.
const PROGRAMS = /^(on|1|yes|true)$/i.test(process.env.KEELFLEET_GIT_PROGRAMS || ''); const NO_HOOKS = PROGRAMS ? [] : ['-c', `core.hooksPath=${require('os').devNull}`];
const NAMES_PROGRAM = /^(filter\..+\.(clean|smudge|process)|merge\..+\.driver|gpg(\..+)?\.program|gpg\.ssh\.defaultkeycommand|hook\..+\.command|trailer\..+\.(command|cmd)|core\.(sshcommand|askpass|gitproxy|alternaterefscommand)|gc\.recentobjectshook|credential(\..+)?\.helper|remote\..+\.(receivepack|uploadpack|vcs)|lfs\.extension\..+\.(clean|smudge)|lfs\.customtransfer\..+\.path|lfs\.(.+\.)?standalonetransferagent|includeif\..+\.path)$/i;
const LFS = /^git-lfs (clean|smudge|filter-process)( --skip)?( -- %f)?$/;
const SAFE = [...NO_HOOKS, '-c', 'core.commitGraph=false', ...(PROGRAMS ? [] : ['-c', 'protocol.ext.allow=never']), '-c', 'log.showSignature=false', '-c', 'submodule.recurse=false']; // what a push gets too
const QUIET = [...SAFE, '-c', 'core.fsmonitor=false', '-c', 'diff.ignoreSubmodules=dirty', '-c', 'advice.graftFileDeprecated=false', '--no-optional-locks', '-C'];
let clean = { at: 0, env: null };
// Replacements and grafts, which an agent can write, show another history than the one that is merged (G6).
const REAL_HISTORY = { GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: require('os').devNull, GIT_EDITOR: ':', GIT_SEQUENCE_EDITOR: ':', GIT_PAGER: 'cat' };
const gitEnv = () => { if (!clean.env || Date.now() - clean.at > 2000) clean = { at: Date.now(), env: { ...scrub(process.env).env, ...REAL_HISTORY } }; return clean.env; };
// N01: a repository inside the agent's folder has settings of its own, and looking for changes would start git in it. So
// only its commit counts, never its files. .gitmodules, which the agent writes too, can ask for the opposite for each such
// folder by name, so every name there is answered, in the main folder too. (git add and describe look in any case: Keelfleet
// never runs those in an agent's folder.)
const CHANGES = new Set(['commit', 'merge', 'stash', 'checkout', 'switch', 'reset']);
const command = (args) => { const i = args.findIndex((x, k) => !x.startsWith('-') && args[k - 1] !== '-c'); return i < 0 ? args.length : i; };
const AS_IS = ['--no-ext-diff', '--no-textconv']; // S15: files as they are, never through a program that shows them another way
const safely = (args) => { const i = command(args); const more = [...(['status', 'diff'].includes(args[i]) ? ['--ignore-submodules=dirty'] : []), ...(['diff', 'log', 'show'].includes(args[i]) ? AS_IS : [])]; return more.length ? [...args.slice(0, i + 1), ...more, ...args.slice(i + 1)] : args; };
// N04: git opens .gitignore and .gitattributes by name, and waits for ever when an agent made one a pipe; this server would wait
// with it. So looking has a time limit, and a folder where it ran out isn't looked at again while the pipe is there.
const LOOK_MS = Number(process.env.KEELFLEET_GIT_LOOK_MS) || 20000; const stuck = new Map(); // folder -> { at, pipes }
const STUCK = (files) => Object.assign(new Error(`Keelfleet doesn't run git here: ${files.length ? `${files.slice(0, 3).join(', ')} isn't an ordinary file. Delete it` : 'it took too long. Try again in a minute'}.`), { code: 'KF_WORKTREE' });
const isPipe = (f) => { try { return PLAIN.waits(fs.statSync(f), f); } catch { return false; } };
// These, and making or removing a worktree, may take long: large files, your own hooks.
const CHANGE_MS = Number(process.env.KEELFLEET_GIT_CHANGE_MS) || 15 * 60000; const slow = (args) => CHANGES.has(args[command(args)]) || ['worktree', 'commit-tree'].includes(args[command(args)]); // commit-tree: signing may wait for you
function notStuck(dir, args) {
  const s = stuck.get(dir); if (!s || s.over) return; const there = s.pipes.filter(isPipe); // each time it runs out again, it is left alone for longer
  if (there.length || Date.now() - s.at < (s.pipes.length ? s.times - 1 : s.times) * 60000) throw STUCK(there); s.over = true;
}
const limit = (args) => ({ timeout: slow(args) ? CHANGE_MS : LOOK_MS, killSignal: 'SIGKILL' });
// What to say when git ended in an error: running out of time is remembered.
function ended(dir, e, args = []) { if (e.code !== 'ETIMEDOUT') return e; const pipes = PLAIN.pipesIn(dir); if (slow(args) && !pipes.length) return new Error(`git ${args[command(args)]} took too long and was stopped.`); stuck.set(dir, { at: Date.now(), pipes, times: ((stuck.get(dir) || {}).times || 0) + 1 }); return STUCK(pipes); }
// git's own records, of every worktree: any of them can be read by such a command, and an agent can write them. (objects has only
// what git wrote, and is large.)
function* recordsOf(dir) {
  const r = yield ['git', [...QUIET, dir, 'rev-parse', '--git-common-dir'], { env: gitEnv(), timeout: LOOK_MS, killSignal: 'SIGKILL' }]; if (r.error) throw ended(dir, r.error); if (!r.ok) return;
  const at = path.resolve(dir, r.out.replace(/\n$/, '')); const bad = PLAIN.pipesInRecords(at); if (bad && !bad.length) return;
  throw bad ? STUCK(bad) : Object.assign(new Error(`Keelfleet doesn't run this here: ${at} has too many files to check.`), { code: 'KF_WORKTREE' });
}
// A command that changes files opens the .gitattributes of every folder it has files in, or gets files in, and nothing else by
// name. So exactly those are looked at first, however many other files there are.
function* attributesOf(dir, revs) {
  const list = function* (args) { const r = yield ['git', [...QUIET, dir, ...args], { encoding: 'latin1', env: gitEnv(), maxBuffer: 512 * 1024 * 1024, timeout: LOOK_MS, killSignal: 'SIGKILL' }]; if (r.error) throw ended(dir, r.error); return r.ok ? r.out.split('\0').filter(Boolean) : []; };
  const dirs = new Set(['']); const up = (d) => { while (d && d !== '.' && !dirs.has(d)) { dirs.add(d); d = path.posix.dirname(d); } };
  for (const f of yield* list(['ls-files', '-z'])) up(path.posix.dirname(f)); for (const r of revs) for (const d of yield* list(['ls-tree', '-r', '-d', '-z', '--name-only', r, '--'])) up(d);
  const own = yield ['git', [...QUIET, dir, 'rev-parse', '--git-path', 'info/attributes'], { env: gitEnv(), timeout: LOOK_MS, killSignal: 'SIGKILL' }];
  const files = [...dirs].map((d) => Buffer.from(`${Buffer.from(dir).toString('latin1')}/${d ? `${d}/` : ''}.gitattributes`, 'latin1')); if (own.ok) files.push(path.resolve(dir, own.out.replace(/\n$/, '')));
  const bad = files.filter(isPipe); if (bad.length) throw STUCK(bad.map(String));
}
// The files a repository's own settings are in, as they are now: a change of any shows in its change time, which a program can't set.
// null: they can't be told, so they are read every time.
function settingsNow(dir, at) {
  try {
    const common = at ? at.GIT_COMMON_DIR : commonDir(dir, (x) => fs.realpathSync(x)); const files = [path.join(common, 'config'), path.join(common, 'config.worktree'), path.join(at ? at.GIT_DIR : gitDirOf(dir, (x) => fs.realpathSync(x)), 'config.worktree')]; // the last one: of this worktree, which the project itself may be
    return files.map((f) => { try { const x = fs.statSync(f, { bigint: true }); return `${x.ino} ${x.size} ${x.ctimeNs}`; } catch (e) { if (e.code !== 'ENOENT') throw e; return '-'; } }).join('|');
  } catch { return null; }
}
const harmless = new Map(); // folder -> settingsNow when nothing in them named a program
function* ownProgramsWork(dir, at = null) {
  if (PROGRAMS) return; const was = settingsNow(dir, at); if (was && harmless.get(dir) === was) return;
  const list = function* (...scope) { const r = yield ['git', [...QUIET, dir, 'config', ...scope, '--includes', '-z', '--list'], { env: gitEnv(), timeout: LOOK_MS, killSignal: 'SIGKILL' }]; if (r.error) throw ended(dir, r.error); return r.out.split('\0').filter(Boolean).map((l) => { const i = l.indexOf('\n'); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; }); };
  const all = [...yield* list('--local'), ...yield* list('--worktree')]; const here = all.filter(([k, v]) => v && NAMES_PROGRAM.test(k));
  if (!here.length) { if (was && !all.some(([k]) => k === 'include.path')) harmless.set(dir, was); else harmless.delete(dir); return; } const yours = [...yield* list('--global'), ...yield* list('--system')].map(String);
  const x = here.find(([k, v]) => !LFS.test(v) && !yours.includes(String([k, v]))); if (!x) return;
  throw Object.assign(new Error(`Keelfleet doesn't run this here: this repository's own git settings start a program (${x[0]} = ${x[1].slice(0, 120)}). If you put it there, start Keelfleet with KEELFLEET_GIT_PROGRAMS=on; if not, take it out of .git/config.`), { code: 'KF_WORKTREE' });
}
// These read git's own records only. They start nothing, as long as git doesn't fetch what is missing: in a partial clone it would, from where
// the settings say, with the program they say. Any other command is checked first (S15). Git before 2.45 can't be told: there these are checked too.
const FROM_HERE = { GIT_NO_LAZY_FETCH: '1' };
let older = null; function* olderGit() { if (older === null) { const r = yield ['git', ['--version'], { env: gitEnv(), timeout: LOOK_MS }]; const m = /(\d+)\.(\d+)/.exec(r.ok ? r.out : ''); if (!m) return true; older = Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 45); } return older; }
const RECORDS = new Set(['rev-parse', 'config', 'merge-base', 'rev-list', 'ls-files', 'ls-tree', 'for-each-ref', 'show-ref', 'symbolic-ref']);
function* envFor(dir, args, at) {
  const i = command(args); const record = RECORDS.has(args[i]);
  if (record && !(yield* olderGit())) return { ...gitEnv(), ...FROM_HERE }; // the only ones that skip the check for programs
  if (slow(args)) yield* recordsOf(dir);
  yield* ownProgramsWork(dir, at);
  if (record) return { ...gitEnv(), ...FROM_HERE };
  if (args[i] === 'merge-tree') return { ...gitEnv(), GIT_ATTR_SOURCE: args.at(-2) }; // the rules (.gitattributes) of the branch it goes into, not of the folder; a git before 2.41 takes the folder's
  if (!CHANGES.has(args[i])) return gitEnv();
  const revs = args[i] === 'merge' ? args.slice(i + 1).filter((x) => /^[\w][\w./-]*$/.test(x)) : []; yield* attributesOf(dir, revs);
  const from = [['--file', path.join(dir, '.gitmodules')], ...['', 'HEAD', ...revs].map((r) => ['--blob', `${r}:.gitmodules`])]; const keys = new Set();
  try { if (!fs.lstatSync(from[0][1]).isFile()) throw STUCK([from[0][1]]); } catch (e) { if (e.code !== 'ENOENT') throw e; from.shift(); }
  for (const f of from) { const r = yield ['git', [...QUIET, dir, 'config', ...f, '-z', '--name-only', '--list'], { env: gitEnv(), timeout: LOOK_MS, killSignal: 'SIGKILL' }]; if (r.error) throw Object.assign(new Error('Keelfleet doesn\'t run this here: .gitmodules can\'t be read to the end.'), { code: 'KF_WORKTREE' }); for (const k of r.out.split('\0')) if (/^submodule\..*\.ignore$/is.test(k)) { if (k.includes('\ufffd')) throw Object.assign(new Error('Keelfleet doesn\'t run this here: .gitmodules has a name that isn\'t valid text.'), { code: 'KF_WORKTREE' }); keys.add(k); } }
  const set = [...keys].map((k) => [k, 'dirty']);
  if (args[i] === 'merge') { // N13: no branch has merge options of its own (such as: take theirs), none is asked for in another setting, and lines are compared the way merge-tree does
    const r = yield ['git', [...QUIET, dir, 'config', '-z', '--name-only', '--get-regexp', '^branch\\..*\\.mergeoptions$'], { env: gitEnv(), timeout: LOOK_MS, killSignal: 'SIGKILL' }]; if (r.error) throw ended(dir, r.error);
    for (const k of r.out.split('\0').filter(Boolean)) { if (k.includes('\ufffd')) throw Object.assign(new Error('Keelfleet doesn\'t run this here: .git/config has merge options for a branch whose name isn\'t valid text.'), { code: 'KF_WORKTREE' }); set.push([k, '']); } set.push(['diff.algorithm', 'histogram'], ['pull.twohead', 'recursive']);
  }
  const more = { GIT_CONFIG_COUNT: String(set.length) }; set.forEach(([k, v], n) => { more[`GIT_CONFIG_KEY_${n}`] = k; more[`GIT_CONFIG_VALUE_${n}`] = v; });
  return { ...gitEnv(), ...more };
}
// N01: a worktree's .git file says which settings git reads, and settings can name programs to run. An agent can write
// that file, and this git runs outside every check on agents. So in a folder under .keelfleet it must still point to the
// project's own repository; otherwise git isn't started there at all.
function checkWorktree(dir) {
  const full = path.resolve(dir); const parts = full.split(path.sep); const i = parts.lastIndexOf('.keelfleet'); if (i < 1) return;
  const project = parts.slice(0, i).join(path.sep) || path.sep; const refuse = (why) => { throw Object.assign(new Error(`Keelfleet doesn't run git in ${dir}: ${why}. Its .git file was changed; stop the agent, delete the folder and start it again.`), { code: 'KF_WORKTREE' }); };
  // git looks upwards for the first .git, so every folder from here to the project counts.
  for (let at = full; at !== project && at !== path.dirname(at); at = path.dirname(at)) {
    const f = path.join(at, '.git'); let st; try { st = fs.lstatSync(f); } catch { if (parts[i + 1] === 'worktrees' && at === [...parts.slice(0, i + 3)].join(path.sep) && fs.existsSync(at)) refuse('it has no .git file'); continue; }
    if (!st.isFile()) refuse('its .git is not the file git made');
    const real = (x) => { try { return fs.realpathSync(x); } catch { return refuse('it points to nothing'); } };
    const text = PLAIN.readLinked(f); const m = /^gitdir: (.+)\n?$/.exec(text); if (!m) refuse('its .git file can\'t be read');
    const own = real(path.resolve(at, m[1])); const common = commonDir(project, real);
    if (path.dirname(own) !== path.join(common, 'worktrees')) refuse('it points to another repository');
    const read = (n) => { try { return PLAIN.read(path.join(own, n)).replace(/\n$/, ''); } catch { return refuse(`git's record of it lacks "${n}"`); } };
    if (path.normalize(read('commondir')) !== path.join('..', '..') && read('commondir') !== common) refuse('its record points to another repository');
    if (real(path.resolve(own, read('gitdir'))) !== real(f)) refuse('it uses the record of another folder');
    if (fs.existsSync(path.join(own, 'config.worktree'))) refuse('it has settings of its own');
    return { GIT_DIR: own, GIT_COMMON_DIR: common, GIT_WORK_TREE: at }; // git is told, so it never reads the .git file itself: an agent could have swapped it since
  }
  return null;
}
// The project's repository: its .git folder, or what its .git file points to when the project is a worktree or submodule itself.
function gitDirOf(project, real) { const f = path.join(project, '.git'); return fs.statSync(f).isDirectory() ? real(f) : real(path.resolve(project, PLAIN.readLinked(f).replace(/^gitdir: /, '').replace(/\n$/, ''))); }
function commonDir(project, real) {
  const own = gitDirOf(project, real); const c = path.join(own, 'commondir');
  return fs.existsSync(c) ? real(path.resolve(own, PLAIN.readLinked(c).replace(/\n$/, ''))) : own;
}
// git's records of its worktrees: their name, and the .git file each one says it belongs to. The name is not always the folder's
// own, which a worktree of yours can have had first; the path is kept when the folder is gone.
function records(repo) {
  try {
    const at = path.join(commonDir(repo, (x) => fs.realpathSync(x)), 'worktrees');
    return fs.readdirSync(at).flatMap((name) => { try { return [{ name, file: path.resolve(path.join(at, name), PLAIN.read(path.join(at, name, 'gitdir')).replace(/\n$/, '')) }]; } catch { return []; } });
  } catch { return []; }
}
function recordName(repo, wt) { let root; try { root = fs.realpathSync(repo); } catch { return null; } const file = path.join(root, path.relative(repo, wt), '.git'); return (records(repo).find((r) => r.file === file) || {}).name || null; }
// The project was moved, and this worktree of Keelfleet's was already gone: git still has its old place, and its branch as in use there.
function forgetMoved(repo, old) { for (const r of records(repo)) if (r.file.endsWith(path.join(old, '.git')) && !fs.existsSync(path.dirname(r.file))) tryGit(repo, ['worktree', 'remove', '--force', '--force', path.dirname(r.file)]); }
// One git command. → { ok, out }: what it wrote, untrimmed (the first column of `git status --porcelain` may be a space), or why not.
// Every command of this work, told the same folder (N01).
function* pinned(work, at) { let r = work.next(); while (!r.done) { const [file, args, o] = r.value; r = work.next(yield [file, args, at ? { ...o, env: { ...o.env, ...at } } : o]); } return r.value; }
function* ask(dir, args, opts = {}) {
  let env; try { const at = checkWorktree(dir); notStuck(dir, args); env = { ...yield* pinned(envFor(dir, args, at), at), ...at }; } catch (e) { return { ok: false, out: e.message, refused: e }; }
  const r = yield ['git', [...QUIET, dir, ...safely(args)], { env, ...limit(args), ...opts }];
  if (r.ok) return { ok: true, out: r.out }; if (!r.error) return { ok: false, out: r.err || `git ended with ${r.status}`, printed: r.out };
  const e = ended(dir, r.error, args); return { ok: false, out: e === r.error ? r.err || e.message : e.message, refused: e === r.error ? null : e, stopped: true }; // it didn't end by itself
}
function* trimmed(dir, args) { const r = yield* ask(dir, args); return { ...r, out: r.ok ? r.out.trim() : r.out }; }
const tryGitRaw = (dir, args, opts) => now(ask(dir, args, opts));
const tryGitRawAsync = (dir, args, opts) => later(ask(dir, args, opts));
const tryGit = (dir, args) => now(trimmed(dir, args));
const tryGitAsync = (dir, args) => later(trimmed(dir, args));
function git(dir, args) { const r = tryGit(dir, args); if (!r.ok) throw r.refused || new Error(r.out); return r.out; }
const isRepo = (dir) => tryGit(dir, ['rev-parse', '--is-inside-work-tree']).ok;
const head = (dir) => tryGit(dir, ['rev-parse', 'HEAD']).out;
// C2: a tag can have a branch's name, and git then reads the short name as the tag. So a branch is always asked for in full.
const refOf = (b) => (!b || /^(HEAD|refs\/.*|[0-9a-f]{40}|[0-9a-f]{64})$/.test(b) ? b : `refs/heads/${b}`);
function* branchWork(dir) { const r = yield* trimmed(dir, ['rev-parse', '--symbolic-full-name', 'HEAD']); return r.ok ? r.out.replace(/^refs\/heads\//, '') : null; }
const currentBranch = (dir) => now(branchWork(dir)); // null: no commit yet, or no repository

function excludeKeelfleetDir(repo, names = ['.keelfleet/']) {
  const r = tryGit(repo, ['rev-parse', '--git-common-dir']);
  if (!r.ok) return;
  const exclude = path.join(path.resolve(repo, r.out), 'info', 'exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  try { // not an ordinary file: then .keelfleet shows up in git status, and that is all
    const cur = fs.existsSync(exclude) ? PLAIN.readLinked(exclude) : ''; const add = names.filter((n) => !cur.split('\n').includes(n));
    if (add.length) PLAIN.append(exclude, (cur && !cur.endsWith('\n') ? '\n' : '') + add.map((n) => `${n}\n`).join(''));
  } catch (e) { if (e.code !== 'KF_NOT_PLAIN') throw e; }
}

// Takes one worktree of Keelfleet's away, with git's record of it. Never `git worktree prune`: that would also forget worktrees
// of your own whose folder isn't there right now, on a drive that isn't plugged in, say.
const there = (f) => { try { fs.lstatSync(f); return true; } catch { return false; } };
function* dropWorktreeWork(repo, wt) {
  // First the folder itself: through a link, git would empty another one.
  if (there(wt) && !PLAIN.straight(repo, wt)) throw new Error(`${wt} is in a linked folder; delete the link`);
  const drop = function* () { return (yield* trimmed(repo, ['worktree', 'remove', '--force', '--force', wt])).ok; }; yield* drop(); if (!there(wt)) return true;
  fs.rmSync(wt, { recursive: true, force: true }); yield* drop(); return true;
}
const dropWorktree = (...a) => now(dropWorktreeWork(...a)); const dropWorktreeAsync = (...a) => later(dropWorktreeWork(...a));
function addWorktree(repo, wtPath, branch, base) {
  if (fs.existsSync(wtPath)) return;
  dropWorktree(repo, wtPath); // a folder deleted by hand is still on git's list
  fs.mkdirSync(path.dirname(wtPath), { recursive: true });
  const exists = tryGit(repo, ['rev-parse', '--verify', '--quiet', refOf(branch)]).ok;
  try { git(repo, exists ? ['worktree', 'add', wtPath, branch] : ['worktree', 'add', '-b', branch, wtPath, refOf(base) || 'HEAD']); } catch (e) { // only your hook failed, and every file is there: fine. But half is worse than none: an agent would commit the rest as deleted
    if (PLAIN.straight(repo, wtPath) && fs.existsSync(wtPath)) { const all = tryGit(wtPath, ['status', '--porcelain']); if (all.ok && !all.out && currentBranch(wtPath) === branch && !/took too long/.test(e.message)) return; }
    dropWorktree(repo, wtPath); throw e;
  }
}

// What a task changed on an agent's branch, without what came in by merging teammates (they answer for their own work)
// and without what was approved already (H1, H2). approved: commits whose content was reviewed. others: teammates'
// branches. since: only what came after this commit. A commit that is also on a teammate's branch still counts as this
// agent's when its branch's own log says it was made here. Conflict fixes in a merge count too.
// Returns { from, paths }: compare HEAD with `from`, in these paths only (null: everything). null when git can't tell.
function* ownChangeWork(dir, { base = 'HEAD', branch = null, approved = [], others = [], since = null } = {}) {
  base = refOf(base); branch = refOf(branch); others = others.map(refOf);
  const lines = function* (args) { const r = yield* trimmed(dir, args); return r.ok ? r.out.split('\n').filter(Boolean) : null; };
  const isCommit = function* (c) { return !!c && (yield* trimmed(dir, ['rev-parse', '--verify', '--quiet', `${c}^{commit}`])).ok; };
  const behind = function* (c) { return (yield* trimmed(dir, ['merge-base', '--is-ancestor', c, 'HEAD'])).ok; };
  const those = function* (list, test) { const out = []; for (const x of list) if (yield* test(x)) out.push(x); return out; };
  const mb = yield* trimmed(dir, ['merge-base', base, 'HEAD']); if (!mb.ok || !mb.out) return null;
  const done = yield* those(approved, isCommit); let from = mb.out;
  if (since) { if (!(yield* isCommit(since)) || !(yield* behind(since))) return null; from = since; } else {
    const after = function* (c) { return Number((yield* trimmed(dir, ['rev-list', '--count', `${c}..HEAD`])).out) || 0; }; let best = yield* after(from);
    for (const c of new Set(yield* those(done, behind))) { const n = yield* after(c); if (n < best) { best = n; from = c; } }
  }
  const all = yield* lines(['rev-list', 'HEAD', `^${from}`]); const open = yield* lines(['rev-list', 'HEAD', '--not', from, base, ...done]); if (!all || !open) return null;
  const theirs = yield* those(others, isCommit); const alone = theirs.length ? yield* lines(['rev-list', 'HEAD', '--not', from, base, ...done, ...theirs]) : open;
  const log = branch && alone && alone.length < open.length ? yield* lines(['reflog', 'show', '--format=%H%x09%gs', branch]) : [];
  let mine = open;
  if (alone && log && (log.length || alone.length === open.length)) {
    const made = new Set(log.map((l) => l.split('\t')).filter(([, what]) => /^(commit|cherry-pick|revert|rebase|am)\b|Merge made by/.test(what || '')).map(([c]) => c)); const own = new Set(alone);
    mine = open.filter((c) => own.has(c) || made.has(c));
  }
  if (mine.length === all.length || mine.length > 1500) return { from, paths: null };
  const names = mine.length ? yield* lines(['-c', 'core.quotePath=off', 'show', '--cc', '--name-only', '--format=', ...mine]) : []; return names ? { from, paths: [...new Set(names)] } : { from, paths: null };
}

// Q03: `git status --porcelain -z` → [{ xy, path, from }], names exactly as they are. Keelfleet's own and the CLI's files are left out.
function statusRows(out) {
  const l = out.split('\0'); const rows = []; for (let i = 0; i < l.length; i++) if (l[i]) { const xy = l[i].slice(0, 2); rows.push({ xy, path: l[i].slice(3), from: /[RC]/.test(xy) ? l[++i] : undefined }); }
  return rows.filter((x) => !/^(\.keelfleet|\.claude)\//.test(x.path));
}
// `git diff --name-status -z` → [{ status, path }]
function nameRows(out) { const l = out.split('\0'); const rows = []; for (let i = 0; i < l.length - 1; i++) { const status = l[i]; i += /^[RC]/.test(status) ? 2 : 1; rows.push({ status: status[0], path: l[i] }); } return rows; }
// A name in a patch's header: a tab follows one with a space in it, and odd characters are written "like\\tthis".
function plainName(s) {
  let n = s.replace(/\t$/, ''); if (/^".*"$/.test(n)) n = Buffer.from(n.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_, c) => (c.length === 3 ? String.fromCharCode(parseInt(c, 8)) : { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v' }[c] || c)), 'utf8').toString();
  return n.replace(/^b\//, '');
}
// Everything that changed on a branch since it left `base`, committed or not, for risk checks:
// [{ path, status, added, deleted, addedText }]. Uncommitted .keelfleet/ and .claude/ files are Keelfleet's
// and the CLI's own and are left out, as in the Changes view. Returns null if git can't tell.
// only: { from, paths } from ownChange, to look at one task's part of it.
function* branchChangesWork(dir, base, only = null) {
  const mb = only ? { ok: true, out: only.from } : yield* trimmed(dir, ['merge-base', refOf(base) || 'HEAD', 'HEAD']);
  if (!mb.ok || !mb.out) return null;
  // C4: names come as they are (-z), and the patch in one fixed form, whatever the user's git settings say.
  const from = mb.out; const st = yield* ask(dir, ['status', '--porcelain', '-uall', '-z']); if (!st.ok) return null;
  const dirty = []; const untracked = []; const entries = st.out.split('\0');
  for (let i = 0; i < entries.length; i++) { const l = entries[i]; if (!l) continue; if (l.startsWith('??')) untracked.push(l.slice(3)); else { dirty.push(l.slice(3)); if (/^[RC]|^.[RC]/.test(l)) i++; } } // a rename is followed by its old name
  const paths = only && only.paths ? [...new Set([...only.paths, ...dirty])] : null; const where = paths ? ['--', ...paths] : []; const diff = function* (...a) { return paths && !paths.length ? { ok: true, out: '' } : yield* ask(dir, ['--literal-pathspecs', '-c', 'core.quotePath=off', 'diff', '--src-prefix=a/', '--dst-prefix=b/', ...a, ...where]); };
  const names = yield* diff('--name-status', '-M', '-z', from);
  const nums = yield* diff('--numstat', '-M', '-z', from);
  const patch = yield* diff('-U0', '--no-color', '--no-ext-diff', '-M', from);
  if (!names.ok || !nums.ok) return null;
  const committed = yield* trimmed(dir, ['diff', '--name-only', '-z', from, 'HEAD']);
  const inCommits = new Set(committed.ok ? committed.out.split('\0').filter(Boolean) : []);
  const ours = (p) => /^(\.keelfleet|\.claude)\//.test(p) && !inCommits.has(p);
  const files = new Map();
  const ns = names.out.split('\0');
  for (let i = 0; i < ns.length - 1; i++) {
    const s = ns[i]; i += /^[RC]/.test(s) ? 2 : 1; const p = ns[i]; // status, (old name,) name
    if (!ours(p)) files.set(p, { path: p, status: s[0], added: 0, deleted: 0, addedText: '' });
  }
  const nm = nums.out.split('\0');
  for (let i = 0; i < nm.length - 1; i++) {
    const [a, d, ...f] = nm[i].split('\t'); let p = f.join('\t'); if (!p) { i += 2; p = nm[i]; } // a rename: its names follow
    const x = files.get(p); if (x) { x.added = Number(a) || 0; x.deleted = Number(d) || 0; }
  }
  let cur = null;
  for (const l of patch.out.split('\n')) {
    if (l.startsWith('+++ ')) { cur = files.get(plainName(l.slice(4))) || null; continue; }
    if (cur && l.startsWith('+') && cur.addedText.length < 200000) cur.addedText += `${l.slice(1)}\n`;
  }
  for (const p of untracked) {
    if (ours(p) || files.has(p)) continue;
    let text = '';
    try { const abs = path.join(dir, p); if (fs.statSync(abs).size < 2e6) text = PLAIN.read(abs); } catch { /* unreadable, or a link */ }
    files.set(p, { path: p, status: 'A', added: text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0, deleted: 0, addedText: text.slice(0, 200000) });
  }
  return { files: [...files.values()] };
}

const ownChange = (...a) => now(ownChangeWork(...a)); const ownChangeAsync = (...a) => later(ownChangeWork(...a));
const branchChanges = (...a) => now(branchChangesWork(...a)); const branchChangesAsync = (...a) => later(branchChangesWork(...a));
const ownPrograms = (dir) => later(ownProgramsWork(dir));
// The same for a folder with git's records, named as such: it is never looked for further up. Settings that can't be read are refused.
async function ownProgramsAt(gitDir) {
  const at = { GIT_DIR: gitDir }; const r = await later(pinned((function* () { return yield ['git', [...QUIET, gitDir, 'config', '--local', '--list'], { env: gitEnv(), timeout: LOOK_MS, killSignal: 'SIGKILL' }]; })(), at));
  if (!r.ok) throw new Error(`Keelfleet can't read the git settings of ${gitDir}.`); return later(pinned(ownProgramsWork(gitDir), at));
}
module.exports = { stopRunning, NO_HOOKS, SAFE, PROGRAMS, ownPrograms, ownProgramsAt, statusRows, nameRows, recordName, forgetMoved, REAL_HISTORY, refOf, dropWorktree, now, later, ask, trimmed, branchWork, dropWorktreeAsync, ownChange, ownChangeAsync, git, tryGit, tryGitRaw, isRepo, head, currentBranch, excludeKeelfleetDir, addWorktree, branchChanges, branchChangesAsync, tryGitAsync, tryGitRawAsync };
