// How risky is a command (or another tool call) an agent asks to run? Three answers:
//   safe   every part only reads inside the project, or is routine work in the agent's own folders: its tests, its own
//          scripts (lib/scriptcheck.js), its own files, its own branch → allowed at once (A1, F1)
//   low    ordinary work inside the project → a Lead or the Captain may answer (A4)
//   high   installs, downloads, npx, inline code, deletes, writes outside the project … → the human only (A2)
// Commands are read with a shell parser (lib/shellparse.js). What can't be read is high.
// Pure apart from resolving symlinks (so a link inside the worktree can't hide a path outside it).

const fs = require('fs');
const path = require('path');
const { parse: parseShell } = require('./shellparse');
const { checkScript } = require('./scriptcheck');
const { unread, packageHit } = require('./denylist');
const { readLinked } = require('./plainfile');
const { readsBelow, workDirs, wrapped, inlineCode, patternAt } = require('./cmdwords');

// RTK (lib/rtk.js) runs a command and shortens its output: `rtk git diff` is judged as `git diff`, `rtk read` as `cat`.
const word = (w, text) => ({ ...w, text });
function unwrapRtk(words) {
  if (words.length < 2 || words[0].text !== 'rtk' || words[0].quoted || words[0].expands) return words;
  const sub = words[1].text;
  if (/^(test|err|summary|proxy|bypass)$/.test(sub) && words.length > 2) return words.slice(2);
  if (/^(init|config|trust|untrust|pipeline|telemetry|learn)$/.test(sub)) return [word(words[0], 'sudo'), ...words]; // changes RTK itself, for the whole computer
  return sub === 'read' ? [word(words[1], 'cat'), ...words.slice(2)] : sub.startsWith('-') || /^(gain|discover|session)$/.test(sub) ? words : words.slice(1);
}
function parse(text) {
  const r = parseShell(text);
  return r.ok ? { ...r, commands: r.commands.map((c) => (c.words.length ? { ...c, words: unwrapRtk(c.words) } : c)) } : r;
}

// The real path of a file that may not exist yet: its nearest existing parent is resolved.
function realish(p) {
  let d = path.resolve(p); const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(d), ...tail); } catch { /* not there: go up */ }
    const up = path.dirname(d); if (up === d) return path.join(d, ...tail);
    tail.unshift(path.basename(d)); d = up;
  }
}
const within = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
const insideAny = (p, roots) => { const r = realish(p); return roots.some((x) => within(r, x)); };

const NULL_DEVICES = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/tty', '/dev/stdin']);
const INTERPRETERS = /^(node|nodejs|deno|bun|python[\d.]*|pypy\d*|ruby|perl|php|lua|osascript|sh|bash|zsh|dash|ksh|fish|Rscript|tsx|ts-node)$/;
const SHELLS = /^(sh|bash|zsh|dash|ksh|fish)$/;
// Runs another command with the rest of its arguments: look at that command instead.
const WRAPPERS = new Set(['env', 'command', 'builtin', 'exec', 'nohup', 'time', 'timeout', 'gtimeout', 'nice', 'caffeinate', 'stdbuf', 'xargs', 'noglob', 'setsid']);
const DELETES = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash']);
const NETWORK = new Set(['wget', 'aria2c', 'ssh', 'scp', 'sftp', 'ftp', 'telnet', 'nc', 'ncat', 'netcat', 'rsync', 'gh', 'glab', 'aws', 'gcloud', 'az', 'heroku', 'vercel', 'netlify', 'fly', 'flyctl', 'kubectl', 'terraform']);
const SYSTEM = { sudo: 1, doas: 1, su: 1, crontab: 1, launchctl: 1, systemctl: 1, defaults: 1, chown: 1, diskutil: 1, dd: 1, mkfs: 1, shutdown: 1, reboot: 1, killall: 1, pkill: 1 };
// Package managers: which of their subcommands install, and which fetch and run a package.
const INSTALLERS = {
  npm: { install: /^(i|in|ins|inst|install|ci|clean-install|add|update|up|upgrade|link|ln|rebuild|rb|install-test|it|cit|clean-install-test|install-ci-test|sit|ic|install-clean|isntall\w*|audit|dedupe|un|uninstall|remove|rm|r|prune)$/, run: /^(exec|x|create|init|innit)$/, settings: /^(config|set)$/, net: /^(view|info|show|v|outdated|search|publish|unpublish|login|adduser|deprecate|owner|access|token)$/ },
  pnpm: { install: /^(i|install|add|update|up|upgrade|import|link|rebuild|fetch|remove|rm|uninstall|un|prune)$/, run: /^(dlx|exec|create)$/, settings: /^config$/, net: /^(publish|view|info|outdated|audit)$/ },
  yarn: { install: /^(install|add|up|upgrade|import|link|set|plugin|remove|autoclean)$/, run: /^(dlx|create)$/, settings: /^config$/, net: /^(publish|info|outdated|audit|npm)$/, bare: true },
  bun: { install: /^(i|install|add|update|link|remove|rm|upgrade)$/, run: /^(x|create)$/, net: /^(publish)$/ },
  pip: { install: /^(install|download|wheel|uninstall)$/, settings: /^config$/, net: /^(index|search)$/ },
  deno: { install: /^(add|install|i|cache|upgrade|remove|uninstall|outdated)$/, run: /^(x|create|init)$/, net: /^(publish|deploy)$/ },
  mvn: { install: /^(install|deploy|package|verify|site|.*:.*)$/ }, gradle: { install: /^(build|assemble|publish.*|install.*|dependencies|wrapper|.*--refresh-dependencies)$/ },
  uv: { install: /^(add|sync|pip|lock|tool|python)$/, run: /^(run|x)$/ }, poetry: { install: /^(install|add|update|self)$/ }, pdm: { install: /^(install|add|update)$/ },
  pipx: { install: /^(install|upgrade|inject)$/, run: /^run$/ }, conda: { install: /^(install|create|update|env)$/ }, mamba: { install: /^(install|create|update|env)$/ },
  brew: { install: /^(install|upgrade|update|tap|reinstall|uninstall|remove|rm|cask|bundle|cleanup|autoremove|link|unlink)$/, settings: /^services$/ }, apt: { install: /./ }, 'apt-get': { install: /./ }, yum: { install: /./ }, dnf: { install: /./ }, apk: { install: /./ }, port: { install: /./ },
  gem: { install: /^(i|install|update|push|un|uninstall)$/ }, bundle: { install: /^(install|update|add)$/, bare: true }, composer: { install: /^(i|install|r|require|u|update|upgrade|rm|remove|create-project|global)$/ },
  cargo: { install: /^(install|add|update|fetch)$/, net: /^(publish|login)$/ }, go: { install: /^(get|install|mod)$/, settings: /^env$/ }, corepack: { install: /./ }, rustup: { install: /./ }, nvm: { install: /./ },
  docker: { install: /^(pull|run|build|compose|buildx|create|load|import)$/, net: /^(push|login|search)$/, deletes: /^(rm|rmi|system|volume|image|container|network|builder|stop|kill)$/ },
};
INSTALLERS.podman = INSTALLERS.docker; INSTALLERS.gradlew = INSTALLERS.gradle; INSTALLERS.mvnw = INSTALLERS.mvn; INSTALLERS['docker-compose'] = { install: /./ };
// G5: options in front of a subcommand that take a value (npm --prefix app install). An option that isn't known here makes
// the next few words count as possible subcommands.
const TOOL_VALUE = {
  npm: /^(--prefix|-C|-w|--workspace|--registry|--cache|--userconfig|--loglevel|--tag)$/, pnpm: /^(-C|--dir|--filter|-F|--filter-prod|--reporter|--loglevel)$/, yarn: /^(--cwd|--registry|--cache-folder|--modules-folder)$/, bun: /^(--cwd|--config|-c|--filter)$/,
  pip: /^(--python|--proxy|--log|--cache-dir|--timeout|--retries|--trusted-host|--cert)$/, docker: /^(--context|-c|-H|--host|--config|-l|--log-level)$/, cargo: /^(--config|-C|-Z|--color)$/, go: /^-C$/, uv: /^(--directory|--project|--config-file|--cache-dir)$/, poetry: /^(-C|--directory|-P|--project)$/, gradle: /^(-p|--project-dir|-b|-g|-I|-c)$/, mvn: /^(-f|--file|-pl|-P|-s|-T)$/, deno: /^$/,
};
TOOL_VALUE.podman = TOOL_VALUE.docker; TOOL_VALUE.gradlew = TOOL_VALUE.gradle; TOOL_VALUE.mvnw = TOOL_VALUE.mvn;
function subcommands(tool, args) {
  const value = TOOL_VALUE[tool]; let unknown = false; const out = [];
  for (let i = 0; i < args.length && out.length < 3; i++) {
    const x = args[i];
    if (value && value.test(x)) { i++; continue; }
    if (x.startsWith('-') || x.startsWith('+')) { if (!out.length && !x.includes('=') && !/^(--?(silent|quiet|verbose|version|help|global|yes|[sqvhgyDdn])|-\w{2})$/.test(x)) unknown = true; continue; }
    if (tool === 'yarn' && x === 'workspace' && !out.length) { i++; continue; } // yarn workspace <name> <command>
    if (tool === 'yarn' && x === 'workspaces' && !out.length) { unknown = true; continue; }
    out.push(x); if (!unknown || /^(run|run-script|test|start|t)$/.test(x)) break;
  }
  return out;
}
const RUN_REMOTE = new Set(['npx', 'bunx', 'uvx', 'pnpx']);

