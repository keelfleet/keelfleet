// Undo for deletes: a deleted task, or a project removed from Keelfleet (its folder kept), is kept in state.trash
// for a week so it can be restored. Pure functions, unit-tested in test/trash.test.js.

const KEEP_MS = 7 * 864e5;
const MAX_ITEMS = 50;

// The trash without items older than KEEP_MS, and at most MAX_ITEMS (the newest).
function prune(trash = [], now = Date.now()) {
  return trash.filter((x) => now - x.at < KEEP_MS).slice(-MAX_ITEMS);
}
// Adds an item: { id, kind: 'task' | 'project', at, label, projectId, data }. Returns the new trash.
const add = (trash, item, now = Date.now()) => prune([...(trash || []), item], now);

// What the browser is sent about each item: never its data.
const summary = (x) => ({ id: x.id, kind: x.kind, at: x.at, label: x.label, projectId: x.projectId, until: x.at + KEEP_MS,
  ...(x.kind === 'project' && x.data && x.data.project ? { path: x.data.project.path } : {}) });
// The trash without one item (deleting it for good).
const without = (trash, id) => (trash || []).filter((x) => x.id !== id);

// A deleted task, as it comes back. Its agent was told to stop working on it, so unfinished work returns to
// "to do" (still assigned, not started): nothing restarts behind your back. Finished tasks come back as they were.
function restoredTask(t) {
  if (t.status === 'done' || t.status === 'cancelled' || t.status === 'todo') return { ...t };
  return { ...t, status: 'todo', stage: null, route: null, reviewerId: null, checks: null, risk: null, blockedReason: undefined };
}

// Agents of a removed project, as they come back: stopped, with no session state.
const restoredAgent = (a) => ({ ...a, status: 'stopped', queued: false, switching: undefined, freshFor: undefined, lastError: undefined, limitHit: undefined, hasRun: !!a.hasRun });

module.exports = { prune, add, summary, without, restoredTask, restoredAgent, KEEP_MS, MAX_ITEMS };
