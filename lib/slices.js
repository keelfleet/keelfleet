// Sharing one goal between several builders (docs/parallel-work.md). A slice is a task that owns named files or folders.
// Slices are built at the same time, each on its owner's branch; the Captain then merges them into its own branch and
// that is reviewed once. Pure: plain data in, plain data out.
const path = require('path');
const { openWorkFor } = require('./crew');

const PARKED = ['integrate', 'integrated']; // finished slices: waiting for the others, then for the review of the whole
const BUILDERS = ['developer', 'junior', 'devops', 'general'];
const MAX_BUILDERS = 3; // at once, unless Team settings says otherwise
const isOpen = (t) => ['todo', 'doing', 'blocked', 'review'].includes(t.status);
const isSlice = (t) => !!(t && t.owns && t.owns.length);
const isParked = (t) => isSlice(t) && t.status === 'review' && PARKED.includes(t.stage);

// "src/api/, public/index.html" → { owns: ['src/api/', 'public/index.html'] } or { error }. A wildcard means its folder.
function parseOwns(text) {
  const owns = [];
  for (const raw of String(text || '').split(/[,\n]/)) {
    let s = raw.trim().replace(/^["'`]|["'`]$/g, ''); if (!s) continue;
    if (/^([/~]|[A-Za-z]:)/.test(s) || s.includes('\\') || s.split('/').includes('..')) return { error: `"${s}" is not a path inside the project. Write paths like src/api/ or src/db.js.` };
    const star = s.search(/[*?[{]/); if (star >= 0) s = s.slice(0, s.lastIndexOf('/', star) + 1);
    const dir = s.endsWith('/'); s = path.posix.normalize(s).replace(/^\.\//, '').replace(/\/+$/, '');
    if (!s || s === '.') return { error: 'A slice can\'t own the whole project. Name its folders and files.' };
    // A folder may be written without its slash: a name with no dot is taken as a folder.
    const p = dir || !path.posix.basename(s).includes('.') ? `${s}/` : s;
    if (!owns.includes(p)) owns.push(p);
  }
  return owns.length ? { owns } : { error: 'Name the files or folders this slice owns, e.g. --files "src/api/, src/db.js".' };
}
const under = (file, own) => { const f = file.toLowerCase(); const o = own.toLowerCase(); return o.endsWith('/') ? f.startsWith(o) || `${f}/` === o : f === o; };
const overlap = (a, b) => [...new Set(a.flatMap((x) => b.filter((y) => under(x, y) || under(y, x)).map((y) => (x.length > y.length ? x : y))))];
// The other open slices that claim some of the same files: [{ task, files }].
const clashes = (t, tasks) => (isSlice(t) && isOpen(t) ? tasks.filter((x) => x.id !== t.id && x.projectId === t.projectId && isSlice(x) && isOpen(x) && x.agentId !== t.agentId).map((x) => ({ task: x, files: overlap(t.owns, x.owns) })).filter((c) => c.files.length) : []);
// What a slice changed outside the files it owns: [{ file, owner }], owner: the slice they belong to, or null.
const strays = (t, files, others) => files.filter((f) => !t.owns.some((o) => under(f, o))).map((file) => ({ file, owner: others.find((x) => x.id !== t.id && isSlice(x) && x.owns.some((o) => under(file, o))) || null }));
// The slices of the same goal that are still open.
const groupOf = (tasks, pid, parentId) => tasks.filter((t) => t.projectId === pid && isSlice(t) && isOpen(t) && (t.parentId || null) === (parentId || null));

// Who may take a slice. Reviewers and QA never build one, so they stay independent.
function takeError(t, a, git) {
  if (!isSlice(t) || !a) return null;
  if (a.roleKey === 'reviewer' || a.roleKey === 'qa') return `${a.name} checks other people's work, so it can't build a slice of it. Give it to a developer or a lead.`;
  if (a.level === 'manager') return `${a.name} plans and integrates the slices; give them to developers or leads.`;
  if (!git || !a.isolate) return `${a.name} has no branch of its own here, so it can't build a slice next to others.`;
  return null;
}
// Only a goal of medium or large size is split (G5). Returns an error, or null.
function splitError(size) {
  if (size === 'medium' || size === 'large') return null;
  return size === 'small' ? 'This goal is small: one builder does it faster and cheaper. Give it as one task, without --files.' : 'Only split a goal you estimate as medium or large: add --size medium or --size large, or leave out --files.';
}
// Work that counts towards "building at once".
const isBuild = (t, a) => !t.top && !t.integration && (isSlice(t) || !!(a && BUILDERS.includes(a.roleKey)));
const building = (tasks, agentOf) => tasks.filter((t) => t.status === 'doing' && isBuild(t, agentOf(t.agentId)));
const limitOf = (policy) => { const n = Number(policy && policy.builders); return Number.isInteger(n) && n >= 1 && n <= 8 ? n : MAX_BUILDERS; };

// G6: whose slice goes back when merging `t` hits a conflict in `files`. merged: the slices already in, with what
// each changed. The one that changed files it doesn't own; when nobody did, or both, the one that came second.
function conflictOwner(t, files, merged) {
  const others = merged.filter((m) => m.files.some((f) => files.includes(f))).map((m) => m.task);
  const owns = (x) => files.every((f) => x.owns.some((o) => under(f, o)));
  const guilty = others.find((x) => !owns(x));
  return { back: owns(t) && guilty ? guilty : t, against: owns(t) && guilty ? [t] : others };
}

// G3: teammates with nothing to do while there is work left for them (H12). Reviewers and QA are left out: what they
// check comes to them by itself.
const idleTeam = (team, tasks, opts) => freeTeam(team, tasks, opts).filter((a) => openWorkFor(a, tasks));
// Who could take a task now, whether or not one is waiting: asked before somebody new is proposed.
function freeTeam(team, tasks, { busy = () => false } = {}) {
  return team.filter((a) => a.level !== 'manager' && a.roleKey !== 'reviewer' && !a.paused && !a.limitHit && !busy(a) && !tasks.some((t) => t.agentId === a.id && isOpen(t) && !isParked(t)));
}
const canBuild = (a) => a.level !== 'manager' && (BUILDERS.includes(a.roleKey) || a.roleKey === 'lead');
const taskList = (l) => l.slice(0, 4).map((t) => `${t.id} "${t.title}"`).join(', ') + (l.length > 4 ? ` and ${l.length - 4} more` : '');

module.exports = { PARKED, MAX_BUILDERS, isSlice, isParked, parseOwns, under, overlap, clashes, strays, groupOf, takeError, splitError, isBuild, building, limitOf, conflictOwner, idleTeam, freeTeam, canBuild, taskList };
