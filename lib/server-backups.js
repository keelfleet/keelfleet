// Backups, restore, and undo for deletes.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { toTrash };
const fs = require('fs');
const path = require('path');
const PERSIST = require('./persist');
const SLIM = require('./slim');
const LOOKUP = require('./lookup');
const TRASH = require('./trash');
const DEMO = require('./demo');
const { id, now, state, P, A, giveToken, turns, life, writeState, BACKUP_DIR, STATE_FILE, startQueue, sessions, emptyState, normalizeState, changes } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState, broadcast, snapshot } = require('./server-push');
const { folderMissing } = require('./server-files');
const { stopAgent } = require('./server-chat');

// ---------- undo for deletes (lib/trash.js) ----------
function toTrash(kind, label, projectId, data) {
  const item = { id: id(), kind, at: now(), label, projectId, data: JSON.parse(JSON.stringify(data)) };
  state.trash = TRASH.add(state.trash, item, now());
  return item.id;
}
// Brings a trash item back. Returns an error message, or null.
function restoreFromTrash(item) {
  const d = item.data;
  if (item.kind === 'task') {
    const p = P(d.task.projectId); if (!p) return 'Its project is no longer in Keelfleet. Bring the project back first.';
    if (state.tasks.some((x) => x.id === d.task.id)) return null;
    const t = TRASH.restoredTask(d.task);
    if (t.agentId && (!A(t.agentId) || A(t.agentId).projectId !== t.projectId)) t.agentId = null;
    state.tasks.push(t);
    logEvent('task', `You brought back "${t.title}"${t.status === 'todo' && d.task.status !== 'todo' ? ' (to do: start it again when you want)' : ''}`, { projectId: t.projectId, taskId: t.id });
    return null;
  }
  const p = d.project;
  if (P(p.id)) return null;
  const dup = state.projects.find((x) => LOOKUP.sameFolder(x.path, p.path));
  if (dup) return `That folder is now the project "${dup.name}". Remove it first to bring "${p.name}" back.`;
  if (p.demo) p.demo = { ...p.demo, status: 'stopped' }; // C17: nothing of it runs any more
  state.projects.push(p);
  for (const a of d.agents || []) if (!A(a.id)) { const r = TRASH.restoredAgent(a); state.agents.push(r); giveToken(r); }
  for (const k of ['tasks', 'lessons', 'questions', 'merges']) for (const x of d[k] || []) if (!state[k].some((y) => y.id === x.id)) state[k].push(x);
  logEvent('project', `Project "${p.name}" is back, with ${(d.agents || []).length} teammate(s) (stopped) and ${(d.tasks || []).length} task(s)${folderMissing(p) ? `; its folder ${p.path} is missing, so relocate it` : ''}`, { projectId: p.id });
  return null;
}
app.post('/api/trash/:id/restore', (req, res) => {
  const item = state.trash.find((x) => x.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'That is no longer in the trash (deletes are kept for 7 days).' });
  const err = restoreFromTrash(item);
  if (err) return res.status(409).json({ error: err });
  state.trash = state.trash.filter((x) => x !== item);
  pushState(); res.json({ ok: true, kind: item.kind, projectId: item.projectId });
});
// Deletes a trash item for good (the "Delete now" button in Recently deleted).
app.delete('/api/trash/:id', (req, res) => {
  const item = state.trash.find((x) => x.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'That is no longer in the trash.' });
  state.trash = TRASH.without(state.trash, item.id);
  logEvent(item.kind, `You deleted ${item.kind === 'task' ? 'task' : 'project'} "${item.label}" for good`, { projectId: item.projectId });
  pushState(); res.json({ ok: true });
});
// ---------- backups and restore ----------
// Keelfleet copies state.json to backups/ every 10 minutes while it changes (lib/persist.js). These routes list
// them, take one now, download the current state, and restore a backup or a downloaded copy. Tokens are never in it.
const flushState = () => { clearTimeout(life.saveTimer); life.saveTimer = null; writeState(); };
app.get('/api/backups', (req, res) => {
  res.json(PERSIST.listBackups(BACKUP_DIR).map((b) => { let size = 0; try { size = fs.statSync(b.file).size; } catch { /* gone */ } return { name: path.basename(b.file), at: b.mtime, size }; }));
});
app.post('/api/backups', (req, res) => {
  flushState();
  const f = PERSIST.backupState(STATE_FILE, BACKUP_DIR, { everyMs: 0 });
  logEvent('project', 'A backup of Keelfleet\'s state was taken');
  res.json({ name: f ? path.basename(f) : null });
});
app.get('/api/export', (req, res) => {
  res.set('Content-Disposition', `attachment; filename="keelfleet-state-${new Date().toISOString().slice(0, 10)}.json"`);
  res.type('application/json').send(JSON.stringify({ keelfleetExport: 1, exportedAt: now(), ...state }));
});
// { backup: <name from /api/backups> } or { state: <a downloaded copy> }. Every agent is stopped first, and the
// current state is saved as a backup, so a restore can itself be undone from the list.
let restoring = false;
app.post('/api/restore', async (req, res) => {
  if (restoring) return res.status(409).json({ error: 'A restore is already running.' });
  const b = req.body || {};
  let incoming, from;
  if (b.backup) {
    const name = path.basename(String(b.backup));
    if (!/^state-[\w.-]+\.json$/.test(name)) return res.status(400).json({ error: 'Not a backup name.' });
    try { incoming = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, name), 'utf8')); } catch { return res.status(404).json({ error: 'That backup can no longer be read.' }); }
    from = `the backup ${name}`;
  } else { incoming = b.state; from = 'a downloaded copy'; }
  const bad = PERSIST.checkState(incoming); if (bad) return res.status(400).json({ error: bad });
  restoring = true; let before = null;
  try { // S11: nothing else may change anything meanwhile (server-app.js), and if the agents don't stop, or something fails, all stays as it was
    life.restoring = true; await Promise.race([Promise.all(turns.values()), new Promise((r) => setTimeout(r, 15000).unref())]); if (turns.size) return res.status(409).json({ error: 'Keelfleet is busy with a merge. Try again when it is done.' });
    flushState();
    const safety = PERSIST.backupState(STATE_FILE, BACKUP_DIR, { everyMs: 0 });
    for (const a of state.agents) stopAgent(a);
    startQueue.length = 0;
    const end = now() + (Number(process.env.KEELFLEET_RESTORE_WAIT_MS) || 8000);
    while (sessions.size && now() < end) await new Promise((r) => setTimeout(r, 100));
    if (sessions.size) { const l = [...sessions.keys()].map((x) => (A(x) || {}).name).filter(Boolean).join(', '); pushState(); return res.status(409).json({ error: `Nothing was restored: ${l || 'an agent'} didn't stop. The others are stopped. Try again in a moment.` }); }
    for (const p of state.projects) DEMO.stop(p.id);
    const { keelfleetExport: _x, exportedAt: _y, ...rest } = incoming; before = JSON.stringify(state);
    for (const k of Object.keys(state)) delete state[k]; Object.assign(state, emptyState(), JSON.parse(JSON.stringify(rest)));
    PERSIST.ownPlaces(state); normalizeState(); SLIM.pruneState(state, now());
    changes.clear();
    const kept = safety ? path.basename(safety) : null;
    logEvent('project', `Keelfleet's state was restored from ${from}. Every agent is stopped: start them when you're ready.${kept ? ` The state before the restore was saved as the backup ${kept}.` : ''}`);
    flushState();
    broadcast({ type: 'state', state: snapshot() });
    before = null; res.json({ ok: true, safety: kept, projects: state.projects.length });
  } catch (e) {
    if (before) { for (const k of Object.keys(state)) delete state[k]; Object.assign(state, JSON.parse(before)); normalizeState(); flushState(); pushState(); }
    throw Object.assign(new Error(`Nothing was restored: ${e.message}`), { status: 500 });
  } finally { restoring = false; life.restoring = false; }
});
