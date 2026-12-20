// Skills per role (docs/design-role-skills.md): what a skill is, where it is kept, who gets it, and the copies agents
// read. A skill is { name, files: [{ path, data }] } with data in base64; its version is a hash of exactly those files.
//   <data>/skills/skills.json            the global library; <data>/skills/<skill>/ has a readable copy of each
//   <data>/skill-projects/<id>.json      a project's library; <project>/.keelfleet/skills/ has a copy to read
//   <data>/skill-versions/<hash>.json    every version ever approved or saved. Agents get their copies from here, so
//                                        changing a file in a library folder changes nothing for them.
//   <data>/skill-holding/<id>.json       waiting for the human, as data: never a file an agent or a shell can run
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const SECRETS = require('./secrets');
const { scan, shown } = require('./skillscan');
const { diff } = require('./linediff');
const { mask } = require('./mask');
const { straight } = require('./plainfile');

const MAX_FILES = 100; const MAX_BYTES = 1024 * 1024; const MAX_SKILL_MD = 200 * 1024;
const ALWAYS_ON_LIMIT = 300; // tokens of names and descriptions per agent
const BRIEF_CHARS = 9000; const BRIEF_SKILLS = 2;
const MARK = '.keelfleet-skill.json';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const tokens = (text) => Math.ceil(String(text).length / 4);
const readJson = (f, or) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return or; } };

// ---------- the format (agentskills.io) ----------
function nameError(n) {
  const s = String(n || '');
  if (!s) return 'A skill needs a name.';
  return s.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s) ? null : `"${s.slice(0, 80)}" can't be a skill's name: use lowercase letters, numbers and single hyphens, at most 64.`;
}
// The part of YAML skills use: top-level keys with a plain, quoted or block (> or |) value.
function parse(text) {
  const t = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(t); if (!m) return { meta: {}, body: t, error: 'SKILL.md must start with a block between two --- lines that has a name and a description.' };
  const meta = {}; const lines = m[1].split('\n');
  for (let i = 0; i < lines.length; i++) {
    const k = /^([A-Za-z][\w-]*)[ \t]*:[ \t]*(.*)$/.exec(lines[i]); if (!k) continue;
    let v = k[2].trim(); const more = []; while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || (!lines[i + 1].trim() && /^[>|]/.test(v)))) more.push(lines[++i].trim());
    if (/^[>|][+-]?$/.test(v)) v = more.join(v[0] === '|' ? '\n' : ' ').trim();
    else if (/^"(?:[^"\\]|\\.)*"$/.test(v)) { try { v = JSON.parse(v); } catch { v = v.slice(1, -1); } } else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
    else { v = v.replace(/\s+#.*$/, ''); if (more.length) v = [v, ...more].filter(Boolean).join(' '); }
    if (!(k[1] in meta)) meta[k[1]] = v;
  }
  return { meta, body: t.slice(m[0].length) };
}
const textOf = (f) => { const b = Buffer.from(f.data, 'base64'); if (b.includes(0)) return null; const s = b.toString('utf8'); return Buffer.from(s, 'utf8').equals(b) ? s : null; };
const fileOf = (p, text) => ({ path: p, data: Buffer.from(text).toString('base64') });
const mdOf = (files) => { const f = files.find((x) => x.path === 'SKILL.md'); return f ? textOf(f) : null; };
const versionOf = (files) => sha(JSON.stringify([...files].sort((a, b) => (a.path < b.path ? -1 : 1)).map((f) => [f.path, sha(Buffer.from(f.data, 'base64'))])));
const badPath = (p) => !p || p.length > 200 || path.posix.isAbsolute(p) || /[\\\0\x01-\x1f]/.test(p) || p.split('/').some((x) => !x || x === '.' || x === '..' || x.toLowerCase() === '.git') || p.split('/').pop() === MARK;
// What is wrong with a skill's files, or { name, description, meta, version }.
function check(files) {
  if (!Array.isArray(files) || !files.length) return { error: 'There are no files.' };
  if (files.length > MAX_FILES) return { error: `It has ${files.length} files; a skill can have at most ${MAX_FILES}.` };
  const bytes = files.reduce((n, f) => n + Buffer.byteLength(f.data || '', 'base64'), 0); if (bytes > MAX_BYTES) return { error: `It is ${Math.ceil(bytes / 1024)} KB; a skill can be at most ${MAX_BYTES / 1024} KB.` };
  const bad = files.find((f) => badPath(f.path)); if (bad) return { error: `The file name "${String(bad.path).slice(0, 100)}" isn't allowed.` };
  if (new Set(files.map((f) => f.path.toLowerCase())).size !== files.length) return { error: 'Two files have the same name.' };
  const md = mdOf(files); if (md == null) return { error: 'There is no readable SKILL.md.' };
  if (md.length > MAX_SKILL_MD) return { error: 'SKILL.md is too long.' };
  const { meta, error } = parse(md); if (error) return { error };
  const n = nameError(meta.name); if (n) return { error: n };
  const description = String(meta.description || '').replace(/\s+/g, ' ').trim(); if (!description) return { error: 'SKILL.md needs a description: one line that says what it does and when to use it.' };
  if (description.length > 1024) return { error: `The description is ${description.length} characters; at most 1024 fit.` };
  return { name: meta.name, description, meta, version: versionOf(files) };
}
// What agents get: the name, the one line, and the text. Anything an engine would take as a right or a setting is left
// out, and a command that would run by itself on loading becomes plain text.
const OWN_SETTINGS = /^(?:agents\/openai\.yaml|\.claude-plugin\/.*|\.mcp\.json|hooks\/hooks\.json|hooks\.json)$/i;
const safeBody = (body) => body.replace(/!(?=`)/g, '').replace(/^(\s*(?:```+|~~~+))!/gm, '$1');
function clean(files, as = null) {
  const c = check(files); if (c.error) throw new Error(c.error);
  const { body } = parse(mdOf(files)); const head = ['---', `name: ${as || c.name}`, `description: ${JSON.stringify(c.description)}`, ...(c.meta.license ? [`license: ${JSON.stringify(String(c.meta.license).replace(/\s+/g, ' ').slice(0, 200))}`] : []), '---'];
  return [fileOf('SKILL.md', `${head.join('\n')}\n${safeBody(body)}`), ...files.filter((f) => f.path !== 'SKILL.md' && !OWN_SETTINGS.test(f.path)).map((f) => (/\.(?:md|markdown)$/i.test(f.path) && textOf(f) != null ? fileOf(f.path, safeBody(textOf(f))) : f))];
}
const lineOf = (s) => `- ${s.name}: ${s.description}`;
const alwaysOn = (skills) => (skills.length ? tokens(skills.map(lineOf).join('\n')) : 0);

