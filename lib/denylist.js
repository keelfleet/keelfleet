// The places no agent may touch, whoever says yes (K1). Asked about every command and every file tool twice: by Claude
// Code's own hook before it runs (bin/secret-guard), and by the server for every permission request. A hit is refused
// outright: it never becomes a question for the Captain, a Lead or you.
// Like the rest of Keelfleet's checks this reads text: code that hides a path from it can still get there. See SECURITY.md.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parse } = require('./shellparse');
const { packageScripts, readsBelow, workDirs, wrapped, inlineCode, patternAt, expandBraces } = require('./cmdwords');

// The list. Paths are under your home folder unless they start with /. what: said to the agent and in the log.
const HOME_PLACES = [
  ['.ssh', 'your SSH keys'], ['.aws', 'your AWS sign-in'], ['.config/gh', 'your GitHub sign-in'], ['.npmrc', 'your npm sign-in'], ['.netrc', 'your saved passwords (.netrc)'], ['_netrc', 'your saved passwords (.netrc)'],
  ['.docker/config.json', 'your Docker sign-in'], ['.kube', 'your Kubernetes sign-in'], ['.gnupg', 'your GPG keys'], ['.git-credentials', 'your git sign-in'], ['.config/git/credentials', 'your git sign-in'], ['.pypirc', 'your PyPI sign-in'],
  ['.config/gcloud', 'your Google Cloud sign-in'], ['.azure', 'your Azure sign-in'], ['.config/op', 'your 1Password settings'], ['.password-store', 'your password store'],
  ['.claude/.credentials.json', "an AI tool's sign-in"], ['.codex/auth.json', "an AI tool's sign-in"], ['.gemini/oauth_creds.json', "an AI tool's sign-in"], ['.local/share/opencode/auth.json', "an AI tool's sign-in"],
  ['Library/Keychains', 'your keychain'], ['.local/share/keyrings', 'your keychain'], ['/Library/Keychains', 'the keychain'], ['/etc/shadow', "the computer's passwords"],
  ['.claude.json', "an AI tool's sign-in"], ['.cargo/credentials.toml', 'your Cargo sign-in'], ['.cargo/credentials', 'your Cargo sign-in'], ['.pgpass', 'your database passwords'], ['.vault-token', 'your Vault sign-in'],
  ...['.bash_history', '.zsh_history', '.zsh_sessions', '.python_history', '.node_repl_history', '.psql_history', '.mysql_history'].map((p) => [p, 'your command history']),
  ...['Library/Application Support/Google/Chrome', 'Library/Application Support/Chromium', 'Library/Application Support/Microsoft Edge', 'Library/Application Support/BraveSoftware', 'Library/Application Support/Arc', 'Library/Application Support/Firefox', 'Library/Safari', 'Library/Cookies',
    '.config/google-chrome', '.config/chromium', '.config/microsoft-edge', '.config/BraveSoftware', '.mozilla', 'snap/chromium', 'snap/firefox', 'AppData/Local/Google/Chrome', 'AppData/Local/Microsoft/Edge', 'AppData/Roaming/Mozilla'].map((p) => [p, "your browser's profile"]),
];
// An environment file, wherever it is; the ones without secrets in them are fine.
const ENV_FILE = /^\.env(\..+)?$/i;
const ENV_SAMPLE = /^\.env\.(example|sample|template|dist|defaults)$/i;
// What agents may read in Keelfleet's own data folder: the skills library, the playbooks, and RTK's rules.
const DATA_OK = ['skills', 'playbooks', 'rtk'];
// Commands that print a secret without naming a file.
const PRINTS_SECRET = [
  [/^security$/, (a) => /^(find-(generic|internet|key|certificate|identity)\b.*|dump-keychain|export|unlock-keychain)$/.test(a[0] || ''), 'your keychain'], [/^secret-tool$/, () => true, 'your keychain'],
  [/^gh$/, (a) => a[0] === 'auth' && (a[1] === 'token' || a.some((x) => /^(-t|--show-token)$/.test(x))), 'your GitHub sign-in'], [/^git$/, (a) => /^credential(-\w+)?$/.test(a.find((x) => !x.startsWith('-')) || ''), 'your git sign-in'],
  [/^aws$/, (a) => a[0] === 'configure' && /^(get|export-credentials)$/.test(a[1] || ''), 'your AWS sign-in'], [/^gcloud$/, (a) => a[0] === 'auth' && /^print-/.test(a[1] || ''), 'your Google Cloud sign-in'], [/^npm$/, (a) => a[0] === 'config' && a.some((x) => /_auth|_password/i.test(x)), 'your npm sign-in'],
  [/^(pass|gopass|lpass|op|bw)$/, (a) => a.length > 0 && !/^(-h|--help|help|-v|--version|version)$/.test(a[0]), 'your password manager'], // G11
];

