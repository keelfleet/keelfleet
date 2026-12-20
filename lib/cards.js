// Task cards for the Simple view: what a card shows and what dropping it somewhere means.
// Shared by the browser (served as /cards.js, window.KeelfleetCards) and the server and tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetCards = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // Board columns, in order. key = the column; status = what the server stores for it.
  const COLUMNS = [
    { key: 'todo', label: 'To do', status: 'todo' },
    { key: 'progress', label: 'In progress', status: 'doing' },
    { key: 'blocked', label: 'Blocked', status: 'blocked' },
    { key: 'review', label: 'In review', status: 'review' },
    { key: 'done', label: 'Done', status: 'done' },
  ];
  const PRIORITIES = ['high', 'medium', 'low'];
  const PRIORITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
  const STATUS_LABEL = { todo: 'To do', progress: 'In progress', blocked: 'Blocked', review: 'In review', done: 'Done' };
  // Which column a task is in. A task in progress whose agent is blocked (permission, question, usage
  // limit…) shows as blocked too, so the board matches the agent's status line.
  function columnOf(t, agent) {
    if (t.status === 'done' || t.status === 'cancelled') return 'done';
    if (t.status === 'review') return 'review';
    if (t.status === 'blocked') return 'blocked';
    if (t.status === 'doing' && t.top) return 'progress'; // the Captain manages it: its own questions don't block it (A7)
    if (t.status === 'doing') return agent && agent.statusLine && agent.statusLine.state === 'blocked' ? 'blocked' : 'progress';
    return 'todo';
  }
  // Waiting for the human: their approval, or their OK to merge (A22).
  const waitsForYou = (t) => t.status === 'review' && !(t.checks || []).length && (t.stage === 'human' || t.stage === 'merge' || !t.stage);
  function statusText(t, column) {
    if (t.status === 'cancelled') return 'Cancelled';
    if (waitsForYou(t)) return 'Waiting for you';
    if (t.top && t.status === 'doing') return 'Managing';
    return STATUS_LABEL[column];
  }
  // One short extra line: where it is in line, or that finished work isn't in the main branch yet.
  function noteOf(t, agent) {
    if (t.status === 'review' && t.stage === 'merge') return 'Approved: merge it into the main branch';
    if (t.status === 'review' && t.stage === 'integrate') return 'Slice finished: waits for the others';
    if (t.status === 'review' && t.stage === 'integrated') return 'Slice merged: reviewed with the others';
    if (t.status === 'todo' && t.queuedAt && t.waitsFor === 'limit') return 'Starts when a builder is free (Team settings)';
    if (t.status === 'todo' && t.queuedAt) return `Next in line for ${agent ? agent.name : 'its teammate'}`;
    if (t.status === 'done' && !t.top && agent && agent.isolate && agent.changes && agent.changes.commits > 0) return 'Not merged yet';
    return null;
  }
  const priorityOf = (t) => (PRIORITIES.includes(t.priority) ? t.priority : 'medium');

  // Everything a card shows, as plain data. agentsById: { id: agent }.
  function cardView(t, agentsById = {}) {
    const agent = t.agentId ? agentsById[t.agentId] : null;
    const column = columnOf(t, agent);
    const priority = priorityOf(t);
    const cancelled = t.status === 'cancelled';
    return {
      id: t.id,
      title: String(t.title || '').trim() || 'Untitled task',
      assignee: agent ? agent.name : 'Unassigned',
      assigned: !!agent,
      column,
      status: statusText(t, column),
      you: waitsForYou(t),
      note: noteOf(t, agent),
      owns: t.owns || null,
      clash: (t.clashes || []).length ? `Also claimed by ${t.clashes.map((c) => `${c.agent || 'another slice'} (${c.files.join(', ')})`).join('; ')}` : null,
      skills: (t.skills || []).length ? `Skills used: ${t.skills.map((s) => `${s.name}${agent && s.by === agent.name ? '' : ` (${s.by})`}`).join(', ')}` : null,
      priority,
      priorityLabel: PRIORITY_LABEL[priority],
      // shown as a small count; the text itself is in the details dialog
      comments: t.commentCount != null ? t.commentCount : (t.comments || []).length,
      hasDescription: !!String(t.detail || '').trim(),
      cancelled,
      label: `${String(t.title || '').trim() || 'Untitled task'}. ${agent ? `Assigned to ${agent.name}` : 'Unassigned'}. ${statusText(t, column)}. ${PRIORITY_LABEL[priority]} priority.`,
    };
  }

  // Cards grouped by column, highest priority first, then newest.
  function board(tasks, agentsById = {}) {
    const rank = { high: 0, medium: 1, low: 2 };
    const cols = Object.fromEntries(COLUMNS.map((c) => [c.key, []]));
    for (const t of tasks) { const v = cardView(t, agentsById); cols[v.column].push({ v, t }); }
    for (const k of Object.keys(cols)) {
      cols[k] = cols[k].sort((a, b) => rank[a.v.priority] - rank[b.v.priority] || (b.t.createdAt || 0) - (a.t.createdAt || 0)).map((x) => x.v);
    }
    return cols;
  }

  // The server update for dropping a card on a column, or null when nothing changes.
  function dropOnColumn(view, columnKey) {
    if (view.column === columnKey) return null;
    const col = COLUMNS.find((c) => c.key === columnKey);
    return col ? { status: col.status } : null;
  }
  // The server update for dropping a card on a teammate (or on "Unassigned": agentId null).
  function dropOnAgent(t, agentId) {
    if ((t.agentId || null) === (agentId || null)) return null;
    return { agentId: agentId || null };
  }

  // M1: the Developer view's board shows every server status, so blocked and cancelled tasks never vanish.
  // Cancelled appears only when there is one. Newest first in each column.
  const DEV_COLUMNS = [['todo', 'To do'], ['doing', 'In progress'], ['blocked', 'Blocked'], ['review', 'In review'], ['done', 'Done'], ['cancelled', 'Cancelled']];
  function devColumns(tasks) {
    return DEV_COLUMNS.map(([status, label]) => ({ status, label, tasks: tasks.filter((t) => t.status === status).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)) }))
      .filter((c) => c.status !== 'cancelled' || c.tasks.length);
  }

  return { waitsForYou, COLUMNS, DEV_COLUMNS, devColumns, PRIORITIES, PRIORITY_LABEL, STATUS_LABEL, columnOf, cardView, board, dropOnColumn, dropOnAgent };
}));
