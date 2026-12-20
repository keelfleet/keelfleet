// Search and filters for tasks, old ones included: one search box (words in the title, description, summary,
// comments, id or assignee) plus who, priority and status. Shared by the browser (served as /taskfilter.js,
// window.KeelfleetTaskFilter) and the tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetTaskFilter = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const DONE_LIMIT = 12; // finished tasks shown on the board before "Show all"
  const STATUSES = [['', 'Any status'], ['open', 'Open (not finished)'], ['todo', 'To do'], ['doing', 'In progress'], ['blocked', 'Blocked'], ['review', 'In review'], ['done', 'Done'], ['cancelled', 'Cancelled']];
  const EMPTY = Object.freeze({ q: '', who: '', priority: '', status: '' });

  const words = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  // Is any filter set?
  const isActive = (f) => !!(f && (words(f.q).length || f.who || f.priority || f.status));
  const finished = (t) => t.status === 'done' || t.status === 'cancelled';

  function statusMatches(t, status) {
    if (!status) return true;
    if (status === 'open') return !finished(t);
    return t.status === status;
  }
  function text(t, agentsById) {
    const a = t.agentId ? agentsById[t.agentId] : null;
    return [t.id, t.title, t.detail, t.summary, t.reviewNote, t.createdBy, a && a.name, t.approvedBy,
      ...(t.comments || []).map((c) => `${c.by || ''} ${c.text || ''}`)].filter(Boolean).join('\n').toLowerCase();
  }
  // f: { q, who (an agent id, or 'none' for unassigned), priority, status }.
  function matches(t, f, agentsById = {}) {
    if (f.who === 'none' ? !!t.agentId : f.who && t.agentId !== f.who) return false;
    if (f.priority && (t.priority || 'medium') !== f.priority) return false;
    if (!statusMatches(t, f.status)) return false;
    const w = words(f.q); if (!w.length) return true;
    const hay = text(t, agentsById);
    return w.every((x) => hay.includes(x));
  }
  const filterTasks = (tasks, f, agentsById = {}) => (isActive(f) ? tasks.filter((t) => matches(t, f, agentsById)) : tasks);

  // When a task was finished (or cancelled), for "newest first" in the Done column.
  const finishedAt = (t) => t.doneAt || t.cancelledAt || t.createdAt || 0;
  // The Done column: newest first, the first `limit` unless all are wanted. Returns { shown, hidden }.
  function doneColumn(list, { showAll = false, limit = DONE_LIMIT } = {}) {
    const sorted = [...list].sort((a, b) => finishedAt(b) - finishedAt(a));
    return showAll ? { shown: sorted, hidden: 0 } : { shown: sorted.slice(0, limit), hidden: Math.max(0, sorted.length - limit) };
  }
  // A short summary of the filters, e.g. "3 of 40 tasks match".
  const summary = (n, total) => `${n} of ${total} task${total === 1 ? '' : 's'} match${n === 1 ? 'es' : ''}`;

  return { DONE_LIMIT, STATUSES, EMPTY, isActive, matches, filterTasks, doneColumn, finishedAt, summary };
}));