const low = (s) => s.toLowerCase(); // macOS and Windows don't tell .SSH from .ssh, and nothing else is called that
const within = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
function realish(p) {
  let d = path.resolve(p); const tail = [];
  for (;;) { try { return path.join(fs.realpathSync.native(d), ...tail); } catch { /* not there: go up */ } const up = path.dirname(d); if (up === d) return path.join(d, ...tail); tail.unshift(path.basename(d)); d = up; }
}

// ctx: { own: the agent's own folders (worktree, scratch), cwd, home, dataDir, env: { NAME: value }, read(file) }
function places({ home = os.homedir(), dataDir } = {}) {
  const l = HOME_PLACES.map(([p, what]) => ({ path: p.startsWith('/') ? p : path.join(home, p), rel: p, what }));
  for (const d of new Set([path.join(home, '.keelfleet'), ...(dataDir ? [path.resolve(dataDir)] : [])])) l.push({ path: d, rel: path.basename(d), what: "Keelfleet's own data", data: true });
  return l.flatMap((x) => { const real = realish(x.path); return real === x.path ? [x] : [x, { ...x, path: real }]; });
}
function makeCtx(c) {
  const home = c.home || os.homedir(); const own = (c.own || [c.cwd]).filter(Boolean);
  return { ...c, left: { n: MAX_LOOKUPS }, inScripts: { n: MAX_LOOKUPS }, walked: new Map(), home, own: [...new Set([...own, ...own.map(realish)])], places: places({ home, dataDir: c.dataDir }), cwd: c.cwd || home, env: { HOME: home, USERPROFILE: home, ...(c.dataDir ? { KEELFLEET_DATA: c.dataDir } : {}), ...(c.env || {}) }, read: c.read || ((f) => { try { return fs.statSync(f).isFile() && fs.statSync(f).size < 1e6 ? fs.readFileSync(f, 'utf8') : null; } catch { return null; } }) };
}
const segs = (p) => low(p).split(/[\\/]+/).filter(Boolean);
const glob = (s) => { try { return globRe(s); } catch { return globRe(s, /[.+^${}()|[\]\\]/g); } }; // [z-a] is no range: the bracket is itself
const globRe = (s, plain = /[.+^${}()|\\]/g) => new RegExp(`^${s.replace(plain, '\\$&').replace(/\*+/g, '.*').replace(/\?/g, '.')}$`);
// Which place an absolute path is in, or null. It may have * ? [ ] in it: then whether it could be.
function placeOf(abs, ctx) {
  for (const p of new Set([path.resolve(abs), /[*?[]/.test(abs) ? path.resolve(abs) : realish(abs)])) {
    const s = segs(p); const pats = s.map((x) => (/[*?[]/.test(x) ? glob(x) : null));
    for (const x of ctx.places) {
      const t = segs(x.path); if (s.length < t.length || !t.every((y, i) => (pats[i] ? pats[i].test(y) : s[i] === y))) continue;
      if (ctx.own.some((o) => within(p, o) && within(low(o), low(x.path)))) continue; // a project kept inside the data folder
      if (x.data && DATA_OK.includes(s[t.length])) continue;
      return x.what;
    }
    const last = s[s.length - 1] || ''; const inOwn = ctx.own.some((o) => within(p, o));
    if (!inOwn && !ENV_SAMPLE.test(last) && s.some((y, i) => (ENV_FILE.test(y) && !ENV_SAMPLE.test(y)) || (pats[i] && y.startsWith('.') && pats[i].test('.env')))) return 'an .env file outside your own folder';
  }
  return null;
}
// Everything below this folder, read by one command: does that take in a secret place?
const holds = (abs, ctx) => { const s = low(realish(abs)); const x = ctx.places.find((y) => low(y.path) !== s && within(low(y.path), s) && fs.existsSync(y.path) && !ctx.own.some((o) => within(low(o), s) && within(low(o), low(y.path)))); return x ? x.what : null; };

// G2: an environment file in a folder that is copied or searched whole. Not looked for inside packages, git's own files or
// the agent's own folders; a folder too large to look through counts as clean (the file itself stays refused by name).
function envBelow(dir, ctx) { const k = realish(dir); if (!ctx.walked.has(k)) { ctx.left.n -= 80; ctx.walked.set(k, walk(k, ctx)); } return ctx.walked.get(k); }
function walk(dir, ctx) {
  const queue = [realish(dir)]; let left = 4000;
  if (ctx.own.some((o) => within(queue[0], o))) return null;
  while (queue.length && left > 0) {
    const d = queue.shift(); let l; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of l) { left--; const p = path.join(d, e.name); if (e.isDirectory()) { if (!/^(node_modules|\.git)$/.test(e.name) && !ctx.own.includes(p)) queue.push(p); } else if (ENV_FILE.test(e.name) && !ENV_SAMPLE.test(e.name)) return 'an .env file outside your own folder'; }
  }
  return null;
}

const fill = (text, env) => String(text).replace(/\$\{(\w+)(?::?[-=][^}]*)?\}|\$(\w+)/g, (m, a, b) => (Object.hasOwn(env, a || b) ? env[a || b] : m));
const atHome = (t, ctx) => (t === '~' || /^~[/\\]/.test(t) ? ctx.home + t.slice(1) : /^~[\w.+-]+[/\\]/.test(t) ? `$HOME_OF${t.slice(t.search(/[/\\]/))}` : t); // ~root/.ssh: someone's, by its name
// The parts of a word that may be a path: all of it, and what follows = : , or @ (--file=~/.ssh/x, -d @~/.netrc, host:path).
function partsOf(t) {
  const s = t.replace(/^file:\/\//i, ''); if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return [];
  const out = [s]; for (const m of s.matchAll(/[=:,@]/g)) out.push(s.slice(m.index + 1)); if (/^-[A-Za-z][/~.]/.test(s)) out.push(s.slice(2));
  return out.filter((x) => x && x.length < 4096 && !x.includes('\n')).slice(0, 40);
}
// W4: looking up one place takes a moment, and a short command can name a great many (folders x words x { }). Past this
// many the command is refused, so checking it never holds up the server.
const MAX_LOOKUPS = 3000;
const TOO_MANY = "files it can't check, because the command names too many at once";
function pathHit(text, dirs, ctx) {
  for (const raw of partsOf(text)) {
    if ((ctx.left.n -= dirs.length) < 0) return TOO_MANY;
    const p = atHome(raw, ctx); if (p.includes('\0')) continue;
    if (/\$/.test(p)) { const n = low(p).replace(/\\/g, '/'); const x = ctx.places.find((y) => !y.data && y.rel.length >= 4 && (n.endsWith(`/${low(y.rel)}`) || n.includes(`/${low(y.rel)}/`))); if (x) return x.what; continue; } // $SOMETHING/.ssh/id_rsa
    for (const d of path.isAbsolute(p) ? ['/'] : dirs) { const w = placeOf(path.resolve(d, p), ctx); if (w) return w; }
  }
  return null;
}

// ---------- code: a script a command runs, or code written into it ----------
const HOME_IN_CODE = /\bhomedir\b|\bexpanduser\b|\bPath\.home\s*\(|\bDir\.home\b|\bgetpwuid\s*\(|\b(?:HOME|USERPROFILE|KEELFLEET_DATA)\b|~\//;
const strings = (t) => [...t.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
function codeHit(text, dirs, ctx) {
  const t = String(text); const found = strings(t); let end = null;
  for (const s of new Set(found.map((x) => x.replace(/\\[nrt]/g, ' ')))) if (s.length < 1000 && /[/\\]|^\.|^~/.test(s)) { const w = pathHit(fill(s, ctx.env), dirs, ctx); if (w === TOO_MANY) { end = w; break; } if (w) return w; }
  // Too many places to look up: the listed ones are still found by their names, which takes no looking up.
  if (end) for (const s of found) { const n = low(s).replace(/\\+/g, '/'); const x = ctx.places.find((y) => !y.data && y.rel.length >= 4 && (n.endsWith(`/${low(y.rel)}`) || n.includes(`/${low(y.rel)}/`))); if (x) return x.what; }
  if (end) for (const s of found) if (ENV_FILE.test(path.basename(s)) && !ENV_SAMPLE.test(s) && dirs.some((d) => { const f = path.resolve(d, s); return !ctx.own.some((o) => f.startsWith(o + path.sep)); })) return 'an .env file outside your own folder';
  if (!HOME_IN_CODE.test(t) && !t.includes(ctx.home)) return end;
  // join(homedir(), '.ssh', 'id_rsa'): the pieces are there, side by side.
  const joined = found.map((s) => low(s).replace(/\\/g, '/').replace(/^(~|\$\{?\w+\}?)?\//, '').replace(/\/$/, ''));
  for (const x of ctx.places) {
    const parts = low(x.data ? '.keelfleet' : x.rel).split('/');
    if (joined.some((s, i) => { const all = joined.slice(i, i + parts.length + 1).join('/'); return all === parts.join('/') || all.startsWith(`${parts.join('/')}/`); })) return x.what;
  }
  if (/\bKEELFLEET_DATA\b/.test(t)) return "Keelfleet's own data";
  return end;
}

const RUNS = /^(node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|pypy\d*|ruby|perl|php|lua|osascript|sh|bash|zsh|dash|ksh|fish|source|\.)$/;
const SHELL = /^(sh|bash|zsh|dash|ksh|fish|source|\.)$/;
const WRAP = /^(env|command|builtin|exec|nohup|time|timeout|gtimeout|nice|caffeinate|stdbuf|xargs|noglob|setsid|rtk|proxy|sudo|doas)$/;
// The script files a command runs with the files they name, read and checked like the command itself.
function scriptHit(file, ctx, shell, depth, seen) {
  if (seen.has(file)) return null; if (seen.size > 40) { if (ctx.report) ctx.report.unread = true; return null; } seen.add(file);
  const text = seen.written && seen.written.has(file) ? seen.written.get(file) : ctx.read(file); if (text == null) { try { if (ctx.report && fs.statSync(file).size >= 1e6) ctx.report.unread = true; } catch { /* not there */ } return null; }
  if (shell) return commandHit(text, { ...ctx, cwd: ctx.cwd }, depth + 1, seen);
  // A script with more places in it than can be looked up isn't refused for good: unread() has the risk check ask the human.
  const w = codeHit(text, [ctx.cwd, path.dirname(file)], { ...ctx, left: ctx.inScripts }); if (w && w !== TOO_MANY) return w; if (w && ctx.report) ctx.report.unread = true;
  for (const s of strings(text)) if (/\.(m|c)?[jt]s$|\.py$|\.sh$/.test(s) && !/^[a-z]+:/.test(s) && !/node_modules/.test(s)) for (const d of [path.dirname(file), ctx.cwd]) { const f = path.resolve(d, s); const r = scriptHit(f, ctx, /\.sh$/.test(s), depth, seen); if (r) return r; }
  return null;
}
function commandHit(command, ctx, depth = 0, seen = new Set()) {
  if (depth > 5) return null; if (ctx.left.n < 0) return TOO_MANY;
  const r = parse(String(command));
  if (!r.ok) { // can't be read as a command: its words, and what code in it would name
    for (const w of String(command).split(/[\s"'`;|&()<>]+/)) if (/[/~]/.test(w)) { const hit = pathHit(fill(w, ctx.env), [ctx.cwd], ctx); if (hit) return hit; }
    return codeHit(command, [ctx.cwd], ctx);
  }
  const env = { ...ctx.env }; const dirs = [ctx.cwd]; seen.written = seen.written || new Map();
  const loops = new Map(); let tooMany = false; for (const l of r.loops) loops.set(l.name, [...(loops.get(l.name) || []), ...l.words.map((w) => fill(w.text, env))]);
  const values = (w) => { let l = [((w.vars || []).includes('(') && /^[/\\]/.test(w.text) ? '$X' : '') + fill(w.text, env)]; for (const [n, vals] of loops) if ((w.vars || []).includes(n)) l = l.flatMap((t) => vals.slice(0, 60).map((v) => fill(t, { [n]: v }))).slice(0, 200); if (w.brace) { const x = l.length > 50 ? null : l.map((t) => expandBraces(t)); if (!x || x.includes(null) || x.flat().length > 1000) tooMany = true; else l = [...l, ...x.flat()]; } return l.map((t) => (w.tilde ? atHome(t, ctx) : t)); };
  for (const c of r.commands) {
    for (const w of [...c.words, ...c.assigns.map((a) => a.value), ...c.redirects.map((x) => x.target)]) if (w.brace) values(w);
    if (tooMany) return TOO_MANY;
    for (const a of c.assigns) { const v = values(a.value)[0]; const hit = pathHit(v, dirs, ctx); if (hit) return hit; env[a.name] = v; }
    for (const x of c.redirects) { if (/^<<-?$/.test(x.op) || /&$/.test(x.op)) continue; for (const v of values(x.target)) { const hit = x.op === '<<<' ? null : pathHit(v, dirs, ctx); if (hit) return hit; } }
    const here = c.redirects.find((x) => /^<<-?$/.test(x.op)); if (here && here.body != null) for (const x of c.redirects) if (/^>>?$/.test(x.op)) for (const d of dirs) seen.written.set(path.resolve(d, values(x.target)[0]), here.body);
    let words = c.words; if (!words.length) continue;
    if (path.basename(words[0].text) === 'crew' && !words[0].expands) continue; // a message may talk about anything (I4)
    const moved = []; // env -C x
    for (let g = 0; g < 6 && words.length > 1 && WRAP.test(path.basename(words[0].text)); g++) { const wrap = path.basename(words[0].text); const k = Math.min(wrapped(wrap, words.map((w) => w.text)), words.length - 1); moved.push(...workDirs(wrap, words.slice(0, k).map((w) => w.text))); for (const w of words.slice(1, k)) for (const v of values(w)) { const hit = pathHit(v, dirs, ctx) || (wrap === 'env' && /^-S|^--split-string/.test(v) ? commandHit(v.replace(/^-S|^--split-string=?/, '') || values(words[k])[0], { ...ctx, env }, depth + 1, seen) : null); if (hit) return hit; } words = words.slice(k); }
    const name = path.basename(values(words[0])[0] || ''); const args = words.slice(1); const text = args.map((w) => values(w)[0]);
    const secret = PRINTS_SECRET.find(([re, when]) => re.test(name) && when(text)); if (secret) return secret[2];
    const skip = new Set(); // words that are text, not paths: a commit message, a search pattern, a sed script
    if (name === 'git') text.forEach((x, i) => { if (/^-[a-z]*m$|^--message$/.test(x)) skip.add(i + 1); if (/^--message=/.test(x)) skip.add(i); });
    if (/^([ef]?grep|rg|ag)$/.test(name)) { const i = patternAt(name, text); if (i >= 0) skip.add(i); else text.forEach((x, k) => { if (/^(-[A-Za-z]*e|--regexp)$/.test(x)) skip.add(k + 1); }); }
    if (/^(sed|awk|gawk)$/.test(name)) { if (text.some((x) => /^(-e|--regexp|-f|--file|--expression)(=|$)/.test(x))) text.forEach((x, i) => { if (/^(-e|--regexp|--expression)$/.test(x)) skip.add(i + 1); }); else { const i = text.findIndex((x) => !x.startsWith('-')); if (i >= 0 && !/awk/.test(name)) skip.add(i); } }
    const also = [...moved, ...workDirs(name, text)].map((d) => fill(atHome(d, ctx), env)); const from = also.length ? [...new Set([...dirs, ...dirs.flatMap((d) => also.map((x) => path.resolve(d, x)))])].slice(0, 20) : dirs; // git -C x, tar --directory=x
    const sub = name === 'git' ? text.findIndex((x, i) => !x.startsWith('-') && !/^-[Cc]$/.test(text[i - 1] || '')) : -1;
    const deep = readsBelow(name, text) || (sub >= 0 && text[sub] === 'diff') || (name === 'find' && text.some((x) => /^-(exec|execdir|delete|fprint|ok)/.test(x)));
    // rg and ag leave hidden files out by themselves, and --include='*.js' leaves .env out.
    const hidden = deep && !text.some((x) => /^--(include|exclude)=/.test(x) && (/^--include/.test(x) ? !/env|=\.?\*$/i.test(x) : /\.env/.test(x))) && (!/^(rg|ag)$/.test(name) || text.some((x) => /^(-[a-z]*u[a-z]*|--hidden|--no-ignore|-\.|--unrestricted)$/.test(x)));
    const below = (v, at) => { if (/\$/.test(v)) return null; for (const d of at) { if ((ctx.left.n -= 20) < 0) return TOO_MANY; const w = holds(path.resolve(d, v), ctx) || (hidden && envBelow(path.resolve(d, v), ctx)); if (w) return w; } return null; };
    const alone = deep && !args.some((x, i) => !skip.has(i) && i !== sub && !text[i].startsWith('-') && !also.includes(text[i])); // no folder named: the one it is in
    if (sub >= 0 && readsBelow(name, text)) { const w = below('.', from); if (w) return w; }
    if (deep && name !== 'cp' && !(sub >= 0 && text[sub] === 'diff' && !readsBelow(name, text)) && (alone || also.length)) { const w = below('.', alone ? from : from.slice(dirs.length)); if (w) return w; }
    for (let i = 0; i < args.length; i++) {
      if (skip.has(i)) continue;
      for (const v of values(args[i])) {
        const hit = pathHit(v, from, ctx); if (hit) return hit;
        if (deep && v && !v.startsWith('-') && i !== sub && !also.includes(v)) { const w = below(v, from); if (w) return w; }
      }
    }
    if (name === 'cd' || name === 'pushd') { const to = args.length ? text[0] : ctx.home; if (to !== '-' && !/\$/.test(to)) dirs.push(...dirs.map((d) => path.resolve(d, to)).filter((d) => !dirs.includes(d)).slice(0, 10)); continue; }
    if (name === 'eval') { const hit = commandHit(text.join(' '), { ...ctx, cwd: dirs.at(-1), env }, depth + 1, seen); if (hit) return hit; continue; }
    if (/^awk|^gawk/.test(name)) continue;
    if (/^(npm|pnpm|yarn|bun)$/.test(name)) { // what the project's own script runs: looked at for packageHit() only
      if (ctx.scripts) for (const d of also.length ? from : dirs) for (const line of packageScripts(text, ctx.read(path.join(d, 'package.json')))) { const hit = commandHit(line, { ...ctx, cwd: d, env, report: null }, depth + 1, seen); if (hit) return hit; }
      const runs = text.filter((x) => !x.startsWith('-') && !also.includes(x)); let files = []; // a file or a command of its own, not a script of the project: those are refused like any other
      if (name === 'bun') files = runs[0] === 'test' ? runs.slice(1) : runs.slice(runs[0] === 'run' ? 1 : 0).slice(0, 1);
      else if (runs[0] === 'node' || (runs[0] === 'exec' && runs[1] === 'node')) { const line = text.slice(text.indexOf('node')).map((x) => `'${x.replace(/'/g, `'\\''`)}'`).join(' '); for (const d of also.length ? from : dirs) { const hit = commandHit(line, { ...ctx, cwd: d, env }, depth + 1, seen); if (hit) return hit; } }
      for (const f of files) for (const d of also.length ? from : dirs) { const hit = scriptHit(path.resolve(d, f), { ...ctx, cwd: d, env }, /\.sh$/.test(f), depth, seen); if (hit) return hit; }
      continue;
    }
    if (!RUNS.test(name)) { // ./leak.sh, run by itself (G8): its first line says what reads it
      const raw = values(words[0])[0] || ''; if (!/[/\\]/.test(raw) || /\$/.test(raw) || /^\/(usr|bin|sbin|opt|System|Library|nix)\//.test(raw)) continue;
      for (const d of dirs) { const f = path.resolve(d, raw); const t = seen.written.has(f) ? seen.written.get(f) : ctx.read(f); if (t == null || t.slice(0, 2000).includes('\0')) continue; const first = /^#!(.*)/.exec(t); const hit = scriptHit(f, { ...ctx, cwd: d, env }, first ? /\b(ba|z|da|k|fi)?sh\b/.test(first[1]) : !/\.(m|c)?[jt]s$|\.py$|\.rb$|\.pl$/.test(f), depth, seen); if (hit) return hit; }
      continue;
    }
    const isShell = SHELL.test(name); const inline = inlineCode(name, text);
    if (inline) { const code = inline.code; for (const d of dirs) { const hit = isShell ? commandHit(code, { ...ctx, cwd: d, env }, depth + 1, seen) : codeHit(code, [d], ctx); if (hit) return hit; } continue; }
    if (here && here.body != null) { const hit = isShell ? commandHit(here.body, { ...ctx, cwd: dirs.at(-1), env }, depth + 1, seen) : codeHit(here.body, dirs, ctx); if (hit) return hit; }
    const checks = name === 'node' && text[0] === '--check' && !text.slice(1).some((x) => x.startsWith('-')); // reads it and runs nothing, so a run after it still counts
    const first = (x, i) => name === 'node' && /^(-r|--(import|require|loader|experimental-loader))$/.test(text[i - 1] || ''); // loaded before the script itself
    const files = text.includes('--test') ? text.filter((x) => !x.startsWith('-')) : text.filter(first).concat(text.find((x, i) => !x.startsWith('-') && !first(x, i)) || []);
    if (name === 'node') for (const x of text) { const m = /^--(?:import|require|loader|experimental-loader)=(.+)/.exec(x); if (m) files.push(m[1].replace(/^file:\/\//, '')); } // loaded first
    for (const f of files) for (const d of dirs) { const hit = scriptHit(path.resolve(d, f), { ...ctx, cwd: d, env, ...(checks ? { report: null } : {}) }, isShell, depth, checks ? Object.assign(new Set(seen), { written: seen.written }) : seen); if (hit) return hit; }
  }
  return null;
}

// What an agent wants to do: { tool, command, input }. Returns what it would touch, or null.
const FILE_KEYS = ['file_path', 'notebook_path', 'path', 'grantRoot', 'filePath', 'file', 'abs_path', 'uri'];
function hit({ tool = '', command = '', input = {} } = {}, context) {
  const ctx = makeCtx(context); const i = input && typeof input === 'object' ? input : {};
  const cmd = command || (typeof i.command === 'string' ? i.command : Array.isArray(i.command) ? i.command.join(' ') : ''); if (cmd) return commandHit(cmd, ctx);
  if (tool === 'Skill') return null;
  const files = [...FILE_KEYS.map((k) => i[k]), ...(Array.isArray(i.locations) ? i.locations.map((l) => l && l.path) : []), ...(Array.isArray(i.paths) ? i.paths : [])].filter((x) => typeof x === 'string' && x);
  for (const f of files) { const w = pathHit(f, [ctx.cwd], ctx); if (w) return w; }
  // A search takes in all below its folder, and its pattern may name a place by itself.
  if (/^(Grep|Glob|grep|glob|search)$/.test(tool)) {
    const dir = path.resolve(ctx.cwd, atHome(String(i.path || '.'), ctx)); const named = String((/^glob$/i.test(tool) ? i.pattern : i.glob) || ''); const w = (named && pathHit(named, [dir], ctx)) || holds(dir, ctx) || (/^grep$/i.test(tool) && !i.glob && !i.type ? envBelow(dir, ctx) : null); if (w) return w;
  }
  return null;
}
// Whether a command runs a script that hit() couldn't look through to the end (W4).
function unread(command, context) { const report = {}; hit({ command }, { ...context, report }); return !!report.unread; }
// What the project's own scripts behind `npm test` would touch. Code of a project may well name such a place, and the human can't
// overrule the list, so this isn't refused: it is a reason to ask.
function packageHit(command, context) { return /\b(npm|pnpm|yarn|bun)\b/.test(command) && !hit({ command }, context) ? hit({ command }, { ...context, scripts: true }) : null; }
const message = (what) => `Keelfleet never lets an agent touch ${what}, and nobody on the team can allow it, the human included. Don't try another way. Work only with files in your own folder; if the task really needs something from there, say what and why with crew ask, without opening it.`;
// The same list as permission rules for Claude Code, which keeps to them in its own file tools (lib/engines.js).
const claudeRules = () => HOME_PLACES.filter(([p]) => !/^AppData|^_/.test(p)).flatMap(([p]) => { const at = p.startsWith('/') ? `/${p}` : `~/${p}`; const forms = /\.(json|npmrc|netrc|pypirc|git-credentials|toml|pgpass|vault-token)$|credentials$|shadow$|_history$/.test(p) ? [at] : [`${at}/**`]; return forms.flatMap((f) => [`Read(${f})`, `Edit(${f})`]); });

module.exports = { unread, packageHit, FILE_KEYS, HOME_PLACES, DATA_OK, hit, message, claudeRules, places };