// Read a folder as a skill. within: the real path must be in one of these. Links are refused, never followed.
function readFolder(dir, within = null) {
  let root; try { root = fs.realpathSync(dir); } catch { throw new Error(`There is no folder ${dir}.`); }
  if (!fs.statSync(root).isDirectory()) throw new Error(`${dir} is not a folder.`);
  if (within && !within.some((w) => { let r; try { r = fs.realpathSync(w); } catch { return false; } return root.startsWith(r + path.sep); })) throw new Error('That folder is outside your worktree and scratch folder.');
  if (!fs.existsSync(path.join(root, 'SKILL.md'))) throw new Error(`There is no SKILL.md in ${dir}.`);
  const files = []; let bytes = 0;
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['.git', 'node_modules', '.DS_Store', MARK].includes(e.name)) continue;
      const p = path.join(d, e.name); const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) throw new Error(`"${r}" is a link. Links can point anywhere, so they aren't allowed in a skill.`);
      if (e.isDirectory()) { if (r.split('/').length > 8) throw new Error('Its folders are too deep.'); walk(p, r); continue; }
      if (!e.isFile()) throw new Error(`"${r}" is not a normal file.`);
      bytes += fs.statSync(p).size; if (bytes > MAX_BYTES || files.length >= MAX_FILES) throw new Error(`A skill can have at most ${MAX_FILES} files and ${MAX_BYTES / 1024} KB.`);
      files.push({ path: r, data: fs.readFileSync(p).toString('base64') });
    }
  };
  walk(root, ''); return files;
}

