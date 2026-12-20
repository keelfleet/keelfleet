// Are there secrets in what a branch would bring in? (K4) Asked before Keelfleet merges or pushes it. Every commit counts,
// not just the last state: a key that was added and removed again stays in the history. The built-in patterns (lib/mask.js)
// always look; gitleaks looks too when it is installed. It reads only: nothing of the branch is run or checked out.
const path = require('path');
const fs = require('fs');
const { find } = require('./mask');
const { ask, now, later, REAL_HISTORY } = require('./git');
const { scrub } = require('./agentenv');

// Commit messages (git log -z --format=%H%n%B) count as a file of their own.
const messages = (out) => out.split('\0').flatMap((x) => { const [commit, ...lines] = x.replace(/^\n/, '').split('\n'); return lines.map((text, i) => ({ commit, file: 'commit message', line: i + 1, text })).filter((l) => l.text); });
// The lines a `git log -p` or `git diff` adds: [{ commit, file, line, text }].
function added(patch, commit = '') {
  const out = []; let file = null; let n = 0; let message = false; let hunk = false;
  for (const l of patch.split('\n')) {
    const c = /^\x01commit ([0-9a-f]{7,64})$/.exec(l); if (c) { commit = c[1]; file = null; hunk = false; message = true; n = 0; continue; }
    if (/^diff --git /.test(l)) { message = false; hunk = false; file = null; continue; }
    if (message) { n++; if (l) out.push({ commit, file: 'commit message', line: n, text: l }); continue; }
    if (!hunk && l.startsWith('+++ ')) { file = l.slice(4).replace(/^"?b\//, '').replace(/"?\t?$/, ''); continue; }
    const h = /^@@ -\S+ \+(\d+)/.exec(l); if (h) { hunk = true; n = Number(h[1]) - 1; continue; }
    if (hunk && file && l.startsWith('+')) { n++; out.push({ commit, file, line: n, text: l.slice(1) }); }
  }
  return out;
}
function gitleaksBin(env = process.env) {
  const named = env.KEELFLEET_GITLEAKS; if (named && !/^required$/i.test(named)) return /^(off|0|no|false)$/i.test(named) ? null : named;
  for (const d of String(env.PATH || '').split(path.delimiter)) for (const n of ['gitleaks', 'gitleaks.exe']) { try { const f = path.join(d, n); if (d && fs.statSync(f).isFile()) return f; } catch { /* not here */ } }
  return null;
}
// → { found: [{ commit, file, line, id, what }], by: ['built-in', 'gitleaks'], error }. error: the scan itself didn't work.
function* scanWork(dir, target, branch, { env = process.env } = {}) {
  const range = `${target}..${branch}`; const opts = ['--no-color', '--no-renames', '--no-ext-diff', '--no-textconv', '--unified=0'];
  // G6: --text, so a file the branch marks as binary or -diff is read too. What a merge commit changed by hand is in no other
  // commit: --remerge-diff shows just that (-m, for an older git, shows more). Messages are read on their own.
  const big = { maxBuffer: 256 * 1024 * 1024 }; const patches = (merges) => ask(dir, ['log', '-p', '--text', merges, '--format=%x01commit %H', ...opts, range, '--'], big);
  let log = yield* patches('--remerge-diff'); if (!log.ok && /unrecognized|invalid|usage/i.test(log.out)) log = yield* patches('-m');
  const diff = yield* ask(dir, ['diff', '--text', ...opts, `${target}...${branch}`, '--'], big); const said = yield* ask(dir, ['log', '-z', '--format=%H%n%an <%ae>, %cn <%ce>%n%B', range, '--'], big);
  const many = yield* ask(dir, ['rev-list', '--min-parents=3', '--parents', range, '--']); // merges of several branches at once: git log shows nothing for them
  const listed = (merges) => ask(dir, ['log', merges, '-z', '--name-only', '--no-renames', '--diff-filter=d', '--format=%x01%H', '--no-color', '--no-ext-diff', range, '--'], big);
  let paths = yield* listed('--remerge-diff'); if (!paths.ok && /unrecognized|invalid|usage/i.test(paths.out)) paths = yield* listed('-m');
  if (!log.ok || !diff.ok || !said.ok || !many.ok || !paths.ok) return { found: [], by: [], error: 'the branch is too large to read, or git failed' };
  const tip = (yield* ask(dir, ['rev-parse', branch])).out.trim(); const found = []; const seen = new Set();
  const ignored = yield* ask(dir, ['show', `${target}:.gitleaksignore`]); const skip = new Set(ignored.ok ? ignored.out.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')) : []);
  const take = (x) => { const spot = `${x.file}:${x.id}:${x.line}`; if (skip.has(`${x.commit}:${spot}`) || skip.has(spot)) { seen.add(`${x.file}:${x.id}:${x.text || ''}`); return; } const k = `${x.file}:${x.id}:${x.text || x.line}`; if (seen.has(k)) return; seen.add(k); found.push({ commit: x.commit, file: x.file, line: x.line, id: x.id, what: x.what }); };
  const look = (lines) => {
    // Without the zeros, a UTF-16 file reads like any other. A file's name counts as well.
    for (const x of lines) for (const f of find(x.text.replace(/\0/g, ''))) take({ ...x, ...f, text: x.text.trim() });
  };
  // KF-F07: a file's name is in the history as well, also when no line of it is: an empty file, another mode, a new name for an old file.
  const name = (commit, file) => { for (const f of find(file)) take({ commit, ...f, file: 'a file name', line: 1, text: file }); };
  for (const l of paths.out.split('\x01').slice(1)) { const [commit, ...rest] = l.split('\0'); for (const n of rest) if (n.trim()) name(commit, n.replace(/^\n/, '')); }
  look(messages(said.out)); look(added(log.out)); look(added(diff.out, tip));
  for (const l of many.out.split('\n').filter(Boolean)) { // what such a merge has that none of its parents had
    const [c, ...parents] = l.split(' '); let own = null; let files = null;
    for (const p of parents) { const n = yield* ask(dir, ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', p, c, '--'], big); if (!n.ok) return { found: [], by: [], error: 'the branch is too large to read, or git failed' }; const its = new Set(n.out.split('\0').filter(Boolean)); files = files ? files.filter((x) => its.has(x)) : [...its];
      const d = yield* ask(dir, ['diff', '--text', ...opts, p, c, '--'], big); if (!d.ok) return { found: [], by: [], error: 'the branch is too large to read, or git failed' }; const new_ = added(d.out, c); const key = (x) => `${x.file}\0${x.text}`; const here = new Set(new_.map(key)); own = own ? own.filter((x) => here.has(key(x))) : new_; }
    look(own); for (const n of files) name(c, n);
  }
  const by = ['built-in']; const bin = gitleaksBin(env);
  if (!bin && /^required$/i.test(env.KEELFLEET_GITLEAKS || '')) return { found, by, error: 'gitleaks is required (KEELFLEET_GITLEAKS), but it wasn\'t found' };
  if (bin) { // its settings come from the folder the target branch is in, never from the branch that is being checked
    const r = yield [bin, ['git', '--no-banner', '--redact', '--ignore-gitleaks-allow', '--exit-code', '9', '--report-format', 'json', '--report-path', '-', `--log-opts=--text --no-textconv --no-ext-diff --no-show-signature ${range}`, dir], { timeout: 60000, env: { ...scrub(env).env, ...REAL_HISTORY } }];
    let l = null; try { l = JSON.parse(r.out || '[]'); } catch { /* an older version, or it failed */ }
    if (Array.isArray(l) && (r.status === 0 || r.status === 9)) { by.push('gitleaks'); for (const x of l) if (!found.some((y) => y.file === x.File && y.line === x.StartLine)) take({ commit: x.Commit || tip, file: x.File, line: x.StartLine, id: x.RuleID, what: x.Description || x.RuleID }); }
  }
  // S08, G25: half a search is no search: nothing is merged until it works, or until you say that the built-in patterns are enough.
  return { found, by, error: bin && !by.includes('gitleaks') && !found.length ? 'gitleaks is installed but failed or took too long. Update it (version 8.19 or newer), or start Keelfleet with KEELFLEET_GITLEAKS=off to use the built-in patterns only' : null };
}
const scan = (...a) => now(scanWork(...a)); const scanAsync = (...a) => later(scanWork(...a));
// What you and the agent read when a merge is blocked. The secret itself is never in it.
function text(r, { name, target }) {
  if (r.error) return `Not merged: Keelfleet couldn't check ${name}'s branch for secrets (${r.error}).`;
  const l = r.found.slice(0, 5).map((x) => `${/^[aeiou]/i.test(x.what) ? 'an' : 'a'} ${x.what} in ${x.file}, line ${x.line} (commit ${x.commit.slice(0, 8)})`);
  const first = r.found[0];
  return `Not merged: ${name}'s branch has what looks like ${l.join('; ')}${r.found.length > 5 ? ` and ${r.found.length - 5} more` : ''}. Nothing was changed. If it is real, replace it with a new one where it came from, then have ${name} take it out of the branch's history as well: a later commit that deletes it isn't enough. If it is made up, for a test for example, add this line to .gitleaksignore on ${target}: ${first.commit}:${first.file}:${first.id}:${first.line}`;
}
module.exports = { scan, scanAsync, added, text, gitleaksBin };
