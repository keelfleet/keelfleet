// Small lookups that used to be written inline (and slightly differently) in several places (L4, L12).
const fs = require('fs');
const path = require('path');

// L12: the first free slug: name, name-2, name-3… (it used to grow name-2-2).
function uniqueSlug(base, taken) {
  if (!taken.has(base)) return base;
  let n = 2; while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

// L12: tasks a reference means: an exact id, or ids starting with it (at least minPrefix characters).
function matchTasks(tasks, projectId, ref, minPrefix = 1) {
  const r = String(ref || '').trim(); if (!r) return [];
  const mine = tasks.filter((t) => t.projectId === projectId);
  const exact = mine.filter((t) => t.id === r);
  if (exact.length) return exact;
  return r.length >= minPrefix ? mine.filter((t) => t.id.startsWith(r)) : [];
}
// An error message when a reference matches several tasks, else null. A wrong guess would act on the wrong task.
function ambiguous(matches, ref) {
  if (matches.length < 2) return null;
  return `"${ref}" matches ${matches.length} tasks: ${matches.slice(0, 5).map((t) => `${t.id} "${t.title}"`).join(', ')}${matches.length > 5 ? ', …' : ''}. Use more of the id.`;
}

// L4: two spellings of the same folder (a symlink, a trailing slash, ..) are the same project.
function realFolder(p) {
  const abs = path.resolve(String(p));
  try { return fs.realpathSync.native(abs); } catch { return abs; }
}
const sameFolder = (a, b) => realFolder(a) === realFolder(b);

module.exports = { uniqueSlug, matchTasks, ambiguous, realFolder, sameFolder };