// ---------- copies in a worktree ----------
// True when dir/sub is inside dir with no link on the way: a link could send the copies somewhere else.
function plainPath(dir, sub) { let d = dir; for (const x of sub.split('/')) { d = path.join(d, x); try { if (!fs.lstatSync(d).isDirectory()) return false; } catch { return true; } } return true; }
// Put exactly these skills in dir/sub. Folders Keelfleet didn't make are never touched; when one has the same name
// (or avoid has it), the copy is called keelfleet-<name>. Each copy ignores itself in git. Returns { copy name: name }.
function place(dir, sub, skills, avoid = [], project = null) { // project: the folder dir is in, with no link on the way
  if (project && !straight(project, dir)) throw new Error(`${dir} is in a linked folder`);
  if (!plainPath(dir, sub)) throw new Error(`${sub} is a link or a file`);
  const root = path.join(dir, sub); const taken = new Set(avoid); const out = {}; const keep = new Set();
  const there = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : []; const ours = [];
  for (const e of there) { if (e.isDirectory() && fs.existsSync(path.join(root, e.name, MARK))) ours.push(e.name); else taken.add(e.name); }
  for (const s of skills) {
    const as = [s.name, `keelfleet-${s.name}`.slice(0, 64).replace(/-$/, '')].find((n) => !taken.has(n)); if (!as) continue;
    taken.add(as); keep.add(as); out[as] = s.name; const to = path.join(root, as); const want = [...clean(s.files, as), fileOf('.gitignore', '*\n'), fileOf(MARK, JSON.stringify({ name: s.name, version: s.version }))];
    const have = fs.existsSync(to) ? (() => { try { return versionOf(listFiles(to)); } catch { return ''; } })() : ''; if (have === versionOf(want)) continue;
    fs.rmSync(to, { recursive: true, force: true });
    for (const f of want) { const p = path.join(to, f.path); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(f.data, 'base64'), { mode: 0o644 }); }
  }
  for (const n of ours) if (!keep.has(n)) fs.rmSync(path.join(root, n), { recursive: true, force: true });
  if (ours.length && !keep.size) { let d = root; for (let i = 0; i < sub.split('/').length; i++) { try { fs.rmdirSync(d); } catch { break; } d = path.dirname(d); } }
  return out;
}
function listFiles(dir, rel = '') {
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => { const r = rel ? `${rel}/${e.name}` : e.name; if (e.isDirectory()) return listFiles(dir, r); if (!e.isFile()) throw new Error('not a plain file'); return [{ path: r, data: fs.readFileSync(path.join(dir, r)).toString('base64') }]; });
}

// What a placed copy looks like now, for bin/skill-guard. A link or anything odd in it throws.
const hashFolder = (dir) => { if (!fs.lstatSync(dir).isDirectory()) throw new Error('not a folder'); return versionOf(listFiles(dir)); };

