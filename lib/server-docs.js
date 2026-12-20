// Routes for a project's documents, its memory and lessons, and the file tree in the sidebar.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { forgetTreeItem };
const fs = require('fs');
const path = require('path');
const { ROLES } = require('./roles');
const TREE = require('./tree');
const TEXTMERGE = require('./textmerge');
const PLAIN = require('./plainfile');
const { P, id } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState } = require('./server-push');
const { ensureProjectFiles, memoryFile, lessonsFile, ensurePlaybook } = require('./server-files');

// Saving sends { text, base } (base: the text the editor loaded). Lines agents appended since are kept;
// any other change since is a 409 with the current text (lib/textmerge.js). Without base, text replaces the file.
const fileRoute = (getter, label) => [
  (req, res) => { const p = P(req.params.id); if (!p) return res.status(404).end(); ensureProjectFiles(p); const f = getter(p); const text = PLAIN.read(f, p.path); res.json({ path: f, text, hash: TEXTMERGE.hashOf(text) }); },
  (req, res) => {
    const p = P(req.params.id); if (!p) return res.status(404).end();
    const body = req.body || {}; const f = getter(p); const mine = String(body.text ?? '');
    let out = mine;
    if (typeof body.base === 'string') {
      ensureProjectFiles(p);
      const current = PLAIN.read(f, p.path);
      const m = TEXTMERGE.mergeEdit(body.base, current, mine);
      if (m.conflict) return res.status(409).json({ error: `${label} was changed by your team since you opened it.`, text: current, hash: TEXTMERGE.hashOf(current) });
      out = m.text;
    }
    PLAIN.write(f, out, p.path);
    logEvent('memory', `${label} edited`, { projectId: p.id });
    res.json({ ok: true, text: out, hash: TEXTMERGE.hashOf(out), merged: out !== mine });
  },
];
const [mGet, mPut] = fileRoute(memoryFile, 'Shared memory');
const [lGet, lPut] = fileRoute(lessonsFile, 'Project lessons');
app.get('/api/projects/:id/memory', mGet); app.put('/api/projects/:id/memory', mPut);
app.get('/api/projects/:id/lessons', lGet); app.put('/api/projects/:id/lessons', lPut);
// ---------- project file tree (sidebar; layout rules in lib/tree.js) ----------
// Docs a project shows in its tree: Keelfleet's own files, top-level notes and the docs/ folder.
const DOC_EXT = /\.(md|markdown|txt)$/i;
const DOC_LIMIT = 200;
function listDocs(p) {
  const out = [];
  const add = (rel, label) => { if (out.length < DOC_LIMIT && !out.some((d) => d.path === rel)) out.push({ path: rel, label: label || path.basename(rel) }); };
  for (const [rel, label] of [['.keelfleet/memory.md', 'Shared memory'], ['.keelfleet/lessons.md', 'Project lessons'], ['.keelfleet/log.md', 'Keelfleet log']]) if (fs.existsSync(path.join(p.path, rel))) add(rel, label);
  const walk = (relDir, depth) => {
    let ents = []; try { ents = fs.readdirSync(path.join(p.path, relDir), { withFileTypes: true }); } catch { return; }
    ents.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of ents) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isFile() && DOC_EXT.test(e.name)) add(rel);
      else if (e.isDirectory() && depth > 0 && (relDir || e.name === 'docs')) walk(rel, depth - 1);
    }
  };
  walk('', 3); // top-level files, and docs/ three levels deep
  return out;
}
// A doc path from the browser, resolved safely: inside the project (symlinks included), a text file, never a worktree.
function docPath(p, rel) {
  rel = String(rel || '');
  if (!rel || rel.includes('\0') || path.isAbsolute(rel) || !DOC_EXT.test(rel)) return null;
  let root, real;
  try { root = fs.realpathSync(p.path); real = fs.realpathSync(path.resolve(p.path, rel)); } catch { return null; }
  if (!real.startsWith(root + path.sep) || real.startsWith(path.join(root, '.keelfleet', 'worktrees') + path.sep)) return null;
  return fs.statSync(real).isFile() ? real : null;
}
app.get('/api/projects/:id/docs', (req, res) => { const p = P(req.params.id); if (!p) return res.status(404).end(); res.json(listDocs(p)); });
app.get('/api/projects/:id/doc', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const f = docPath(p, req.query.path);
  if (!f) return res.status(400).json({ error: 'Not a document in this project.' });
  if (fs.statSync(f).size > 1024 * 1024) return res.status(413).json({ error: 'That document is over 1 MB; open it in your editor.' });
  res.json({ path: String(req.query.path), text: PLAIN.read(f, p.path) });
});
// One change to the tree: { op: 'folder.add'|'folder.rename'|'folder.remove'|'move', ... }.
app.post('/api/projects/:id/tree', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const r = TREE.apply(p.tree, req.body, () => id());
  if (r.error) return res.status(400).json({ error: r.error });
  p.tree = r.layout;
  pushState(); res.json({ tree: p.tree, folderId: r.folderId });
});
// Drop an item that no longer exists from one project's saved layout (L12: the comment said "every project's").
function forgetTreeItem(pid, key) {
  const p = P(pid); if (!p || !p.tree) return;
  delete p.tree.place[key];
  for (const [c, list] of Object.entries(p.tree.order)) { const next = list.filter((k) => k !== key); if (next.length) p.tree.order[c] = next; else delete p.tree.order[c]; }
}

app.get('/api/playbooks/:role', (req, res) => {
  if (!ROLES[req.params.role]) return res.status(404).end();
  const f = ensurePlaybook(req.params.role); res.json({ path: f, text: fs.readFileSync(f, 'utf8') });
});
