// Saving and loading state.json without ever losing it (H2).
// - A file that can't be read or parsed is moved aside (state.json.corrupt-<time>), never overwritten,
//   and the newest backup that parses is used instead.
// - Before state.json is replaced, the previous version is copied to backups/ at most every 10 minutes;
//   the newest 10 copies are kept.
const fs = require('fs');
const path = require('path');

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const BACKUP_EVERY_MS = 10 * 60 * 1000;
const KEEP_BACKUPS = 10;

const timeTag = (t) => new Date(t).toISOString().replace(/[:.]/g, '-');
const ID = /^[a-zA-Z0-9][\w-]{0,79}$/; const STATUSES = ['todo', 'doing', 'blocked', 'review', 'done', 'cancelled'];
const isBackup = (f) => /^state-.*\.json$/.test(f);

// Backups, newest first.
function listBackups(dir) {
  let names;
  try { names = fs.readdirSync(dir).filter(isBackup); } catch { return []; }
  return names.map((n) => {
    const file = path.join(dir, n);
    let mtime = 0; try { mtime = fs.statSync(file).mtimeMs; } catch { /* gone */ }
    return { file, mtime };
  }).sort((a, b) => b.mtime - a.mtime || b.file.localeCompare(a.file));
}

function parseFile(file) {
  const v = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!v || typeof v !== 'object' || Array.isArray(v) || !shaped(v)) throw new Error('not a state object');
  return v;
}

// Returns { state, recovered } where state is the parsed object (or null to start empty) and recovered,
// when the file was unreadable, says { corruptPath, backup, backupTime, error }.
// Throws only if an unreadable file can't be moved aside, so the caller never overwrites it.
function loadState(file, backupsDir, t = Date.now()) {
  if (!fs.existsSync(file)) return { state: null, recovered: null };
  try { return { state: parseFile(file), recovered: null }; } catch (e) {
    const corruptPath = `${file}.corrupt-${timeTag(t)}`;
    fs.renameSync(file, corruptPath); // throws if it can't: better to stop than to overwrite
    for (const b of listBackups(backupsDir)) {
      try {
        const state = parseFile(b.file);
        return { state, recovered: { corruptPath, backup: b.file, backupTime: b.mtime, error: e.message } };
      } catch { /* try an older one */ }
    }
    return { state: null, recovered: { corruptPath, backup: null, backupTime: null, error: e.message } };
  }
}

// Copies the current file to backupsDir if the newest backup is older than everyMs, then keeps the newest `keep`.
// Returns the backup's path, or null when none was taken.
function backupState(file, backupsDir, { t = Date.now(), everyMs = BACKUP_EVERY_MS, keep = KEEP_BACKUPS } = {}) {
  if (!fs.existsSync(file)) return null;
  const existing = listBackups(backupsDir);
  if (existing.length && t - existing[0].mtime < everyMs) return null;
  // Only back up a file that parses, so a backup is always usable.
  try { parseFile(file); } catch { return null; }
  fs.mkdirSync(backupsDir, { recursive: true, mode: DIR_MODE });
  const dest = path.join(backupsDir, `state-${timeTag(t)}.json`);
  fs.copyFileSync(file, dest);
  fs.chmodSync(dest, FILE_MODE);
  const when = new Date(t);
  fs.utimesSync(dest, when, when);
  for (const old of listBackups(backupsDir).slice(keep)) { try { fs.unlinkSync(old.file); } catch { /* ignore */ } }
  return dest;
}

