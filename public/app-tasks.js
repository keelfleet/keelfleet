// The task board, its filters, and the dialog of one task.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- task search and filters (lib/taskfilter.js): one filter per project, shared by both views ----------
const TF = window.KeelfleetTaskFilter;
let taskFilter = { ...TF.EMPTY }, filterPid = null, showAllDone = false;
function curFilter() { if (filterPid !== projectId) { filterPid = projectId; taskFilter = { ...TF.EMPTY }; showAllDone = false; } return taskFilter; }
function setFilter(patch) { taskFilter = { ...curFilter(), ...patch }; boardSig = ''; devBoardSig = ''; renderBoard(); if (view === 'dev') renderTasks(); }
// Fills a view's filter controls (ids <prefix>-tf-q, -who, -priority, -status, -clear, -count) and keeps them in step.
function syncFilterControls(prefix, shown, total) {
  const f = curFilter(); const q = $(`#${prefix}-tf-q`); if (!q) return;
  const fill = (sel, options, value) => {
    const sig = JSON.stringify(options);
    if (sel.dataset.sig !== sig) { sel.dataset.sig = sig; sel.replaceChildren(...options.map(([v, label]) => el('option', { value: v }, label))); }
    if (sel.value !== value) sel.value = value;
  };
  if (document.activeElement !== q && q.value !== f.q) q.value = f.q;
  fill($(`#${prefix}-tf-who`), [['', 'Anyone'], ['none', 'Unassigned'], ...agents().map((a) => [a.id, a.name])], f.who);
  fill($(`#${prefix}-tf-priority`), [['', 'Any priority'], ...C.PRIORITIES.map((p) => [p, `${C.PRIORITY_LABEL[p]} priority`])], f.priority);
  fill($(`#${prefix}-tf-status`), TF.STATUSES, f.status);
  const on = TF.isActive(f);
  $(`#${prefix}-tf-clear`).hidden = !on;
  setText($(`#${prefix}-tf-count`), on ? TF.summary(shown, total) : '');
}
function wireFilterControls(prefix) {
  $(`#${prefix}-tf-q`).addEventListener('input', (e) => setFilter({ q: e.target.value }));
  for (const k of ['who', 'priority', 'status']) $(`#${prefix}-tf-${k}`).addEventListener('change', (e) => setFilter({ [k]: e.target.value }));
  $(`#${prefix}-tf-clear`).addEventListener('click', () => { setFilter({ ...TF.EMPTY }); $(`#${prefix}-tf-q`).focus(); });
}
wireFilterControls('s');
const TASK_MIME = 'application/x-keelfleet-task';
let dragTask = null; let boardSig = '';
const projectTasks = () => S.tasks.filter((t) => t.projectId === projectId);
const agentMap = () => Object.fromEntries(agents().map((a) => [a.id, a]));
// KF-F11: an approval says which state of the task you saw.
function patchTask(id, body) { if (body.status === 'done') body = { sig: (S.tasks.find((t) => t.id === id) || {}).sig, ...body }; return api('PATCH', `/api/tasks/${id}`, body).catch(oops); }
function droppable(node, onDrop) {
  node.addEventListener('dragover', (e) => { if (dragTask) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; node.classList.add('drop-on'); } });
  node.addEventListener('dragleave', (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove('drop-on'); });
  node.addEventListener('drop', (e) => { e.preventDefault(); node.classList.remove('drop-on'); const id = e.dataTransfer.getData(TASK_MIME) || dragTask; dragTask = null; const t = S.tasks.find((x) => x.id === id); if (t) onDrop(t); });
  return node;
}
function taskCard(v) {
  return el('div', { class: `task-card prio-${v.priority}${v.cancelled ? ' cancelled' : ''}`, role: 'button', tabindex: '0', draggable: 'true', 'data-task-id': v.id, 'aria-label': v.label,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTaskDialog(v.id); } },
    ondragstart: (e) => { dragTask = v.id; e.dataTransfer.setData(TASK_MIME, v.id); e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); },
    ondragend: (e) => { dragTask = null; e.currentTarget.classList.remove('dragging'); document.querySelectorAll('.drop-on').forEach((n) => n.classList.remove('drop-on')); if (boardSig === 'stale') renderBoard(); },
    onclick: () => openTaskDialog(v.id) },
    el('span', { class: 'tc-title' }, v.title),
    el('span', { class: 'tc-meta' },
      el('span', { class: `tc-who${v.assigned ? '' : ' none'}` }, v.assignee),
      el('span', { class: `tc-status ${v.you ? 'you' : v.column}` }, v.status), v.note ? el('span', { class: 'tc-note muted small' }, v.note) : null, v.owns ? el('span', { class: 'tc-owns muted small mono' }, v.owns.join(', ')) : null, v.clash ? el('span', { class: 'tc-clash small perm-reason' }, v.clash) : null, v.skills ? el('span', { class: 'tc-skills muted small' }, v.skills) : null,
      el('span', { class: `tc-prio ${v.priority}` }, v.priorityLabel),
      v.comments ? el('span', { class: 'tc-count', title: `${v.comments} comment${v.comments > 1 ? 's' : ''}` }, `💬 ${v.comments}`) : null));
}