// ---------- the read-only allowlist ----------
// Each entry says whether these arguments only read. Paths are checked separately (pathArgs).
const noFlags = (...bad) => (a) => !a.some((x) => bad.some((b) => x === b || x.startsWith(`${b}=`) || (/^-[A-Za-z]$/.test(b) && /^-[A-Za-z]+$/.test(x) && x.includes(b[1]))));
const positional = (a) => a.filter((x) => !x.startsWith('-') || x === '-');
// sed -n '<addresses>p': only printing, quitting, deleting from the output and line numbers.
// 's/a/b/g' without -n or -i changes only what is printed (its w and e flags, which write and run, aren't matched).
const SED_SUBST = /^s\/(?:[^/\\\n]|\\.)*\/(?:[^/\\\n]|\\.)*\/[gIip\d]*$/;
function sedPrints(a) {
  if (a.every((x) => !x.startsWith('-') || /^-[Er]$/.test(x)) && SED_SUBST.test(positional(a)[0] || '')) return true;
  if (!a.some((x) => /^-[nErsu]*n[nErsu]*$/.test(x) || x === '--quiet' || x === '--silent')) return false;
  if (a.some((x) => x.startsWith('-') && !/^-[nErsu]+$/.test(x) && x !== '--quiet' && x !== '--silent')) return false;
  const script = positional(a)[0];
  if (SED_SUBST.test(script || '')) return true;
  const addr = '(?:\\d+|\\$|/(?:[^/\\\\]|\\\\.)*/)';
  return !!script && new RegExp(`^\\s*(?:${addr}(?:\\s*,\\s*[+~]?${addr})?)?\\s*!?\\s*[pqd=]\\s*(?:;\\s*(?:${addr}(?:\\s*,\\s*[+~]?${addr})?)?\\s*!?\\s*[pqd=]\\s*)*;?\\s*$`).test(script);
}
// git subcommands that only read. Options that write a file or run a program are refused.
const GIT_READ = new Set(['grep', 'check-ignore', 'status', 'log', 'show', 'diff', 'rev-parse', 'ls-files', 'ls-tree', 'blame', 'describe', 'merge-base', 'rev-list', 'shortlog', 'cat-file', 'for-each-ref', 'name-rev', 'show-ref', 'diff-tree']);
function gitParts(args) { // git [-C dir] [--no-pager] <sub> …
  const dirs = []; let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C') { dirs.push(args[i + 1] || ''); i += 2; } else if (args[i] === '--no-pager' || args[i] === '-P' || args[i] === '--no-optional-locks') i++; else return { dirs, sub: null, rest: args.slice(i), odd: true };
  }
  return { dirs, sub: args[i] || null, rest: args.slice(i + 1), odd: false };
}
function gitReads(args) {
  const g = gitParts(args); if (g.odd || !g.sub) return false;
  if (g.rest.some((x) => /^--(ou|ext|textc|open|exec)/.test(x) || /^-O/.test(x))) return false; // --output, --ext-diff, --textconv …
  if (readsBelow('git', g.rest)) return false; // G2: looks outside what git keeps
  if (GIT_READ.has(g.sub)) return true;
  if (g.sub === 'branch') return !positional(g.rest).length && g.rest.every((x) => /^(-a|-r|-v|-vv|-avv?|--all|--remotes|--list|--show-current|--verbose|--no-color)$/.test(x));
  if (g.sub === 'worktree' || g.sub === 'stash') return g.rest[0] === 'list' && g.rest.slice(1).every((x) => x === '--porcelain');
  if (g.sub === 'remote') return !g.rest.length || (g.rest.length === 1 && /^(-v|--verbose)$/.test(g.rest[0]));
  return false;
}
const CREW_READ = new Set(['comments', 'team', 'tasks', 'help']);
const FIND_ACTS = /^-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls|files0-from)$/;
const READ_ONLY = {
  cd: (a) => a.length === 1 && !a[0].startsWith('-'), command: (a) => /^-[vV]$/.test(a[0] || ''), // G21
  pwd: () => true, true: () => true, false: () => true, ls: () => true, cat: () => true, head: () => true, wc: noFlags('--files0-from'), stat: () => true, file: noFlags('-C', '--compile', '-f', '--files-from', '-m', '--magic-file'),
  tail: (a) => !a.some((x) => /^-\w*[fF]/.test(x) || /^--(follow|retry)/.test(x)), // following a file never ends
  echo: () => true, printf: (a) => a[0] !== '-v', test: () => true, '[': () => true, basename: () => true, dirname: () => true, realpath: () => true, readlink: () => true,
  grep: () => true, egrep: () => true, fgrep: () => true, rg: noFlags('--pre', '--hostname-bin', '-z', '--search-zip'),
  sort: noFlags('-o', '--output', '--compress-program', '--files0-from', '-T', '--temporary-directory'), uniq: (a) => positional(a).length <= 1, cut: () => true, tr: () => true, nl: () => true, diff: () => true, cmp: () => true, comm: () => true, du: noFlags('--files0-from'),
  tree: noFlags('-o'), find: (a) => !a.some((x) => FIND_ACTS.test(x)), which: () => true, type: () => true,
  // What runs on this computer, and the versions of tools. ps -E and e show other programs' environment, so they don't count.
  lsof: noFlags('-r', '+r', '-k'), ps: (a) => !a.some((x, i) => (/^-/.test(x) ? /E/.test(x) : /[eE]/.test(x) && !/^-([oOpguUt]|-\w+)$/.test(a[i - 1] || ''))), pgrep: () => true, date: (a) => a.every((x, i) => /^[+]|^-[uRIjn]/.test(x) || (/^-(r|v|f)$/.test(a[i - 1] || '') || /^-(r|v|f)$/.test(x)) || /^--(date|iso-8601|utc|rfc-\S+)/.test(x)), uname: () => true, seq: () => true, ':': () => true, exit: () => true,
  node: (a) => a.length === 1 && /^(-v|--version)$/.test(a[0]), npm: (a) => (a.length === 1 && /^(-v|--version)$/.test(a[0])) || (/^(ls|list|ll|pkg)$/.test(a[0] || '') && (a[0] !== 'pkg' || a[1] === 'get') && !a.some((x) => /^(-g|--global|--location|--prefix)/.test(x))),
  set: (a) => a.length > 0 && a.every((x) => /^[-+][euxo]+$|^pipefail$/.test(x)),
  sed: sedPrints, git: gitReads, crew: (a) => CREW_READ.has(a[0]),
};
// The arguments of a read-only command that name files (or may).
function pathArgs(name, a) {
  if (['echo', 'printf', 'pwd', 'true', 'false', 'which', 'type', 'crew', 'tr', 'basename', 'dirname', 'lsof', 'ps', 'pgrep', 'date', 'uname', 'seq', ':', 'exit', 'node', 'npm', 'set', 'command'].includes(name)) return [];
  if (name === 'git') {
    const g = gitParts(a);
    // Revisions (HEAD~3, main..dev) look like relative paths; only ones that leave the folder matter.
    return [...g.dirs, ...positional(g.rest).map((x) => x.replace(/^[^/]*:(?!\/)/, ''))];
  }
  const out = []; let patternSeen = false; const values = [];
  const isGrep = ['grep', 'egrep', 'fgrep', 'rg'].includes(name); const at = isGrep ? patternAt(name, a) : -1; if (isGrep && at < 0) patternSeen = true; // rg --files has none (G7)
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    if (x === '--') { out.push(...a.slice(i + 1).filter((_, k) => !(isGrep && !patternSeen && k === 0))); break; }
    if (x.startsWith('-') && x !== '-') {
      if (isGrep && /^(-e|--regexp)$/.test(x)) { patternSeen = true; i++; continue; }
      if (isGrep && /^(-e.|--regexp=)/.test(x)) { patternSeen = true; continue; }
      if (isGrep && /^(-f|--file)$/.test(x)) patternSeen = true;
      // A value glued to an option (--file=/etc/x, -f/etc/x) counts as a path when it looks like one.
      const v = x.includes('=') ? x.slice(x.indexOf('=') + 1) : /^-[A-Za-z][/~.]/.test(x) ? x.slice(2) : '';
      if (v && /[/~]|^\.\./.test(v) && !/^--(include|exclude|exclude-dir|glob)=/.test(x)) values.push(v);
      continue;
    }
    if (i === at) { patternSeen = true; continue; }
    if (name === 'sed' && !patternSeen) { patternSeen = true; continue; }
    out.push(x);
  }
  return [...out, ...values];
}

