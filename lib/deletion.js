// Guards for "Delete project": deleting a project's folder is permanent, so the folder must be one
// that clearly belongs to that project. Returns a reason the folder must not be deleted, or null.
const fs = require('fs');
const path = require('path');

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
// a is b, or a is inside b.
const within = (a, b) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);

// target: the project folder. protect: folders that must survive (Keelfleet's data and install
// folders); the target may neither be one of them nor contain one. others: other projects' folders;
// the target may neither contain one nor sit inside one. home: the user's home folder.
function unsafeToDelete(target, { home, protect = [], others = [] } = {}) {
  if (!target || !path.isAbsolute(target)) return 'The project has no absolute folder path.';
  if (!fs.existsSync(target)) return null; // nothing on disk to delete
  if (!fs.statSync(target).isDirectory()) return 'The project path is not a folder.';
  const t = real(target);
  if (t === path.parse(t).root) return 'Refusing to delete the root of the disk.';
  if (home && within(real(home), t)) return 'Refusing to delete your home folder or a folder that contains it.';
  for (const p of protect) if (p && within(real(p), t)) return `Refusing to delete ${t}: it contains Keelfleet's own files (${p}).`;
  for (const p of protect) if (p && within(t, real(p))) return `Refusing to delete ${t}: it is inside Keelfleet's own files (${p}).`;
  for (const o of others) {
    const r = real(o);
    if (within(r, t)) return `Refusing to delete ${t}: it contains another project (${o}).`;
    if (within(t, r)) return `Refusing to delete ${t}: it is inside another project (${o}).`;
  }
  return null;
}

// S10: the folder that was checked is the one that goes. pin() remembers which it is; take() checks all of it again, and moves that
// folder aside in one step before anything in it is deleted. A folder put in its place meanwhile is left alone.
function pin(target, opts) { const why = unsafeToDelete(target, opts); if (why) return { why }; if (!fs.existsSync(target)) return { gone: true, target }; const at = fs.realpathSync(target); const st = fs.lstatSync(at); return { target, at, dev: st.dev, ino: st.ino, opts }; }
function take(x) { // → { aside }, or { gone }, or { why }
  if (x.gone) return x; const changed = { why: `The folder at ${x.target} isn't the one that was checked any more. Nothing was deleted.` }; const same = (f) => { try { const st = fs.lstatSync(f); return st.isDirectory() && st.dev === x.dev && st.ino === x.ino; } catch { return false; } };
  const why = unsafeToDelete(x.target, x.opts); if (why) return { why }; if (!fs.existsSync(x.target) || fs.realpathSync(x.target) !== x.at || !same(x.at)) return changed;
  const aside = path.join(path.dirname(x.at), `.${path.basename(x.at)}.keelfleet-deleted-${Date.now().toString(36)}`); if (fs.existsSync(aside)) return changed;
  try { fs.renameSync(x.at, aside); } catch (e) { return { why: `The folder can't be moved (${e.code || e.message}). Nothing was deleted.` }; }
  if (!same(aside)) { fs.renameSync(aside, x.at); return changed; }
  try { if (x.target !== x.at && fs.lstatSync(x.target).isSymbolicLink()) fs.unlinkSync(x.target); } catch { /* the link is left */ }
  return { aside };
}
module.exports = { unsafeToDelete, pin, take };