// Why `v` can't be restored as Keelfleet's state (a backup or a downloaded copy), or null when it can.
function checkState(v) {
  const bad = 'This is not Keelfleet state (a backup or a downloaded copy).';
  if (!v || typeof v !== 'object' || Array.isArray(v)) return bad;
  for (const k of ['projects', 'agents', 'tasks']) if (!Array.isArray(v[k])) return bad;
  for (const k of ['events', 'lessons', 'questions', 'prompts', 'merges', 'trash']) if (v[k] !== undefined && !Array.isArray(v[k])) return bad;
  // S11: ids become file names and keys, so only plain ones, each once. What points to something that isn't there is refused, too.
  const ids = (list, what) => { const seen = new Set(); for (const x of list || []) { if (!x || typeof x !== 'object' || typeof x.id !== 'string') return `It has ${what} without an id.`; if (!ID.test(x.id)) return `It has ${what} with an id that can't be used: ${JSON.stringify(x.id.slice(0, 60))}.`; if (seen.has(x.id)) return `It has ${what} twice (${x.id}).`; seen.add(x.id); } return null; };
  const pids = new Set();
  for (const p of v.projects) { if (!p || typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.path !== 'string') return 'It has a project without a name or folder.'; pids.add(p.id); }
  for (const a of v.agents) { if (!a || typeof a.id !== 'string' || typeof a.name !== 'string') return 'It has an agent without an id or name.'; if (!pids.has(a.projectId)) return `The agent ${a.name} belongs to no project in it.`; }
  for (const p of v.projects) if (!path.isAbsolute(p.path) || p.path.includes('\0')) return `The folder of the project ${p.name} isn't a full path.`;
  const bad2 = ids(v.projects, 'a project') || ids(v.agents, 'an agent') || ids(v.tasks, 'a task') || ids(v.merges, 'a merge request') || ids(v.prompts, 'a permission request') || ids(v.questions, 'a question') || ids(v.lessons, 'a lesson') || ids(v.trash, 'a deleted item'); if (bad2) return bad2;
  for (const a of v.agents) for (const k of ['cwd', 'branch', 'slug', 'baseBranch', 'engine', 'mode']) if (a[k] != null && typeof a[k] !== 'string') return `The agent ${a.name} has a ${k} that isn't text.`;
  for (const a of v.agents) if (a.slug !== undefined && !ID.test(a.slug)) return `The agent ${a.name} has a name for its files that can't be used.`;
  for (const t of v.tasks) {
    if (typeof t.title !== 'string' || (t.status !== undefined && !STATUSES.includes(t.status))) return `The task ${t.id} has no title, or a status Keelfleet doesn't know.`;
    if (t.projectId !== undefined && !pids.has(t.projectId)) return `The task "${t.title.slice(0, 60)}" belongs to no project in it.`; for (const k of ['comments', 'approvals']) if (t[k] !== undefined && !Array.isArray(t[k])) return `The task ${t.id} has ${k} that aren't a list.`;
  }
  for (const e of v.events || []) if (!e || typeof e !== 'object' || Array.isArray(e)) return 'It has an event that isn\'t one.';
  return null;
}
// At the start, a file that is JSON but not Keelfleet's state counts as unreadable. Less than checkState: your own state from an
// older version must never be put aside for a detail.
const shaped = (v) => ['projects', 'agents', 'tasks'].every((k) => v[k] === undefined || (Array.isArray(v[k]) && v[k].every((x) => x && typeof x === 'object' && typeof x.id === 'string'))) && ['events', 'lessons', 'questions', 'prompts', 'merges', 'trash'].every((k) => v[k] === undefined || (Array.isArray(v[k]) && v[k].every((x) => x && typeof x === 'object')))
  && (v.projects || []).every((p) => ['teamPlans', 'costWarnings'].every((k) => p[k] === undefined || (Array.isArray(p[k]) && p[k].every((x) => x && typeof x === 'object'))) && (p.policy === undefined || (p.policy && typeof p.policy === 'object'))); // a damaged part: the newest backup is used instead
// What is there twice, or would be a path, is left out of a state that is loaded. Returns how many.
function tidy(v) { let n = 0; for (const k of ['projects', 'agents', 'tasks']) { if (!v[k]) continue; const seen = new Set(); const all = v[k]; v[k] = all.filter((x) => ID.test(x.id) && !seen.has(x.id) && seen.add(x.id)); n += all.length - v[k].length; } return n; }

// A copy to restore may come from somebody else. What says where an agent works is later deleted with it, and a demo's command is
// run without a question. So only the places and branches Keelfleet makes itself are kept, and the next demo asks again.
function ownPlaces(v) {
  for (const { data: d } of v.trash || []) if (d && d.project) { d.agents = (d.agents || []).filter((a) => a && a.projectId === d.project.id); ownPlaces({ projects: [d.project], agents: d.agents }); } // what "Recently deleted" brings back
  const by = new Map(v.projects.map((p) => [p.id, p])); for (const p of v.projects) for (const k of ['demo', 'demoCommand', 'demoInstall', 'demoPackages']) delete p[k];
  for (const a of v.agents) {
    const top = path.resolve(by.get(a.projectId).path); const at = a.cwd && path.resolve(a.cwd); const roots = ['.keelfleet', '.helm'].map((d) => path.join(top, d, 'worktrees'));
    if (at && at !== top && !roots.includes(path.dirname(at))) a.cwd = undefined; if (at === top && a.isolate) a.cwd = undefined;
    if (a.branch && !/^(keelfleet|helm)\/[\w-]+$/.test(a.branch)) a.branch = undefined;
  }
}

module.exports = { ownPlaces, loadState, backupState, listBackups, checkState, tidy, BACKUP_EVERY_MS, KEEP_BACKUPS };