// ctx: { cwd (the agent's working folder), roots: folders it may read (worktree, .keelfleet), project (the
// project's folder), scratch, home, env: { NAME: value } for variables Keelfleet set itself }
// W4: what one command may have looked up. Loops, folders and words multiply, and the server waits meanwhile.
const MAX_LOOKUPS = 3000;
const TOO_MUCH = new Error('names more places than can be checked');
const spend = (ctx, n) => { if ((ctx.left.n -= n) < 0) throw TOO_MUCH; return false; };
function makeCtx(ctx) {
  const roots = (ctx.roots || [ctx.cwd]).filter(Boolean).map(realish);
  const project = [...roots, ...(ctx.project ? [realish(ctx.project)] : [])];
  return { home: require('os').homedir(), env: {}, scratch: '', left: { n: MAX_LOOKUPS }, walked: new Map(), ...ctx, roots, project, main: ctx.project ? realish(ctx.project) : null };
}
// A word's value with the variables Keelfleet knows filled in; null when it can't be known.
function valueOf(w, ctx) {
  if (w.brace || (w.text.startsWith('=') && !w.quoted)) return null;
  let t = w.text;
  if (w.expands) {
    if (w.vars.some((v) => !Object.hasOwn(ctx.env, v))) return null;
    t = t.replace(/\$\{(\w+)\}|\$(\w+)/g, (_, a, b) => ctx.env[a || b]);
  }
  if (w.tilde) { if (t === '~' || t.startsWith('~/')) t = ctx.home + t.slice(1); else return null; }
  return t;
}
const globless = (p) => { const i = p.search(/[*?[]/); return i < 0 ? p : p.slice(0, i).replace(/[^/]*$/, '') || '.'; };

const clip = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// The values a command gives its own variables: N=lib; cat $N/a.js, or for f in a b; do cat $f; done. Only plain
// values Keelfleet can read, and only where they are sure to hold. Returns the settings to judge the command with:
// { known: [env], also: [env] } (also: the same with every loop variable empty, as it is outside its loop).
// Variables that decide which programs run, what they load first, or which settings git reads.
const LOADS = /^(PATH|IFS|ENV|BASH_ENV|ZDOTDIR|SHELL|EDITOR|VISUAL|PAGER|BROWSER|PROMPT_COMMAND|LD_\w+|DYLD_\w+|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|PERL5LIB|PERL5OPT|RUBYLIB|RUBYOPT|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|GIT_(?!AUTHOR_|COMMITTER_|TERMINAL_PROMPT|PAGER_IN_USE)\w+|npm_config_\w+|GOFLAGS|GOTOOLCHAIN|RUSTC\w*|RUSTDOC\w*|RUSTFLAGS|CARGO_\w+|CC|CXX|LD|AR|MAKEFLAGS|LESSOPEN|LESSCLOSE|LESSKEY\w*|MANPAGER|MANOPT|SSH_ASKPASS|SUDO_ASKPASS|MAVEN_OPTS|GRADLE_OPTS|JDK_JAVA_OPTIONS|PYTEST_\w+|PIP_\w+|UV_\w+|BUN_\w+|DENO_\w+|PNPM_\w+|YARN_\w+)$/i;
// PAGER=cat and GIT_EDITOR=true run nothing new, and PYTHONPATH=src names a folder of the project's own.
const setting = (w) => { const m = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.text); return m && { name: m[1], value: { ...w, text: m[2] } }; };
function harmlessValue(a, ctx) {
  const v = a.value ? valueOf(a.value, ctx) : null; if (v === null) return false;
  if (/^(GIT_)?(PAGER|EDITOR|SEQUENCE_EDITOR)$|^(MANPAGER|VISUAL)$/.test(a.name)) return /^(cat|true|:|)$/.test(v);
  if (/^CARGO_(TERM_\w+|INCREMENTAL|BUILD_JOBS)$/.test(a.name)) return true;
  if (/^(CC|CXX)$/.test(a.name)) return /^(clang|gcc|cc|g\+\+|clang\+\+|c\+\+)(-\d+)?$/.test(v);
  const flags = { GOFLAGS: /^(-(mod=\w+|count=\d+|race|v|short|trimpath)\s*)+$/, PYTEST_ADDOPTS: /^(-(q+|v+|x|s|rA|-tb=\w+|-maxfail=\d+)\s*)+$/, RUSTFLAGS: /^(-[DWAF]\s*[\w:-]+\s*)+$/, MAKEFLAGS: /^-?[jks]+\d*$/ }; if (Object.hasOwn(flags, a.name)) return flags[a.name].test(v);
  return /^(PYTHONPATH|CARGO_TARGET_DIR)$/.test(a.name) && v.split(':').every((x) => /^[\w.-]+(\/[\w.-]+)*\/?$/.test(x) && !x.split('/').includes('..'));
}
const PLAIN_VALUE = /^[\w.,@%+=:/-]*$/;
const MAX_VARIANTS = 120;
function variants(parsed, ctx) {
  const env = { ...ctx.env }; const names = (n) => parsed.commands.filter((c) => c.assigns.some((x) => x.name === n)).length;
  const free = (n) => /^[A-Za-z_]\w*$/.test(n) && !Object.hasOwn(ctx.env, n) && !Object.hasOwn(process.env, n);
  if (parsed.features.has('function') || parsed.commands.some((c) => c.words[0] && /^(read|mapfile|readarray|declare|typeset|local|export|unset|eval|source|\.|getopts|let)$/.test(c.words[0].text))) return { known: [env], also: [] };
  for (const c of parsed.commands) {
    if (c.words.length || c.depth || !c.plain || c.piped || ![null, ';', '\n'].includes(c.before) || ![';', '\n', '&&'].includes(c.after)) continue;
    for (const a of c.assigns) { const v = free(a.name) && names(a.name) === 1 && !parsed.loops.some((l) => l.name === a.name) ? valueOf(a.value, { ...ctx, env }) : null; if (v !== null && !a.value.glob && PLAIN_VALUE.test(v)) env[a.name] = v; }
  }
  let known = [env]; const empty = { ...env };
  for (const l of parsed.loops) {
    const vals = l.bad || !l.words.length || !free(l.name) || names(l.name) || parsed.loops.filter((x) => x.name === l.name).length > 1 ? null : l.words.map((w) => (w.glob ? null : valueOf(w, { ...ctx, env })));
    if (!vals || vals.some((v) => v === null || !PLAIN_VALUE.test(v)) || known.length * vals.length > MAX_VARIANTS) continue;
    known = known.flatMap((e) => vals.map((v) => ({ ...e, [l.name]: v }))); empty[l.name] = '';
  }
  return { known, also: known.length > 1 || parsed.loops.length ? [empty] : [] };
}

// Files with secrets: never read for an agent without asking, even in the project.
const SECRET_FILE = /(^|\/)(\.env(?!\.example$)[^/]*|\.npmrc|\.netrc|\.pypirc|[^/]*\.(pem|key|p12|pfx|keystore)|id_(rsa|dsa|ecdsa|ed25519)[^/]*|[^/]*(credential|secret)[^/]*)$/i;
// Places in an agent's own folder that decide what programs run: changing them is never routine.
const SETTINGS = /(^|\/)(\.git|\.claude|\.codex|\.gemini|\.opencode|\.husky)(\/|$)|(^|\/)(\.mcp\.json|\.npmrc|\.yarnrc[^/]*|\.envrc)$/iu; // G4: only the human may allow these
const GUARDED = /(^|\/)(\.git|\.claude|\.codex|\.gemini|\.opencode|\.husky|\.vscode|\.idea|node_modules)(\/|$)|(^|\/)(\.mcp\.json|\.npmrc|\.yarnrc[^/]*|\.envrc|\.env[^/]*|\.gitattributes|\.gitmodules)$/iu; // any case: on a Mac .CLAUDE is .claude (G4)
const TEST_RUN = {
  npm: (a) => /^(test|t|tst)$/.test(a[0] || '') || (/^(run|run-script)$/.test(a[0] || '') && /^test(:[\w:-]+)?$/.test(a[1] || '')), pytest: () => true, cargo: (a) => a[0] === 'test', go: (a) => a[0] === 'test' && !a.some((x) => /^-?-(exec|o|toolexec)\b/.test(x)),
};
TEST_RUN.pnpm = TEST_RUN.npm; TEST_RUN.yarn = TEST_RUN.npm;
const NODE_TEST_FLAG = /^(--test|--test-(only|force-exit|concurrency=\d+|timeout=\d+|name-pattern=.*|skip-pattern=.*|reporter=(spec|tap|dot|junit|lcov))|--experimental-(sqlite|test-coverage|strip-types)|--no-warnings|--trace-warnings|--enable-source-maps)$/;