// Task dialog: create (no id) or edit.
let dlgTaskId = null; let dlgTaskSig; // the state of a finished task when you opened it
function fillSelect(sel, options, value) { sel.replaceChildren(...options.map(([v, label, disabled]) => el('option', { value: v, disabled: !!disabled && v !== value }, label))); sel.value = value; }
function openTaskDialog(id) {
  const t = id ? S.tasks.find((x) => x.id === id) : null;
  if (id && !t) return;
  dlgTaskId = id || null; dlgTaskSig = id ? (S.tasks.find((x) => x.id === id) || {}).sig : undefined;
  const v = t ? C.cardView(t, agentMap()) : null;
  $('#tk-title').textContent = t ? `Task ${t.id}` : 'New task';
  $('#tk-name').value = t ? t.title : '';
  fillSelect($('#tk-agent'), [['', 'Unassigned'], ...agents().map((a) => [a.id, `${a.name} (${a.roleLabel})${a.paused ? ', paused' : ''}`, a.paused])], t && t.agentId ? t.agentId : '');
  fillSelect($('#tk-status'), C.COLUMNS.map((c) => [c.status, c.label]), t ? (t.status === 'cancelled' ? 'done' : t.status) : 'todo');
  $('#tk-status').disabled = !t || (v && v.cancelled); // a new card starts in "to do" (or in progress once assigned)
  fillSelect($('#tk-priority'), C.PRIORITIES.map((p) => [p, C.PRIORITY_LABEL[p]]), t ? (t.priority || 'medium') : 'medium');
  $('#tk-detail').value = t ? t.detail || '' : ''; $('#tk-comment').value = '';
  $('#tk-err').textContent = '';
  $('#tk-delete').hidden = !t; $('#tk-reopen').hidden = !t || t.status !== 'done';
  $('#tk-comments-wrap').hidden = !t;
  renderTaskComments();
  $('#dlg-task').showModal(); $('#tk-name').focus();
}
let fullComments = {};
// M11: what the human needs to approve a review: its risk and why, who approved it so far, and the latest comments.
const riskName = (level) => (level === 'large' ? 'Large change' : `${level[0].toUpperCase()}${level.slice(1)} risk`);
function reviewFacts(t) {
  const r = t.risk;
  const risk = r ? el('div', { class: `risk risk-${r.level}` }, el('b', {}, riskName(r.level)), r.reasons && r.reasons.length ? `: ${r.reasons.join('; ')}` : '')
    : el('div', { class: 'risk muted small' }, 'Risk not rated yet');
  const ok = (t.approvals || []).map((x) => x.by || x.name).filter(Boolean);
  const latest = (t.comments || []).slice(-2);
  return el('div', { class: 'review-facts' }, risk, t.disputed ? el('div', { class: 'disputed' }, t.disputed.text) : null,
    ok.length ? el('div', { class: 'muted small' }, `Approved so far by ${ok.join(', ')}`) : null,
    ...latest.map((c) => el('div', { class: 'muted small' }, `💬 ${c.by}: ${String(c.text).slice(0, 200)}`)));
}
function renderTaskComments() {
  const t = dlgTaskId && S.tasks.find((x) => x.id === dlgTaskId); if (!t) return;
  // The state push carries only the latest comments; load them all once per new comment count.
  let list = t.comments || [];
  if (t.commentCount > list.length) {
    if (fullComments.id === t.id && fullComments.count === t.commentCount) list = fullComments.list;
    else if (fullComments.loading !== `${t.id}:${t.commentCount}`) {
      fullComments.loading = `${t.id}:${t.commentCount}`;
      api('GET', `/api/tasks/${t.id}`).then((full) => { fullComments = { id: t.id, count: t.commentCount, list: full.comments || [] }; if (dlgTaskId === t.id) renderTaskComments(); }).catch(() => { fullComments.loading = null; });
    }
  }
  const extra = [t.summary ? el('div', { class: 'tk-comment' }, el('b', {}, 'Summary'), ` ${t.summary}`) : null, t.blockedReason && t.status === 'blocked' ? el('div', { class: 'tk-comment' }, el('b', {}, 'Blocked'), ` ${t.blockedReason}`) : null, t.reviewNote ? el('div', { class: 'tk-comment' }, el('b', {}, 'Sent back'), ` ${t.reviewNote}`) : null];
  $('#tk-comments').replaceChildren(...extra, ...(list.length ? list.map((c) => el('div', { class: 'tk-comment' }, el('b', {}, c.by), c.verdict ? el('span', { class: `risk-badge ${c.verdict === 'fail' ? 'high' : 'low'}` }, c.verdict.toUpperCase()) : null, c.at ? el('time', { class: 'muted small' }, ` ${time(c.at)}`) : null, el('div', {}, c.text), c.checks || c.probes != null ? el('div', { class: 'muted small' }, [c.checks, c.probes != null ? `probe scripts run: ${c.probes}` : null].filter(Boolean).join(' · ')) : null)) : [el('div', { class: 'muted small' }, 'No comments yet.')]));
}
$('#s-new-card').onclick = () => { if (!proj()) return; openTaskDialog(null); };
$('#tk-close').onclick = $('#tk-cancel').onclick = () => $('#dlg-task').close();
$('#tk-form').onsubmit = once($('#tk-form'), async () => {
  const id = dlgTaskId; // you may close this dialog and open another task before the answer is there
  const title = $('#tk-name').value.trim(); if (!title) { $('#tk-err').textContent = 'A title is required.'; $('#tk-name').focus(); return; }
  const body = { title, detail: $('#tk-detail').value, priority: $('#tk-priority').value };
  try {
    if (!id) await api('POST', '/api/tasks', { projectId, ...body, agentId: $('#tk-agent').value || null });
    else {
      const t = S.tasks.find((x) => x.id === id) || {};
      const agentId = $('#tk-agent').value || null; const status = $('#tk-status').value;
      if ((t.agentId || null) !== agentId) body.agentId = agentId;
      if (!$('#tk-status').disabled && status !== t.status) { body.status = status; if (status === 'done') body.sig = dlgTaskSig; }
      try { await api('PATCH', `/api/tasks/${id}`, body); }
      catch (err) { if (!(err.data && err.data.needsConfirm)) throw err; if (!confirm(err.message)) return; await api('PATCH', `/api/tasks/${id}`, { ...body, confirm: true }); }
    }
    if (dlgTaskId === id) $('#dlg-task').close();
  } catch (err) { if (dlgTaskId === id && $('#dlg-task').open) $('#tk-err').textContent = err.message; else oops(err); }
});
$('#tk-reopen').onclick = async () => {
  const note = prompt('What needs fixing? Its teammate is told, and it goes back to work.'); if (note === null || !dlgTaskId) return;
  try { await api('PATCH', `/api/tasks/${dlgTaskId}`, { status: 'doing', note }); $('#dlg-task').close(); } catch (err) { $('#tk-err').textContent = err.message; }
};
$('#tk-comment-form').onsubmit = once($('#tk-comment-form'), async () => {
  const raw = $('#tk-comment').value; const text = raw.trim(); const id = dlgTaskId; if (!text || !id) return;
  try { await api('POST', `/api/tasks/${id}/comments`, { text }); if (dlgTaskId === id) clearSent($('#tk-comment'), raw); } catch (err) { $('#tk-err').textContent = err.message; }
});

const DR = window.KeelfleetDrafts;