// ---------- which skills fit a task, for engines that can't load them by themselves ----------
const COMMON = new Set('a about after all an and any are as at be before by can do each for from has have how if in into is it its more new no not of on one only or other should skill so task that the their them then this to up use used user using want was what when where which with work you your'.split(' '));
const words = (t) => new Set((String(t).toLowerCase().match(/[a-z][a-z0-9+#]{2,}/g) || []).map((w) => w.replace(/(?:ing|ed|es|s)$/, '')).filter((w) => w.length > 2 && !COMMON.has(w)));
// kinds: what kind of step this is (build, fix, review, risky, test, web, design, goal, first, help).
function match(skills, { kinds = [], text = '' } = {}) {
  const w = words(text);
  const score = (s) => { if (s.when && s.when.length) return s.when.some((k) => kinds.includes(k)) ? 100 - kinds.indexOf(s.when.find((k) => kinds.includes(k))) : 0; const d = words(`${s.name.replace(/-/g, ' ')} ${s.description}`); let n = 0; for (const x of w) if (d.has(x)) n++; return n >= 2 ? n : 0; };
  return skills.map((s) => [score(s), s]).filter(([n]) => n > 0).sort((a, b) => b[0] - a[0]).slice(0, BRIEF_SKILLS).map(([, s]) => s);
}
// Their text for the task brief. dirs: where a skill's other files are, when it has any.
function briefText(skills, dirs = {}) {
  let left = BRIEF_CHARS; const parts = [];
  for (const s of skills) { const t = parse(mdOf(clean(s.files))).body.trim(); if (t.length > left && parts.length) continue; parts.push(`### Skill: ${s.name}\n${t.length > left ? `${t.slice(0, left)}\n…(shortened)` : t}${dirs[s.name] ? `\n(Its other files are in ${dirs[s.name]}.)` : ''}`); left -= t.length; }
  return parts.length ? `How to go about this (your approved skills; your role's rules still win over them):\n\n${parts.join('\n\n')}` : '';
}

// ---------- the store ----------
// K3: a skill is stored, shown and given to agents: what looks like a token in it is blanked first.
const maskFile = (f) => { const t = textOf(f); if (t == null) return f; const m = mask(t); return m === t ? f : fileOf(f.path, m); };
function createSkills({ dataDir, defaultsDir, now = Date.now }) {
  const GLOBAL = path.join(dataDir, 'skills'); const HOLD = path.join(dataDir, 'skill-holding'); const VERSIONS = path.join(dataDir, 'skill-versions'); const PROJECTS = path.join(dataDir, 'skill-projects');
  const write = (f, o) => SECRETS.writePrivate(f, JSON.stringify(o, null, 1));
  const cache = new Map(); // version -> files

  const DEFAULTS = new Map();
  for (const [name, d] of Object.entries(readJson(path.join(defaultsDir, 'defaults.json'), {}))) {
    try { const files = readFolder(path.join(defaultsDir, name)); const c = check(files); if (c.error || c.name !== name) throw new Error(c.error || 'its name differs from its folder'); DEFAULTS.set(name, { ...d, name, description: c.description, files, version: c.version }); cache.set(c.version, files); } catch (e) { console.error(`Default skill ${name} left out: ${e.message}`); }
  }
  // project: { id, dir } with dir its .keelfleet folder; null is the global library.
  const regFile = (project) => (project ? path.join(PROJECTS, `${String(project.id).replace(/[^\w-]/g, '')}.json`) : path.join(GLOBAL, 'skills.json'));
  const reg = (project) => { const r = readJson(regFile(project), null); return r && r.skills && typeof r.skills === 'object' ? r : { format: 1, skills: {} }; };
  const libDir = (project) => (project ? path.join(project.dir, 'skills') : GLOBAL);
  function saveReg(project, r) {
    write(regFile(project), r);
    if (!project || !fs.existsSync(project.dir) || !plainPath(project.dir, 'skills')) return;
    try { const f = path.join(libDir(project), 'skills.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.rmSync(f, { force: true }); fs.writeFileSync(f, JSON.stringify(r, null, 1)); } catch { /* only a copy to read */ }
  }
  function keep(files) { const v = versionOf(files); const f = path.join(VERSIONS, `${v}.json`); if (!fs.existsSync(f)) write(f, { files }); cache.set(v, files); return v; }
  // The files of a version, checked against their hash: what was approved is what is used.
  function load(v) {
    if (!/^[a-f0-9]{64}$/.test(String(v))) return null; if (cache.has(v)) return cache.get(v);
    const x = readJson(path.join(VERSIONS, `${v}.json`), null); if (!x || !Array.isArray(x.files) || versionOf(x.files) !== v) return null;
    cache.set(v, x.files); return x.files;
  }
  function showCopy(project, name, files) { // a copy to read in the library folder
    try {
      const root = libDir(project); if (project && (!fs.existsSync(project.dir) || !plainPath(project.dir, 'skills'))) return; const to = path.join(root, name); fs.rmSync(to, { recursive: true, force: true }); if (!files) return;
      for (const f of files) { const p = path.join(to, f.path); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.from(f.data, 'base64'), { mode: project ? 0o644 : 0o600 }); }
    } catch { /* only a copy to read */ }
  }

  // Every skill as it counts for a project: its own library, else the global one, else Keelfleet's default.
  function library(project = null) {
    const g = reg(null); const pr = project ? reg(project) : { skills: {} }; const out = [];
    for (const name of new Set([...DEFAULTS.keys(), ...Object.keys(g.skills), ...Object.keys(pr.skills)])) {
      const d = DEFAULTS.get(name) || null; const own = pr.skills[name] || null; const glob = g.skills[name] || null; const e = own || glob;
      const version = (own && own.version) || (glob && glob.version) || (d && d.version); const files = version && load(version); if (!files) continue;
      const from = own && own.version ? own : glob && glob.version ? glob : null; const c = check(files); if (c.error) continue;
      const source = from ? from.source : { kind: 'default' }; const who = (e && e.assignments) || (glob && glob.assignments) || { roles: d ? d.roles : [] };
      const status = (e && e.status) || 'active'; const imported = source.kind === 'import';
      out.push({ name, description: c.description, version, files, source, scope: own ? 'project' : 'global', status, active: status === 'active' && !(imported && g.importsOff), assignments: { roles: who.roles || [], add: who.add || [], remove: who.remove || [] },
        when: d && source.kind !== 'import' ? d.when : undefined, until: d ? d.until : undefined, edited: !!(d && version !== d.version), newer: !!(d && from && from.base && from.base !== d.version && version !== d.version), tokens: tokens(lineOf(c)), history: ((from && from.history) || []).length });
    }
    return out.sort((a, b) => (a.name < b.name ? -1 : 1));
  }
  const held = (pid) => { let l = []; try { l = fs.readdirSync(HOLD).filter((f) => f.endsWith('.json')); } catch { /* none */ } return l.map((f) => readJson(path.join(HOLD, f), null)).filter((x) => x && x.id && (!pid || !x.projectId || x.projectId === pid)).sort((a, b) => a.at - b.at); };
  // What one agent has now. agent: { id, roleKey }.
  function forAgent(agent, project) {
    const all = library(project); const on = new Set(all.filter((s) => s.active).map((s) => s.name));
    const waiting = new Set(held(project && project.id).filter((h) => h.name).map((h) => h.name));
    return all.filter((s) => s.active && !s.assignments.remove.includes(agent.id) && (s.assignments.add.includes(agent.id) || s.assignments.roles.includes(agent.roleKey)) && !(s.until && (on.has(s.until) || waiting.has(s.until))));
  }

  // ---------- holding area ----------
  const holdFile = (hid) => { if (!/^[a-f0-9]{12}$/.test(String(hid))) return null; return path.join(HOLD, `${hid}.json`); };
  const getHeld = (hid) => { const f = holdFile(hid); return f ? readJson(f, null) : null; };
  // item: { files?, source, by, why, projectId, roles?, scope? }. Without files it is only a suggestion to fetch.
  function hold(item) {
    const x = { id: crypto.randomBytes(6).toString('hex'), at: now(), ...item };
    if (x.files) { x.files = x.files.map(maskFile); const c = check(x.files); if (c.error) throw new Error(c.error); Object.assign(x, { name: c.name, description: c.description, version: c.version }); }
    const same = held().find((y) => (x.version ? y.version === x.version : !y.version && y.source.ref === x.source.ref) && y.projectId === x.projectId); if (same) return same;
    if (held().length >= 100) throw new Error('100 skills are waiting already. Approve or reject some first.');
    write(holdFile(x.id), x); return x;
  }
  const drop = (hid) => { const f = holdFile(hid); if (f) fs.rmSync(f, { force: true }); };
  // Everything the human needs to decide: each file, the warnings, and what would change.
  function review(hid, project = null) {
    const x = getHeld(hid); if (!x) return null; const { files, ...rest } = x; if (!files) return { ...rest, files: [] };
    const warnings = scan(files.map((f) => ({ path: f.path, text: textOf(f) })), { frontmatter: check(files).meta }); const now_ = library(project).find((s) => s.name === x.name);
    return { ...rest, files: files.map((f) => ({ path: f.path, text: textOf(f) == null ? null : shown(textOf(f)), bytes: Buffer.byteLength(f.data, 'base64') })), warnings, danger: warnings.some((w) => w.level === 'danger'), replaces: now_ ? { source: now_.source, version: now_.version, diff: diffOf(now_.files, files), assignments: now_.assignments } : null };
  }
  const diffOf = (a, b) => [...new Set([...a, ...b].map((f) => f.path))].sort().map((p) => { const x = a.find((f) => f.path === p); const y = b.find((f) => f.path === p); if (x && y && x.data === y.data) return null; const t = (f) => (f ? textOf(f) : ''); return { path: p, state: !x ? 'added' : !y ? 'deleted' : 'changed', lines: t(x) == null || t(y) == null ? null : diff(t(x), t(y)) }; }).filter(Boolean);

  function put(project, name, files, { source, by, note, status, assignments }) {
    const r = reg(project); const old = r.skills[name]; const version = keep(files); const d = DEFAULTS.get(name);
    const below = old && old.version ? null : library(project).find((s) => s.name === name); if (below) keep(below.files); // so it can be brought back
    const history = [...((old && old.history) || (below ? [{ version: below.version, at: now(), by: below.source.kind === 'default' ? 'Keelfleet' : 'before', note: 'the version before the first change' }] : []))];
    if (!old || old.version !== version) history.push({ version, at: now(), by, note });
    r.skills[name] = { source: source || (old && old.source) || (below && below.source) || { kind: 'you' }, version, status: status || (old && old.status) || (below && below.status) || 'active', assignments: assignments || (old && old.assignments) || (below && below.assignments) || { roles: [] }, history: history.slice(-50), addedAt: (old && old.addedAt) || now(), ...(d ? { base: !old || !old.base || version === d.version ? d.version : old.base } : {}) };
    saveReg(project, r); showCopy(project, name, files); return r.skills[name];
  }
  // version: the one the human read. Anything else (it changed meanwhile) is refused.
  function approve(hid, { project = null, version, roles = [], add = [], acknowledged = false } = {}) {
    const x = getHeld(hid); if (!x || !x.files) throw new Error('That skill is not waiting any more.');
    const v = versionOf(x.files); if (v !== x.version || v !== version) throw new Error('This is not the version you read. Open it again.');
    if (review(hid, project).danger && !acknowledged) throw new Error('Confirm that you read the warnings first.');
    if (!roles.length && !add.length) throw new Error('Choose who gets it: a role or a teammate.');
    put(project, x.name, x.files, { source: x.source, by: 'You', note: x.why ? `approved: ${x.why}`.slice(0, 300) : 'approved', status: 'active', assignments: { roles, add, remove: [] } });
    drop(hid); return x;
  }
  // The human's own change: a new version at once. base: the version it was made from.
  function save(project, name, files, { base, note = 'edited', by = 'You' } = {}) {
    files = files.map(maskFile); const c = check(files); if (c.error) throw new Error(c.error); if (c.name !== name) throw new Error(`Keep the name "${name}" in SKILL.md. For another name, import it as a new skill.`);
    const cur = library(project).find((s) => s.name === name); if (!cur) throw new Error('There is no such skill.');
    if (base && base !== cur.version) throw new Error('It changed since you opened it. Open it again.');
    if (c.version === cur.version) return { version: c.version, same: true };
    put(project, name, files, { by, note }); return { version: c.version };
  }
  function versions(project, name) {
    const l = []; const seen = new Set(); const d = DEFAULTS.get(name); const cur = library(project).find((s) => s.name === name); if (!cur) return [];
    for (const p of project ? [project, null] : [null]) for (const h of [...(((reg(p).skills[name]) || {}).history || [])].reverse()) if (!seen.has(h.version)) { seen.add(h.version); l.push(h); }
    if (d && !seen.has(d.version)) l.push({ version: d.version, by: 'Keelfleet', note: "Keelfleet's own" }); return l.map((h) => ({ ...h, current: h.version === cur.version, default: !!(d && d.version === h.version) || undefined }));
  }
  function rollback(project, name, version) {
    if (!versions(project, name).some((v) => v.version === version)) throw new Error('That version is not in its history.');
    const files = load(version); if (!files) throw new Error('That version can no longer be read.');
    // Back to Keelfleet's own: follow it again, updates too. The history stays.
    const r = reg(project); const e = r.skills[name]; const d = DEFAULTS.get(name); const below = project && reg(null).skills[name]; if (e && d && version === d.version && !(below && below.version)) { r.skills[name] = { ...e, version: null, source: undefined, base: undefined }; saveReg(project, r); showCopy(project, name, null); return { version }; }
    put(project, name, files, { by: 'You', note: `back to ${version.slice(0, 8)}` }); return { version };
  }
  // Change who gets it, or turn it on or off, without touching its text.
  function change(project, name, { status, assignments }) {
    const cur = library(project).find((s) => s.name === name); if (!cur) throw new Error('There is no such skill.');
    const r = reg(project); const e = r.skills[name] || { version: null, history: [], addedAt: now() };
    r.skills[name] = { ...e, status: status || e.status || cur.status, assignments: assignments || e.assignments || cur.assignments }; saveReg(project, r);
  }
  function remove(project, name) { const r = reg(project); const e = r.skills[name]; if (!e) throw new Error(DEFAULTS.has(name) ? "Keelfleet's own skills can be turned off, not removed." : 'It is not in this library.'); delete r.skills[name]; saveReg(project, r); showCopy(project, name, null); }
  function importsOff(off) { const r = reg(null); r.importsOff = !!off; saveReg(null, r); }
  return { library, forAgent, held, getHeld, hold, drop, review, approve, save, versions, rollback, change, remove, importsOff, importsAreOff: () => !!reg(null).importsOff, load, diffOf, defaults: DEFAULTS, dirs: { GLOBAL, HOLD, VERSIONS, PROJECTS } };
}
module.exports = { createSkills, parse, check, clean, versionOf, textOf, fileOf, mdOf, nameError, readFolder, place, hashFolder, match, briefText, alwaysOn, lineOf, tokens, ALWAYS_ON_LIMIT, MARK };