// What the command does when every part of it is harmless, or null when some part isn't (then someone is asked).
// An empty set: it only reads, inside the project (A1). Otherwise what it does in the agent's own folders (F1).
function harmless(parsed, ctx) {
  if (!parsed.ok || !parsed.commands.length || ['background', 'function', 'while'].some((f) => parsed.features.has(f))) return null;
  const does = new Set(); const written = new Map(); // files this command writes itself: their new text, or null
  const home = realish(ctx.cwdRoot || ctx.cwd); const own = [home, ...(ctx.scratch ? [realish(ctx.scratch)] : [])];
  let here = [ctx.cwd]; const seen = [ctx.cwd]; let absolute = false; const loops = parsed.features.has('loop');
  const places = (p) => here.map((d) => path.resolve(d, p));
  // The CLI keeps its folder between commands, so this one may start elsewhere: a relative path that climbs is only
  // certain after a cd to an absolute folder, or when no cd has run yet (ctx.sure). One that stays in the project wherever it starts may still be read.
  const climbs = (p) => !path.isAbsolute(p) && !absolute && !ctx.sure && path.normalize(p).startsWith('..');
  const readable = (raw, name, args) => {
    spend(ctx, here.length);
    const p = globless(raw); const rest = raw.slice(p.length);
    if (rest.includes('..')) return false;
    if (NULL_DEVICES.has(p)) return true;
    if (climbs(p) && !(ctx.main && ctx.roots.every((r) => within(realish(path.resolve(r, p)), ctx.main)))) return false;
    const deep = ['rg', 'find', 'tree'].includes(name) ? false : name === 'git' ? args[0] === 'diff' && places(p).some((x) => !insideAny(x, own)) : readsBelow(name, args); // git diff compares any two folders once one is outside the repository
    if (deep && places(p).some((x) => !insideAny(x, own) && (within(realish(home), realish(x)) || holdsEnv(x, ctx)))) return false; // G2: a folder of someone else's may hold their .env
    return places(p).every((x) => insideAny(x, ctx.roots) || (ctx.main && within(realish(x), ctx.main) && !rest && !SECRET_FILE.test(x) && !within(realish(x), path.join(ctx.main, '.git'))
      && !deep && !['rg', 'find', 'tree'].includes(name)));
  };
  const writable = (w) => {
    spend(ctx, here.length); const v = valueOf(w, ctx); if (v === null || w.glob || v === '') return false;
    if (NULL_DEVICES.has(v)) return true;
    if (climbs(v)) return false;
    if (!places(v).every((x) => { const real = realish(x); const root = own.find((o) => within(real, o)); return root && real !== root && !GUARDED.test(real.slice(root.length)) && !within(real, path.join(root, '.keelfleet')); })) return false;
    does.add('writes its own files'); for (const x of places(v)) written.set(realish(x), null);
    return true;
  };
  const onOwnBranch = (visit) => { if (!ctx.branch || !here.every((d) => realish(d) === home)) return false; const at = branchAt(home); return at === ctx.branch || (!!visit && at === ''); }; // visit: to one commit and back, also from another one

  for (const c of parsed.commands) {
    if (c.before !== '&&') here = [...new Set(seen)]; // an earlier cd may not have happened
    let body = null;
    for (const r of c.redirects) {
      if (/^<<-?$/.test(r.op)) { body = r; continue; }
      if (/&$/.test(r.op) && /^(\d+|-)$/.test(r.target.text)) continue;
      if (r.op.startsWith('<')) { const v = valueOf(r.target, ctx); if (r.op !== '<<<' && (r.op !== '<' || v === null || !readable(v, '<', []))) return null; continue; }
      if (!writable(r.target)) return null;
    }
    if (!c.words.length) { if (c.assigns.some((a) => !/^[A-Za-z_]\w*$/.test(a.name) || Object.hasOwn(ctx.given.env || {}, a.name) || Object.hasOwn(process.env, a.name))) return null; continue; }
    for (const a of c.assigns) { // PORT=0 node x.js
      const v = valueOf(a.value, ctx);
      if (v === null || /^(GIT|NPM|KEELFLEET|LD|DYLD|BASH|PYTHON|PERL|RUBY|SSH)_|^(HOME|SHELL|IFS|PATH|ENV|EDITOR|VISUAL|PAGER|ZDOTDIR|TMPDIR)$|^NODE_(?!ENV$)|^npm_/.test(a.name) || (LOADS.test(a.name) && !harmlessValue(a, ctx)) || (/^[/~]|(^|\/)\.\.(\/|$)/.test(v) && !insideAny(path.resolve(ctx.cwd, v), own))) return null;
    }
    const vals = c.words.map((w) => (w.brace ? null : valueOf(w, ctx)));
    const name = c.words[0].quoted || c.words[0].expands ? null : vals[0]; const args = vals.slice(1);
    if (!name) return null;
    if (['echo', 'printf', 'test', '['].includes(name)) { if (args[0] === '-v' || (name === 'printf' && args[0] === null)) return null; continue; } // prints or compares: its values don't matter
    if (name === 'git') { const g = gitWork(args, c.words.slice(1), ctx); if (g && onOwnBranch(g.visit)) { if (g.paths.some((p) => !readable(p, 'git', []))) return null; does.add(g.does); continue; } }
    // I4: a message to the team is text: what is in it doesn't matter, except a secret the shell would fill in.
    if (name === 'crew') { if (!here.every((d) => insideAny(d, [...own, ...(ctx.main ? [] : ctx.roots)]) || (ctx.main && realish(d) === ctx.main))) return null; if (c.words.some((w) => w.vars.some((v) => v === '{' || /TOKEN|SECRET|PASSW|CREDENTIAL|KEY/i.test(v)))) return null; if (!CREW_READ.has(args[0])) does.add('talks to the team'); continue; }
    if (args.some((v) => v === null)) return null;
    if (Object.hasOwn(READ_ONLY, name) && READ_ONLY[name](args)) {
      const named = pathArgs(name, args); if (!named.length && (['rg', 'find', 'tree'].includes(name) || readsBelow(name, args))) named.push('.'); // without a path: the folder it is in (G2)
      for (const raw of named) if (!readable(raw, name, args)) return null;
      if (name === 'cd') {
        const to = args[0]; if (path.isAbsolute(to)) absolute = true; else if (loops) return null;
        const next = places(to); seen.push(...next);
        here = c.after === '&&' ? next : [...new Set([...here, ...next])]; if (here.length > 32 || seen.length > 200) return null; // every cd doubles where it could be
      }
      // cat > file <<'EOF': the new file's text is known, so a script written and run in one go can be checked.
      if (name === 'cat' && body && body.literal && !args.length) for (const r of c.redirects) if (r.op === '>') { const v = valueOf(r.target, ctx); if (v !== null && !NULL_DEVICES.has(v)) for (const x of places(v)) written.set(realish(x), body.body); }
      continue;
    }
    if (Object.hasOwn(TEST_RUN, name)) {
      let a = args; const at = a.findIndex((x) => /^--prefix(=|$)/.test(x));
      if (at >= 0) { const dir = a[at].includes('=') ? a[at].slice(9) : a[at + 1] || ''; if (!dir || !readable(dir, 'cd', [])) return null; a = a.filter((_, i) => i !== at && !(i === at + 1 && a[at] === '--prefix')); } else if (!here.every((d) => insideAny(d, ctx.roots))) return null;
      if (!TEST_RUN[name](a.filter((x) => !/^(-s|--silent|-q)$/.test(x))) || a.some((x) => /^--(script-shell|globalconfig|userconfig|node-options)/.test(x))) return null;
      does.add("runs the project's tests"); continue;
    }
    if (name === 'node' || SHELLS.test(name)) {
      if (name === 'node' && args.includes('--test')) { if (!args.every((x) => NODE_TEST_FLAG.test(x) || (!x.startsWith('-') && readable(x, 'node', [])))) return null; does.add("runs the project's tests"); continue; }
      const k = args.findIndex((x) => !x.startsWith('-')); const flags = args.slice(0, k < 0 ? args.length : k);
      if (k < 0 || flags.some((x) => !(name === 'node' && (NODE_TEST_FLAG.test(x) || x === '--check')))) return null;
      if (args.slice(k + 1).flatMap((x) => [x.replace(/^-+\w*(?=[/~])/, ''), ...x.split(/[=:,]/).slice(1)]).some((x) => /^[/~]|(^|[/=])\.\.(\/|$)|:\/\//.test(x) && !insideAny(path.resolve(ctx.cwd, x), own))) return null;
      const read = (f) => { const real = realish(f); if (written.has(real)) return written.get(real); try { return readLinked(real); } catch { return null; } };
      for (const f of places(args[k])) {
        if (climbs(args[k]) || !insideAny(f, own)) return null;
        if (flags.includes('--check')) { spend(ctx, 5); continue; } // it only reads it
        spend(ctx, 200); if (name === 'node') { if (!checkScript(realish(f), { read, cwd: home, roots: own, reads: [...own, ...ctx.roots], inside: insideAny, scratch: ctx.scratch, tmpInside: Object.hasOwn(ctx.env, 'TMPDIR') }).ok) return null; continue; }
        const text = read(f); if (text === null || ctx.nested) return null;
        if (assessCommand(text, { ...ctx.given, cwd: home, nested: true, left: ctx.left, walked: ctx.walked }).level !== 'safe') return null;
      }
      does.add('runs its own script'); continue;
    }
    if (['mkdir', 'touch', 'tee', 'cp'].includes(name)) {
      if (args.some((x) => x.startsWith('-') && !/^-([pav]+|R|r)$/.test(x))) return null;
      const pos = c.words.slice(1).filter((w) => !w.text.startsWith('-')); if (!pos.length) return null;
      if (name === 'cp') { if (pos.length < 2 || pos.slice(0, -1).some((w) => !readable(valueOf(w, ctx), 'cp', args) || SECRET_FILE.test(valueOf(w, ctx)))) return null; }
      // Making the scratch folder itself is fine, though it is the root of it.
      if (!(name === 'cp' ? pos.slice(-1) : pos).every((w) => (name === 'mkdir' && ctx.scratch && realish(valueOf(w, ctx)) === realish(ctx.scratch)) || writable(w))) return null;
      if (name === 'mkdir' || name === 'cp') for (const [k] of written) written.set(k, null);
      continue;
    }
    if (name === 'sed' && args.some((x) => /^-i/.test(x))) {
      const rest = c.words.slice(1).filter((w) => !/^-/.test(w.text) && valueOf(w, ctx) !== '');
      if (args.some((x) => x.startsWith('-') && !/^-(i|E|r|n|iE|Ei)$/.test(x)) || rest.length < 2 || !SED_SUBST.test(valueOf(rest[0], ctx)) || !rest.slice(1).every(writable)) return null;
      continue;
    }
    return null;
  }
  return does;
}
// Is there an environment file (or another file with secrets) below this folder? Too many files to look through: yes.
function holdsEnv(dir, ctx) { const k = realish(dir); if (!ctx.walked.has(k)) { spend(ctx, 80); ctx.walked.set(k, envIn(k)); } return ctx.walked.get(k); }
function envIn(dir) {
  const queue = [realish(dir)]; let left = 3000;
  while (queue.length) {
    const d = queue.shift(); let l; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of l) { if (--left < 0) return true; if (e.isDirectory()) { if (!/^(node_modules|\.git)$/.test(e.name)) queue.push(path.join(d, e.name)); } else if (/^\.env(\.|$)/i.test(e.name) && SECRET_FILE.test(e.name)) return true; }
  }
  return false;
}
// The branch a worktree has checked out, read from git's own files; null when it isn't on one.
function branchAt(dir) {
  try {
    let g = path.join(dir, '.git'); if (fs.statSync(g).isFile()) g = path.resolve(dir, readLinked(g).replace(/^gitdir:\s*/, '').trim());
    const at = readLinked(path.join(g, 'HEAD')).trim(); const m = /^ref: refs\/heads\/(.+)$/.exec(at); return m ? m[1] : /^[0-9a-f]{40,64}$/.test(at) ? '' : null; // '': at a commit, on no branch
  } catch { return null; }
}
// git work on the agent's own branch: add, commit, and merging a teammate's branch or the one it started from (F1).
function gitWork(args, words, ctx) {
  if (args[0] === null || args[0].startsWith('-')) return null; // -C and -c: another folder or other settings
  const sub = args[0]; const rest = args.slice(1);
  if (sub === 'add') return rest.length && rest.every((x) => x !== null && (!x.startsWith('-') || /^(-A|-u|--all|--)$/.test(x))) ? { does: 'commits to its own branch', paths: rest.filter((x) => !x.startsWith('-')) } : null;
  if (sub === 'commit') {
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] !== null && /^-[aqs]*m$|^--message$/.test(rest[i])) { if (i + 1 >= rest.length) return null; i++; continue; } // the message may be anything
      if (rest[i] === null ? !/^--message=/.test(words[i + 1].text) : !/^(-[aqsv]+|--quiet|--all|--signoff|--message=.*)$/s.test(rest[i])) return null;
    }
    return { does: 'commits to its own branch', paths: [] };
  }
  if (/^(switch|checkout)$/.test(sub) && ctx.branch) { const r = rest.filter((x) => x !== '-q' && x !== '--quiet'); if (r.length === 2 && r[0] === '--detach' && /^[0-9a-f]{12,64}$/.test(r[1] || '')) return { does: 'looks at one commit in its own folder', paths: [], visit: true }; } // how a reviewer looks at exactly the commit under review
  if (sub === 'switch') return rest.filter((x) => x !== '-q' && x !== '--quiet').join(' ') === ctx.branch ? { does: 'goes back to its own branch', paths: [], visit: true } : null;
  if (sub === 'merge') {
    if (rest.length === 1 && rest[0] === '--abort') return { does: "merges a teammate's branch into its own", paths: [] };
    const from = rest.filter((x) => x === null || !x.startsWith('-')); const flags = rest.filter((x) => x !== null && x.startsWith('-'));
    if (from.length !== 1 || from[0] === null || !flags.every((x) => /^(-q|--quiet|--no-edit|--ff|--no-ff|--ff-only|--stat|--no-stat)$/.test(x))) return null;
    return /^keelfleet\/[\w][\w.-]*$/.test(from[0]) && !from[0].includes('..') || (ctx.baseBranch && from[0] === ctx.baseBranch) ? { does: "merges a teammate's branch into its own", paths: [] } : null;
  }
  return null;
}

// Every reason the command is risky, in words for the card. Empty: it is ordinary work inside the project.
function risks(parsed, ctx) {
  if (!parsed.ok) return [{ kind: 'unreadable', text: `Keelfleet can't read this command (${parsed.error})` }];
  const out = []; const add = (kind, text) => { if (!out.some((r) => r.kind === kind && r.text === text)) out.push({ kind, text }); };
  let here = ctx.cwd; let hereKnown = true;
  const local = (v) => v !== null && (NULL_DEVICES.has(v) || spend(ctx, 1) || insideAny(path.resolve(here, globless(v)), ctx.project));
  // A file this command writes: outside the project (or somewhere unknowable) is the human's call.
  const writes = (w, v) => {
    if (v === null) { if (/^[$`~]|^$/.test(w.text) || w.vars.includes('(')) add('outside-write', `writes to a place Keelfleet can't work out (${clip(w.text) || 'a substitution'})`); return; }
    if (NULL_DEVICES.has(v)) return;
    if (!hereKnown && !path.isAbsolute(v)) return add('outside-write', `writes outside the project, or somewhere Keelfleet can't work out (${clip(v)})`);
    if (!local(v)) add('outside-write', `writes outside the project (${clip(v)})`);
    else if (SETTINGS.test(v) && !/(^|\/)\.git(\/|$)/i.test(v)) add('settings', `changes settings that decide what programs run (${clip(v)})`);
    else if (ctx.main && /(^|\/)\.git(\/|$)/i.test(path.resolve(here, v).slice(ctx.main.length))) add('git-internals', `changes git's own files (${clip(v)})`);
  };
  for (const c of parsed.commands) {
    for (const r of c.redirects) if (/>/.test(r.op) && !(/&$/.test(r.op) && /^(\d+|-)$/.test(r.target.text))) writes(r.target, valueOf(r.target, ctx));
    // Also when env, export or the like sets it.
    const sets = ['env', 'export', 'declare', 'typeset', 'local', 'readonly', 'sudo'].includes(path.basename((c.words[0] || {}).text || '')) ? c.words.slice(1).map(setting).filter(Boolean) : [];
    for (const a of [...c.assigns, ...sets]) if (LOADS.test(a.name) && !harmlessValue(a, ctx)) add('environment', `changes ${a.name}, which decides what programs run`);
    for (const w of [...c.assigns.map((a) => ({ text: `${a.name}=` })), ...(c.words[0] && c.words[0].text !== 'crew' ? c.words : [])]) if (/^(KEELFLEET_(DATA|URL|AGENT|AGENT_TOKEN))(=|$)/.test(w.text)) add('identity', 'changes who Keelfleet thinks it is');
    let words = c.words; let fed = c.piped || c.heredoc || c.redirects.some((r) => r.op.startsWith('<'));
    // Look through wrappers (env X=1 cmd, timeout 5 cmd, xargs cmd).
    for (let g = 0; g < 6 && words.length; g++) {
      const n0 = path.basename(words[0].text);
      if (!WRAPPERS.has(n0)) break;
      if (n0 === 'command' && words[1] && /^-[vV]$/.test(words[1].text)) { words = []; break; } // only looks a program up (G21)
      const k = wrapped(n0, words.map((w) => w.text));
      if (g) for (const a of words.slice(1, k).map(setting)) if (a && LOADS.test(a.name) && !harmlessValue(a, ctx)) add('environment', `changes ${a.name}, which decides what programs run`); // command env X=1
      for (const d of workDirs(n0, words.slice(0, k).map((w) => w.text))) { here = path.resolve(here, d); hereKnown = !/\$/.test(d) && insideAny(here, ctx.project); if (!hereKnown) add('outside-read', `uses files outside the project (${clip(d)})`); } // env -C ../cap crew … (W3)
      if (n0 === 'env' && words.slice(1, k + 1).some((w) => /^(-S|--split-string)/.test(w.text))) add('inline-code', 'runs text as a command (env -S)');
      if (n0 === 'env' && k >= words.length) add('secrets', 'prints every environment variable, secrets included');
      if (n0 === 'xargs') fed = false;
      words = words.slice(k);
    }
    if (!words.length) continue;
    const vals = words.map((w) => valueOf(w, ctx));
    if (vals[0] === null) { add('unreadable', `runs a program chosen by a variable (${clip(words[0].text) || 'a substitution'})`); continue; }
    if (vals[0] === 'crew' && !words[0].expands) { // I4: Keelfleet's own messaging, whatever its text says. From a teammate's folder it would speak for them (W3)
      if (!hereKnown || (!within(realish(here), realish(ctx.cwdRoot || ctx.cwd)) && !(ctx.scratch && within(realish(here), realish(ctx.scratch))) && realish(here) !== ctx.main)) add('identity', "speaks to the team from another folder than its own");
      continue;
    }
    const name = path.basename(vals[0]); const args = vals.slice(1).map((v, i) => (v === null ? words[i + 1].text : v));
    const sub = args.find((x) => !x.startsWith('-')) || '';
    // Braces expand to several words: {/etc/x,a} may name a place outside.
    for (const w of words) if (w.brace && w.text.split(/[{},]/).some((x) => /^[/~]|\.\./.test(x))) add('unreadable', `names files in a way Keelfleet can't check (${clip(w.text)})`);
    // An option that writes a file: --output=/tmp/x.
    for (const x of args) if (/^--(out|output|outfile|output-file|outdir|output-dir|dest|prefix|log-file)=/.test(x) && !local(x.slice(x.indexOf('=') + 1))) add('outside-write', `writes outside the project (${clip(x)})`);
    if (name === 'rg' && args.some((x) => /^--(pre|hostname-bin)\b/.test(x))) add('inline-code', 'a search that runs a program on each file');
    if (name === 'sed') { const m = /(?:^|[;{}\s\d$/])[wW]\s+(\S+)/.exec(sub); if (m && !local(m[1])) add('outside-write', `writes outside the project (${clip(m[1])})`); }

    if (RUN_REMOTE.has(name)) { add('npx', `${name} downloads and runs a package from the internet`); continue; }
    const tool = /^pip[\d.]+$/.test(name) ? 'pip' : name; // pip3.11
    if (Object.hasOwn(INSTALLERS, tool)) {
      const t = INSTALLERS[tool]; const subs = subcommands(tool, args); const is = (re) => re && subs.find((x) => re.test(x));
      let x;
      if (args.length === 1 && /^(--?v(ersion)?|-V|--help|-h|help)$/.test(args[0])) { /* asks for its version or help */ }
      else if ((x = is(t.run))) add('npx', `${name} ${x} downloads and runs a package`);
      else if ((x = is(t.install)) || (t.bare && !subs.length)) add('install', `installs or changes packages (${clip(`${name} ${x || ''}`.trim())})`);
      else if ((x = is(t.net))) add('network', `uses a package registry on the internet (${name} ${x})`);
      else if ((x = is(t.deletes))) add('delete', `stops or removes containers, images or volumes (${clip(`${name} ${args.slice(args.indexOf(x)).join(' ')}`)})`);
      else if ((x = is(t.settings)) && /^(set|edit|delete|unset|rm|start|stop|restart|run|-w|-u)$/.test(x === 'set' ? 'set' : args[args.indexOf(x) + 1] || '')) add('system', `changes settings for your whole computer (${name} ${x})`);
      if (tool === 'go' && subs[0] === 'run' && args.some((y) => /^[\w-]+(\.[\w-]+)+\/|@/.test(y))) add('npx', 'go run downloads and runs a package');
      if (tool === 'deno' && args.some((y) => /^(npm|jsr):/.test(y))) add('npx', 'deno downloads and runs a package');
      if (args.some((x) => x === '-g' || x === '--global')) add('outside-write', 'changes your computer, not just the project (a global install)');
    }
    if (/^python|^pypy/.test(name)) { const k = args.findIndex((x) => /^-[A-Za-z]*m/.test(x)); const mod = k < 0 ? '' : args[k].replace(/^-[A-Za-z]*?m/, '') || args[k + 1] || ''; if (k >= 0 && args.slice(0, k).every((x, i) => x.startsWith('-') || /^-[WX]$/.test(args[i - 1] || '')) && /^(pip|ensurepip|venv|virtualenv|pipx|uv)$/.test(mod)) add('install', `installs packages (${name} -m ${mod})`); }
    if (DELETES.has(name)) { add('delete', `deletes files (${clip([name, ...args].join(' '))})`); for (const x of words.slice(1)) { const v = valueOf(x, ctx); if (v !== null && !v.startsWith('-') && !local(v)) add('outside-write', `outside the project (${clip(v)})`); } continue; }
    if (name === 'find' && args.some((x) => x === '-delete')) add('delete', 'deletes the files it finds');
    if (name === 'find' && args.some((x) => /^-(exec|execdir|ok|okdir)$/.test(x))) {
      const inner = args.slice(args.findIndex((x) => /^-(exec|execdir|ok|okdir)$/.test(x)) + 1).join(' ').replace(/\{\}|\\?[;+]\s*$/g, ' ');
      for (const r of risks(parse(inner), ctx)) add(r.kind, r.text);
    }
    if (INTERPRETERS.test(name)) {
      const code = inlineCode(name, args);
      if (code) add('inline-code', `runs code written into the command (${name} ${clip(args[code.at], 20)})`);
      else if (!sub && fed) add('inline-code', `feeds code into ${name}`);
      else if (args[0] === '-' && fed) add('inline-code', `feeds code into ${name}`);
      if (args.some((x) => /^https?:\/\//.test(x))) add('network', `${name} runs code from the internet`);
    }
    if (name === 'eval') add('inline-code', 'runs text as a command (eval)');
    if (/^(g?awk|mawk|nawk)$/.test(name) && /system\s*\(|\||getline|>/.test(args.find((x, i) => !x.startsWith('-') && !/^-[Fv]$/.test(args[i - 1] || '')) || '')) add('inline-code', 'an awk program that runs commands or writes files');
    if (name === 'curl' || name === 'http' || name === 'https' || name === 'xh') {
      const urls = curlUrls(args);
      const hidden = args.some((x) => /^(-K|--config|-x|--proxy|--connect-to|--resolve|--socks\w*)/.test(x));
      if (hidden || !urls.length || urls.some((u) => !isLoopback(u))) add('network', `uses the internet (${clip([name, ...urls].join(' '))})`);
      words.slice(1).forEach((w, i) => { const prev = args[i - 1]; if (/^(-o|--output|-c|--cookie-jar|-D|--dump-header|--output-dir)$/.test(prev || '')) writes(w, valueOf(w, ctx)); });
      continue;
    }
    if (NETWORK.has(name)) { add('network', `uses the internet (${clip([name, sub].join(' ').trim())})`); continue; }
    if (Object.hasOwn(SYSTEM, name)) add('system', `changes your computer, not just the project (${name})`);
    if (name === 'ps' && !READ_ONLY.ps(args)) add('secrets', "shows other programs' environment, secrets included"); // G11
    if (name === 'printenv' || (/^(export|declare|typeset|set)$/.test(name) && !args.some((x) => !/^[-+]/.test(x)) && (name !== 'set' || !args.length))) add('secrets', 'prints every environment variable, secrets included');
    if (name === 'mktemp') {
      // With a template inside the scratch folder it is fine; without one it goes to the system's temp folder.
      const tmpl = words.slice(1).filter((w) => !w.text.startsWith('-')); const v = tmpl.length ? valueOf(tmpl[tmpl.length - 1], ctx) : null;
      if (args.some((x) => /^-(t|p)|^--tmpdir/.test(x)) || !tmpl.length || v === null || !local(v)) add('outside-write', 'makes a temporary file outside the project (mktemp)');
      continue;
    }
    if (name === 'cd' || name === 'pushd') {
      const v = words[1] ? valueOf(words[1], ctx) : ctx.home;
      if (v === null) hereKnown = false; else { here = path.resolve(here, v); spend(ctx, here.length / 50); hereKnown = insideAny(here, ctx.project); if (!hereKnown) add('outside-read', `uses files outside the project (${clip(`${name} ${v}`)})`); } // G9
      continue;
    }
    if (name === 'git') { gitRisks(args, words.slice(1), { add, writes, ctx, here, local }); continue; }
    if (name === 'sed' && args.some((x) => /^-[A-Za-z]*i|^--in-place/.test(x))) { words.slice(1).filter((w, i) => i > 0 && !w.text.startsWith('-')).slice(0).forEach((w) => { const v = valueOf(w, ctx); if (v === null || /^[/~]|^\.\./.test(v)) writes(w, v); }); continue; }
    if (['cp', 'mv', 'ln', 'install'].includes(name)) {
      const pos = words.slice(1).filter((w) => !w.text.startsWith('-'));
      if (pos.length) writes(pos[pos.length - 1], valueOf(pos[pos.length - 1], ctx));
      if (name !== 'cp') pos.slice(0, -1).forEach((w) => writes(w, valueOf(w, ctx)));
    }
    if (['mkdir', 'touch', 'tee', 'truncate', 'chmod', 'chgrp', 'split', 'unzip', 'mkfifo'].includes(name)) words.slice(1).filter((w) => !w.text.startsWith('-')).forEach((w) => { const v = valueOf(w, ctx); if (v === null || /[/~]|^\.\./.test(v) || !hereKnown) writes(w, v); });
    if (name === 'truncate') add('delete', 'empties files (truncate)');
    if (name === 'tar' && args.some((x, i) => /^(-C|--directory)$/.test(args[i - 1] || '') && !local(x))) add('outside-write', 'unpacks outside the project');
    // Anything else that names a place outside the project: reading there is the human's call too.
    const reads = Object.hasOwn(READ_ONLY, name) ? pathArgs(name, args) : args.map((x) => (x.startsWith('-') && x.includes('=') ? x.slice(x.indexOf('=') + 1) : x)).filter((x) => /^(\/|~\/|\.\.(\/|$))/.test(x));
    for (const p of reads) if (!/^(https?|file):/.test(p) && !/^\$/.test(p) && !NULL_DEVICES.has(p) && path.isAbsolute(path.resolve(here, p)) && !local(p.replace(/^~(?=\/|$)/, ctx.home))) add('outside-read', `uses files outside the project (${clip(p)})`);
    if (vals[0].includes('/') && !local(vals[0]) && !/^\/(usr\/)?(s?bin|local\/bin)\/|^\/opt\/homebrew\/bin\//.test(vals[0])) add('outside-read', `runs a program from outside the project (${clip(vals[0])})`);
  }
  return out;
}
function gitRisks(args, words, { add, writes, ctx, here, local }) {
  let i = 0; let dir = here;
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C') { dir = path.resolve(dir, args[i + 1] || ''); i += 2; continue; }
    if (args[i] === '-c' || args[i].startsWith('--exec-path') || args[i].startsWith('--config-env')) { if (!/^(user\.|core\.pager=(cat|)$|color\.|init\.defaultBranch)/.test(args[i + 1] || '')) add('inline-code', 'changes git settings for one command, which can run programs'); i += 2; continue; }
    if (/^--(git-dir|work-tree)/.test(args[i])) add('git-internals', 'points git at another repository');
    i++;
  }
  const sub = args[i] || ''; const rest = args.slice(i + 1); const pos = rest.filter((x) => !x.startsWith('-'));
  if (!local(dir)) add('outside-read', `uses a git repository outside the project (${clip(dir)})`);
  if (/^(clone|fetch|pull|push|ls-remote|submodule|lfs|send-email|request-pull)$/.test(sub) || (sub === 'remote' && /^(add|set-url|update|rename|remove|rm)$/.test(pos[0] || '')) || (sub === 'archive' && rest.some((x) => x.startsWith('--remote')))) {
    add('network', sub === 'push' ? 'pushes to a remote repository' : `uses a remote repository (git ${sub})`);
    if (sub === 'clone' && pos[1] && !local(pos[1])) add('outside-write', `writes outside the project (${clip(pos[1])})`);
    return;
  }
  if (sub === 'clean' || (sub === 'reset' && rest.includes('--hard')) || (sub === 'branch' && rest.some((x) => /^(-D|-d|--delete)$/.test(x))) || (sub === 'stash' && /^(drop|clear)$/.test(pos[0] || '')) || (sub === 'rm') || (sub === 'worktree' && pos[0] === 'remove') || (sub === 'checkout' && !rest.some((x) => /^(-b|-B|--orphan)$/.test(x)) && (rest.includes('--') || rest.some((x) => /^(-f|--force|-p|--patch|--ours|--theirs)$/.test(x)) || pos.length > 1 || (pos[0] && (pos[0] === '.' || /^:|[*?[]/.test(pos[0]) || fs.existsSync(path.resolve(dir, pos[0])))))) || (sub === 'switch' && rest.some((x) => /^(-f|--force|--discard-changes|-C)$/.test(x))) || (sub === 'checkout' && rest.includes('-B')) || (sub === 'restore' && !rest.includes('--staged')) || (sub === 'tag' && rest.includes('-d')) || /^(filter-branch|gc|prune|reflog)$/.test(sub)) add('delete', `throws work away (git ${clip([sub, ...rest].join(' '))})`);
  if (sub === 'worktree' && pos[0] === 'add') { const w = words[i + 1 + rest.indexOf(pos[1] || '')]; if (w) writes(w, valueOf(w, ctx)); }
  if (sub === 'config' && rest.some((x) => x === '--global' || x === '--system')) add('system', 'changes git settings for your whole computer');
  else if (sub === 'config' && (rest.some((x) => /^(-e|--edit|--unset(-all)?|--(remove|rename)-section)$/.test(x)) || pos[0] === 'edit')) add('git-internals', 'changes the repository\'s git settings');
  else if (sub === 'config' && pos.length > 1 && !/^user\./.test(pos[0])) add('git-internals', `changes the repository's git settings (${clip(pos[0])})`);
  if (!ctx.sharedFolder && /^(switch|checkout)$/.test(sub) && pos.length === 1 && !rest.some((x) => /^(-b|-B|-c|-C|--create|--force-create|--orphan)$/.test(x)) && (pos[0] === ctx.baseBranch || /^(main|master)$/.test(pos[0])) && pos[0] !== ctx.branch) add('main-branch', `works on the project's own branch (git ${sub} ${clip(pos[0])})`); // G24
  if (sub === 'update-ref' || sub === 'symbolic-ref' && pos.length > 1) add('main-branch', 'moves a branch by hand');
  if (sub === 'branch' && rest.some((x) => /^(-f|--force|-M|-m)$/.test(x))) add('main-branch', 'moves or renames a branch');
  // The main folder has the project's own branch checked out: only the human merges there (A18).
  if (ctx.main && ctx.roots.length && !ctx.sharedFolder && within(realish(dir), ctx.main) && !ctx.roots.some((r) => within(realish(dir), r)) && /^(merge|commit|rebase|cherry-pick|revert|reset|checkout|switch|am|apply)$/.test(sub)) add('main-branch', `changes the project's main folder (git ${sub})`);
}
const CURL_VALUE = /^(-X|--request|-H|--header|-d|--data\S*|-o|--output|-u|--user|-m|--max-time|-w|--write-out|-A|--user-agent|-F|--form|-b|--cookie|-c|--cookie-jar|-D|--dump-header|-e|--referer|-T|--upload-file|--connect-timeout|--retry|--retry-delay|--retry-max-time|-K|--config|-x|--proxy|--output-dir|--json|-r|--range|--url-query)$/;
function curlUrls(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url') { out.push(args[++i] || ''); continue; }
    if (args[i].startsWith('--url=')) { out.push(args[i].slice(6)); continue; }
    if (CURL_VALUE.test(args[i])) { i++; continue; }
    if (!args[i].startsWith('-') && !/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(args[i])) out.push(args[i]);
  }
  return out;
}
function isLoopback(u) {
  const s = /^[a-z][a-z0-9+.-]*:\/\//i.test(u) ? u : `http://${u.startsWith(':') ? `localhost${u}` : u}`;
  try { const h = new URL(s.replace(/\$\{?\w+\}?/g, '1')).hostname; return /^(https?|ws):/.test(s) && (h === 'localhost' || h === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '0.0.0.0'); } catch { return false; }
}

// A command that waits by sleeping in a loop, or one long sleep: polling (A11).
function polls(parsed) {
  if (!parsed.ok) return false;
  const secs = (w) => { const m = /^([\d.]+)([smhd]?)$/.exec(w ? w.text : ''); return m ? Number(m[1]) * { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]] : 0; };
  const sleeps = parsed.commands.filter((c) => c.words[0] && path.basename(c.words[0].text) === 'sleep');
  if (parsed.commands.some((c) => c.words[0] && path.basename(c.words[0].text) === 'watch')) return true;
  return sleeps.length > 0 && (parsed.features.has('loop') || sleeps.reduce((n, c) => n + c.words.slice(1).reduce((x, w) => x + secs(w), 0), 0) >= 60);
}

// { level: 'safe' | 'low' | 'high', reasons: [text], kinds: [kind], polls }, and for a safe one
// reads: it only reads or talks to the team; talk: it is nothing but messages to the team.
function assessCommand(command, context) {
  try { return assessAll(command, context); } catch (e) { if (e !== TOO_MUCH || (context && context.nested)) throw e; return { level: 'high', reasons: ['names more places than Keelfleet can check at once: split it into smaller commands'], kinds: ['unreadable'], polls: false }; }
}
const RUNS_FILES = /\b(node|deno|bun|tsx|ts-node|python[\d.]*|pypy\d*|ruby|perl|php|lua|osascript|sh|bash|zsh|dash|ksh|fish|source)\b|(^|[\s;&|(])\.{0,2}\//;
function assessAll(command, context) {
  const base = { ...makeCtx(context), given: context };
  const parsed = parse(command);
  const v = parsed.ok ? variants(parsed, base) : { known: [base.env], also: [] };
  const size = parsed.ok ? parsed.commands.reduce((n, c) => n + c.words.length + 1, 0) * (v.known.length + v.also.length) : 0; spend(base, size / 20);
  const r = []; const add = (list) => { for (const x of list) if (!r.some((y) => y.kind === x.kind && y.text === x.text)) r.push(x); };
  for (const env of v.known) add(risks(parsed, { ...base, env }));
  for (const env of v.also) add(risks(parsed, { ...base, env }).filter((x) => x.kind === 'outside-write'));
  const waits = polls(parsed); const talk = parsed.ok && parsed.commands.length > 0 && parsed.commands.every((c) => c.words[0] && c.words[0].text === 'crew' && !c.words[0].expands) && !parsed.features.has('function');
  if (r.length) return { level: 'high', reasons: r.slice(0, 6).map((x) => x.text), kinds: r.map((x) => x.kind), polls: waits };
  const behind = parsed.ok && packageHit(command, { own: base.roots, cwd: base.cwd, home: base.home, env: base.env }); if (behind) return { level: 'high', reasons: [`runs a script of the project that names ${behind}`], kinds: ['secrets'], polls: waits };
  if (parsed.ok && RUNS_FILES.test(command) && unread(command, { own: base.roots, cwd: base.cwd, home: base.home, env: base.env })) return { level: 'high', reasons: ['runs a script that names more places than Keelfleet can check'], kinds: ['unreadable'], polls: waits };
  if (!waits) {
    const does = new Set(); const all = [...v.known, ...v.also].every((env) => { const d = harmless(parsed, { ...base, env }); if (d) d.forEach((x) => does.add(x)); return d; });
    if (all) return { level: 'safe', reasons: does.size ? [...does] : ['only reads, inside the project'], kinds: [], polls: false, reads: [...does].every((d) => d === 'talks to the team'), talk };
  }
  return { level: 'low', reasons: ['ordinary work inside the project'], kinds: [], polls: waits };
}

// Any tool call an agent asks permission for. tool: the engine's tool name; input: its arguments.
function assess({ tool, command, input = {} }, context) {
  if (command) return assessCommand(command, context);
  const ctx = makeCtx(context); const i = input || {};
  const high = (kind, text) => ({ level: 'high', reasons: [text], kinds: [kind], polls: false });
  const file = i.file_path || i.notebook_path || i.grantRoot || i.path || '';
  const out = file && !insideAny(path.resolve(ctx.cwd, String(file)), ctx.project);
  if (['Bash', 'command', 'shell', 'execute'].includes(tool)) return high('unreadable', "Keelfleet can't see the command");
  if (/^(Edit|Write|MultiEdit|NotebookEdit|edit|delete|move)$/.test(tool)) {
    if (tool === 'delete') return high('delete', `deletes files (${clip(String(file))})`);
    if (!out && file && SETTINGS.test(path.relative(path.resolve(ctx.cwdRoot || ctx.cwd), path.resolve(ctx.cwd, String(file))))) return high('settings', `changes settings that decide what programs run (${clip(String(file))})`); // G4
    return out ? high('outside-write', `writes outside the project (${clip(String(file))})`) : { level: 'low', reasons: ['edits files inside the project'], kinds: [], polls: false };
  }
  if (/^(WebFetch|fetch)$/.test(tool)) return high('network', `downloads from the internet (${clip(String(i.url || ''))})`);
  if (/^mcp__/.test(tool)) return high('network', 'uses a connected service outside Keelfleet');
  if (out) return high('outside-read', `uses files outside the project (${clip(String(file))})`);
  return { level: 'low', reasons: ['ordinary work inside the project'], kinds: [], polls: false };
}

// A terminal prompt gives only what is on the screen (it may be wrapped or cut), so nothing is ever safe here.
// The command is judged when it can be found; words that name a risk count wherever they stand.
const SCREEN_RISK = [
  ['npx', /\b(npx|bunx|uvx|pnpm dlx|yarn dlx|npm exec)\b/, 'downloads and runs a package from the internet'],
  ['install', /\b(npm (?:i|ci|install|add)|pnpm (?:i|install|add)|yarn (?:install|add)|pip3? install|brew install|cargo install|gem install|go (?:get|install)|apt(?:-get)? install)\b/, 'installs packages'],
  ['network', /\b(curl|wget|ssh|scp|git (?:clone|fetch|pull|push))\b(?![^\n]*(?:localhost|127\.0\.0\.1))/, 'uses the internet'],
  ['inline-code', /\b(?:node|bun|ruby|perl|php) -[eEpr]\b|\b(?:python3?|sh|bash|zsh) -l?c\b|\b(?:python3?|node|sh|bash)\b[^\n]*<<|\|\s*(?:sh|bash|zsh|node|python3?)\b/, 'runs code written into the command'],
  ['delete', /\brm\s+-|\brmdir\b|\bgit (?:clean|reset --hard|branch -D)\b|\bfind\b[^\n]*-delete\b/, 'deletes files'],
  ['outside-write', /\bmktemp\b|(?:^|[\s'"=])(?:\/private)?\/(?:tmp|var\/folders)\//, 'uses a temporary folder outside the project'],
  ['system', /\bsudo\b/, 'changes your computer, not just the project'],
];
function assessScreen(question, context) {
  const text = String(question || '').replace(/ ⏎ /g, '\n');
  const hits = SCREEN_RISK.filter(([, re]) => re.test(text));
  // "/tmp/…" inside the project's own folders doesn't count (a project may live there).
  const roots = [...(context && context.roots || []), context && context.project].filter(Boolean);
  const real = hits.filter(([k]) => k !== 'outside-write' || /\bmktemp\b/.test(text) || !roots.some((r) => text.includes(r)));
  if (real.length) return { level: 'high', reasons: real.map((h) => h[2]), kinds: real.map((h) => h[0]), polls: false };
  return { level: 'low', reasons: ['an ordinary request'], kinds: [], polls: false };
}

module.exports = { assess, assessCommand, assessScreen, realish, insideAny, polls: (c) => polls(parse(c)) };
