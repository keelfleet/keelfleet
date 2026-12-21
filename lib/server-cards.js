// Routes for tasks, questions, permission requests and merges: one place for their status and edits.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { addComment, unassignTask, setTaskStatus, startMailed, resolveTeammate };
const path = require('path');
const FLOW = require('./flow');
const { PRIORITIES: TASK_PRIORITIES } = require('./cards');
const VERDICTS = require('./verdicts');
const LESSONS = require('./lessons');
const SLICES = require('./slices');
const PLAIN = require('./plainfile');
const { now, A, P, id, state, stamp, teamOf, slug } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState } = require('./server-push');
const { appendNotes, keelfleetDir } = require('./server-files');
const { tell } = require('./server-mail');
const { startAgent } = require('./server-start');
const { fullCommand } = require('./server-requests');
const { wakeCaptain, answerPrompt } = require('./server-captain');
const { inTurn } = require('./server-branches');
const { startNext, resumeOrQueue, pausedError, assignTask, currentTask } = require('./server-tasks');
const { approveTask, rejectTask, reopenTask, routeFinishedTask, pendingChecks, checkNames, routed, approvalSig } = require('./server-review');
const { slicesReady } = require('./server-slices');
const { lateOf, lateText, lastLeft, runFinalMerge, approveLesson, leftText, doMerge, checkFinished, sigOf } = require('./server-merge');
const { toTrash } = require('./server-backups');
const { forgetTreeItem } = require('./server-docs');

const STALE = 'This changed while you looked at it, so nothing was approved. Look at it again, then press the button.';
const TASK_STATUSES = ['todo', 'doing', 'blocked', 'review', 'done'];
function addComment(t, by, role, text) { t.comments = t.comments || []; const c = { by, role, text: String(text).slice(0, 4000), at: now() }; t.comments.push(c); return c; }

// Take a task off its agent. It goes back to "to do" unless it is finished.
function unassignTask(t, by = 'You', next = true) {
  const prev = A(t.agentId); if (!prev) { t.agentId = null; return; }
  t.agentId = null;
  if (!['done', 'cancelled'].includes(t.status)) Object.assign(t, { status: 'todo', stage: null, route: null, reviewerId: null, checks: null, risk: null, queuedAt: undefined, front: undefined, blockedReason: undefined, blockedBy: undefined, blockedAt: undefined });
  tell(prev, `${by} took task ${t.id} "${t.title}" off you. Stop working on it; run crew tasks to see what is open.`);
  appendNotes(P(prev.projectId), prev, `Unassigned by ${by}: ${t.title}`);
  logEvent('task', `${by} unassigned ${prev.name} from "${t.title}"`, { projectId: t.projectId, taskId: t.id, agentId: prev.id });
  if (next) startNext(prev);
}

// Move a task to a status. Returns an error message, or null when done.
function setTaskStatus(t, status, by = 'You', note = '', end = null) {
  if (!TASK_STATUSES.includes(status)) return `unknown status "${status}"`;
  if (status === t.status) return null;
  const a = A(t.agentId);
  switch (status) {
    case 'done': approveTask(t, by, false, end); return null;
    case 'todo':
      Object.assign(t, { status: 'todo', stage: null, route: null, reviewerId: null, checks: null, risk: null, queuedAt: undefined, front: undefined, blockedReason: undefined, blockedBy: undefined, blockedAt: undefined });
      if (a) tell(a, `${by} moved task ${t.id} "${t.title}" back to "to do". Pause work on it until it is started again.`);
      logEvent('task', `${by} moved "${t.title}" to to do`, { projectId: t.projectId, taskId: t.id });
      startNext(a);
      return null;
    case 'doing':
      if (!a) return 'Assign someone before starting this task.';
      if (t.status === 'review') { rejectTask(t, by, note || 'moved back to in progress'); return null; }
      if (t.status === 'blocked') {
        Object.assign(t, { blockedReason: undefined, blockedBy: undefined, blockedAt: undefined });
        const where = resumeOrQueue(t, a);
        tell(a, `Task ${t.id} "${t.title}" is unblocked by ${by}${note ? `: ${note}` : ''}. ${where === 'queued' ? 'It is first in line after your current task.' : 'Carry on with it.'}`);
        logEvent('task', `${by} unblocked "${t.title}"`, { projectId: t.projectId, taskId: t.id, agentId: a.id });
        return null;
      }
      if (a.paused) return pausedError(a);
      if (t.status === 'done') return reopenTask(t, by, note);
      if (assignTask(t, a.id, by) === 'queued') t.front = true; // you want it next
      return null;
    case 'blocked':
      Object.assign(t, { status: 'blocked', stage: null, route: null, reviewerId: null, checks: null, blockedReason: note || `blocked by ${by}`, blockedBy: by, blockedAt: now() });
      if (a) tell(a, `${by} marked task ${t.id} "${t.title}" blocked${note ? `: ${note}` : ''}. Pause work on it until it is unblocked.`);
      logEvent('task', `${by} marked "${t.title}" blocked${note ? ` (${note})` : ''}`, { projectId: t.projectId, taskId: t.id });
      wakeCaptain(t.projectId, `Task ${t.id} "${t.title}"${a ? ` (${a.name})` : ''} was marked blocked by ${by}${note ? `: ${note}` : ''}.`, a && a.level === 'manager' ? a.id : null);
      startNext(a);
      return null;
    case 'review':
      if (!a) return 'Assign someone before sending this task to review.';
      t.summary = t.summary || note || `Moved to review by ${by}`; t.reviewRequestedAt = now(); t.approvals = [];
      t.status = 'review'; t.stage = 'checks'; t.stageAt = now(); t.checks = null; t.risk = null; t.blockedReason = undefined; t.blockedBy = undefined; t.blockedAt = undefined;
      logEvent('task', `${by} moved "${t.title}" to review`, { projectId: t.projectId, taskId: t.id });
      routeFinishedTask(t);
      return null;
  }
  return null;
}

app.post('/api/tasks', (req, res) => {
  const { projectId, title, detail, agentId, priority } = req.body || {};
  const p = P(projectId);
  const name = String(title || '').trim();
  if (!p || !name) return res.status(400).json({ error: 'project and title required' });
  if (priority !== undefined && !TASK_PRIORITIES.includes(priority)) return res.status(400).json({ error: 'priority must be high, medium or low' });
  const who = agentId ? A(agentId) : null;
  if (agentId && (!who || who.projectId !== projectId)) return res.status(400).json({ error: 'unknown teammate' });
  if (who && who.paused) return res.status(409).json({ error: pausedError(who) });
  const t = { id: id(), projectId, title: name, detail: String(detail || ''), priority: priority || 'medium', agentId: null, status: 'todo', createdBy: 'You', createdAt: now(), comments: [], approvals: [] };
  state.tasks.push(t);
  logEvent('task', `Task created: ${name}`, { projectId, taskId: t.id });
  if (who) assignTask(t, who.id);
  pushState(); res.json(t);
});
// One task in full (the snapshot sends only its latest comments: M6).
app.get('/api/tasks/:id', (req, res) => { const t = state.tasks.find((x) => x.id === req.params.id); if (!t) return res.status(404).json({ error: 'no such task' }); res.json(t); });
app.patch('/api/tasks/:id', (req, res) => {
  const t = state.tasks.find((x) => x.id === req.params.id); if (!t) return res.status(404).end();
  // Approving a top-level task looks at every branch first and may merge them, so it takes its turn. All checks come after that.
  const to = A((req.body || {}).agentId); const top = t.top || FLOW.wouldBeTop(t, to); // also when this very request makes it the Captain's
  if ((req.body || {}).status !== 'done' || !top) return patchTask(t, req, res); const p = P(t.projectId);
  return inTurn(p.id, async () => patchTask(t, req, res, await lastLeft(p, null, t)));
});
async function patchTask(t, req, res, end = null) {
  if (!state.tasks.includes(t)) return res.status(404).end();
  const b = req.body || {};
  // check everything first, so a bad request changes nothing
  if (b.title !== undefined && !String(b.title).trim()) return res.status(400).json({ error: 'title required' });
  if (b.priority !== undefined && !TASK_PRIORITIES.includes(b.priority)) return res.status(400).json({ error: 'priority must be high, medium or low' });
  if (b.status !== undefined && !TASK_STATUSES.includes(b.status)) return res.status(400).json({ error: `status must be one of ${TASK_STATUSES.join(', ')}` });
  const who = b.agentId ? A(b.agentId) : null;
  if (b.agentId && (!who || who.projectId !== t.projectId)) return res.status(400).json({ error: 'unknown teammate' });
  { const no = who && who.id !== t.agentId && SLICES.takeError(t, who, P(who.projectId).git); if (no) return res.status(409).json({ error: no }); }
  if (who && who.id !== t.agentId && who.paused) return res.status(409).json({ error: pausedError(who) });
  if (b.status === 'done' && t.status === 'review' && b.sig !== approvalSig(t)) return res.status(409).json({ error: b.sig === undefined ? 'This approval doesn\'t say what it is for, so nothing was approved. Reload the page and look at the task again.' : STALE, stale: true }); // it counts only for the state you saw
  if (t.status === 'cancelled' && (b.status || b.agentId)) return res.status(409).json({ error: 'This task was cancelled.' });
  const unassign = 'agentId' in b && !b.agentId;
  const finalAgent = unassign ? null : who ? who.id : t.agentId;
  // starting a to-do (or reopening a done task) hands it to the agent: not while it is paused
  if (b.status === 'doing' && ['todo', 'done'].includes(t.status) && A(finalAgent) && A(finalAgent).paused) return res.status(409).json({ error: pausedError(A(finalAgent)) });
  if (['doing', 'review'].includes(b.status) && !finalAgent) return res.status(409).json({ error: b.status === 'doing' ? 'Assign someone before starting this task.' : 'Assign someone before sending this task to review.' });
  // Q02: whatever the new status would be refused for is found here, before anything is changed
  if (b.status === 'doing' && t.status !== 'doing' && t.status !== 'review' && A(finalAgent) && A(finalAgent).paused) return res.status(409).json({ error: pausedError(A(finalAgent)) });

  // A9: approving over an open FAIL is yours to decide, but never by accident.
  const fails = b.status === 'done' && t.status !== 'done' ? VERDICTS.openFails(t) : [];
  if (fails.length && b.confirm !== true) return res.status(409).json({ error: `${fails.map((f) => `${f.by} posted: ${String(f.text).slice(0, 300)}`).join('\n')}\n\nApprove it anyway?`, needsConfirm: true });
  const checking = b.status === 'done' && t.status !== 'done' ? pendingChecks(t) : [];
  if (checking.length && b.confirm !== true) return res.status(409).json({ error: `${checkNames(checking)} ${checking.length === 1 ? 'is' : 'are'} still checking this task.\n\nApprove it anyway?`, needsConfirm: true });
  const late = b.status === 'done' && b.merge === true && t.status !== 'done' && end ? lateText(end.left) : ''; // S06: "approve and merge" goes for what was reviewed
  if (late && b.confirm !== true) return res.status(409).json({ error: `${late}.\n\nApprove and merge them anyway?`, needsConfirm: true });
  if (fails.length) addComment(t, 'You', 'Human', 'Approved although a check failed.').settles = true;

  if (b.title !== undefined) t.title = String(b.title).trim();
  if (b.detail !== undefined) t.detail = String(b.detail);
  if (b.priority !== undefined && b.priority !== t.priority) { t.priority = b.priority; logEvent('task', `"${t.title}" is now ${b.priority} priority`, { projectId: t.projectId, taskId: t.id }); }
  if (unassign && t.agentId) unassignTask(t, 'You');
  else if (who && who.id !== t.agentId) { if (t.agentId) unassignTask(t, 'You'); assignTask(t, who.id); } // assigning starts the work, as everywhere in Keelfleet
  if (b.status && b.status !== t.status) { const err = setTaskStatus(t, b.status, 'You', String(b.note || ''), end); if (err) return res.status(409).json({ error: err }); if (b.status === 'review') await routed(t); }
  // "Approve and merge": the two steps of finishing a top-level task in one press.
  if (b.status === 'done' && b.merge === true && t.stage === 'merge') {
    const m = state.merges.find((x) => x.taskId === t.id && x.kind === 'final' && x.status === 'open');
    const r = m ? await runFinalMerge(P(t.projectId), m) : {};
    pushState(); if (r.error) return res.status(409).json({ error: `The task is approved, but not merged yet: ${r.error}`, approved: true, left: r.left });
  }
  pushState(); res.json(t);
}
// A22: approve several finished tasks at once. Ones with an open FAIL are left for you to look at.
// sigs: { <task id>: its signature as you saw it }. One that is missing or old refuses them all.
app.post('/api/projects/:id/approve-all', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const sigs = (req.body && req.body.sigs) || {}; const want = Array.isArray(req.body && req.body.ids) ? new Set(req.body.ids) : null;
  return inTurn(p.id, async () => {
  const approved = []; const skipped = []; const waits = (x) => state.tasks.includes(x) && x.status === 'review' && x.stage === 'human';
  const list = state.tasks.filter((x) => x.projectId === p.id && waits(x) && (!want || want.has(x.id))); const as = (t) => Object.hasOwn(sigs, t.id) && sigs[t.id] === approvalSig(t);
  const old = list.filter((t) => !as(t)); if (old.length) return res.status(409).json({ error: `${old.map((t) => `"${t.title}"`).join(', ')} changed since you looked, or the request doesn't say what you saw. Nothing was approved: look again.`, stale: true });
  for (const t of list) {
    const end = t.top ? await lastLeft(p) : null; if (!waits(t)) continue; if (!as(t)) { skipped.push({ id: t.id, title: t.title, why: 'it changed meanwhile' }); continue; }
    if (VERDICTS.openFails(t).length) { skipped.push({ id: t.id, title: t.title, why: 'a check failed' }); continue; }
    if (pendingChecks(t).length) { skipped.push({ id: t.id, title: t.title, why: 'it is still being checked' }); continue; }
    approveTask(t, 'You', false, end); approved.push({ id: t.id, title: t.title });
  }
  pushState(); res.json({ approved, skipped });
  });
});
app.delete('/api/projects/:id/allow/:rule', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const r = (p.allow || []).find((x) => x.id === req.params.rule); if (!r) return res.status(404).json({ error: 'No such rule.' });
  p.allow = p.allow.filter((x) => x !== r);
  logEvent('permission', `You stopped always allowing: ${r.command.slice(0, 160)}`, { projectId: p.id });
  pushState(); res.json({ ok: true });
});
app.post('/api/tasks/:id/comments', (req, res) => {
  const t = state.tasks.find((x) => x.id === req.params.id); if (!t) return res.status(404).end();
  const text = String((req.body && req.body.text) || '').trim(); if (!text) return res.status(400).json({ error: 'comment required' });
  addComment(t, 'You', 'Human', text);
  try { const p = P(t.projectId); if (p) PLAIN.append(path.join(keelfleetDir(p), 'reviews', `${t.id}.md`), `- [${stamp()}] You: ${text}\n`, p.path); } catch { /* ignore */ }
  logEvent('task', `You commented on "${t.title}": ${text.slice(0, 120)}`, { projectId: t.projectId, taskId: t.id });
  const a = A(t.agentId); if (a && !['done', 'cancelled'].includes(t.status)) tell(a, `The human commented on task ${t.id} "${t.title}": ${text}`);
  pushState(); res.json(t);
});
// M2: deleting a task tells the agent working on it, closes its merge request, and is logged.
app.delete('/api/tasks/:id', (req, res) => {
  const t = state.tasks.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'No such task.' });
  forgetTreeItem(t.projectId, `t:${t.id}`);
  state.tasks = state.tasks.filter((x) => x !== t);
  const a = A(t.agentId);
  if (a && !['done', 'cancelled'].includes(t.status)) {
    tell(a, `The human deleted task ${t.id} "${t.title}". Stop working on it and leave its changes as they are; wait for your next task.`);
    appendNotes(P(a.projectId), a, `Task ${t.id} "${t.title}" was deleted by the human.`);
  }
  for (const m of state.merges) if (m.taskId === t.id && m.status === 'open') Object.assign(m, { status: 'closed', closedWhy: 'task deleted', decidedAt: now() });
  if (SLICES.isSlice(t)) slicesReady(t.projectId, t.parentId);
  startNext(a);
  const undo = toTrash('task', t.title, t.projectId, { task: t });
  logEvent('task', `You deleted "${t.title}"${a ? ` (${a.name}'s task)` : ''}`, { projectId: t.projectId, agentId: a ? a.id : undefined });
  pushState(); res.json({ ok: true, undo });
});

app.post('/api/lessons/:id/:action', (req, res) => {
  const l = state.lessons.find((x) => x.id === req.params.id); if (!l || l.status !== 'pending') return res.status(404).end();
  if (req.body && req.body.text) l.text = String(req.body.text);
  if (req.body && ['role', 'project'].includes(req.body.scope)) l.scope = req.body.scope;
  // A20: a lesson that breaks the safety rules is never saved, edited or not.
  if (req.params.action === 'approve') { const bad = LESSONS.conflicts(l.text); if (bad.length) return res.status(409).json({ error: `This lesson breaks the safety rules (${bad.join(', ')}), so it can't be saved. Change its text, or reject it.` }); }
  if (req.params.action === 'approve') approveLesson(l);
  else { l.status = 'rejected'; l.decidedAt = now(); logEvent('learning', `Lesson rejected: ${l.text}`, { projectId: l.projectId }); }
  pushState(); res.json({ ok: true });
});
// The message is in the agent's mailbox: start it, so it is delivered. False when it has none (no mailbox for it).
function startMailed(a) { if (!a.mailbox || !a.mailbox.length) return false; startAgent(a, { resume: true, task: currentTask(a) }); return true; }
app.post('/api/questions/:id/answer', (req, res) => {
  const q = state.questions.find((x) => x.id === req.params.id); if (!q) return res.status(404).end();
  const text = String((req.body && req.body.text) || '').trim(); if (!text) return res.status(400).json({ error: 'answer required' });
  if (q.status !== 'open') return res.status(409).json({ error: 'That question was answered or closed already.' });
  q.status = 'answered'; q.answer = text; q.answeredAt = now();
  const a = A(q.agentId);
  if (a) {
    appendNotes(P(a.projectId), a, `Q: ${q.text} | A (from human): ${text}`);
    const answer = `Answer from the human to your question "${q.text}": ${text}`;
    // L9: a stopped agent is restarted with the answer typed in, not only written to its notes.
    if (!tell(a, answer, false, { step: q.step || 'lead' }) && !startMailed(a)) startAgent(a, { resume: true, task: currentTask(a), note: answer });
  }
  logEvent('message', `You answered ${a ? a.name : 'an agent'}: ${text.slice(0, 140)}`, { projectId: q.projectId, agentId: q.agentId });
  pushState(); res.json({ ok: true });
});
app.get('/api/prompts/:id/command', (req, res) => { // F7: all of it, for the card
  const pr = state.prompts.find((x) => x.id === req.params.id); const text = pr && fullCommand(pr);
  if (!text) return res.status(404).json({ error: 'The whole command is no longer kept.' });
  res.json({ command: text });
});
app.post('/api/prompts/:id/answer', (req, res) => {
  const pr = state.prompts.find((x) => x.id === req.params.id && x.status === 'open');
  if (!pr) return res.status(404).json({ error: 'That request is no longer open.' });
  let option = String((req.body && req.body.option) || '');
  if (option === 'always') { // A14: allow it now, and this exact command in this project from now on
    if (!pr.always || !pr.command) return res.status(400).json({ error: "This request can't be always allowed." });
    const p = P(pr.projectId); p.allow = p.allow || [];
    if (!p.allow.some((r) => r.command === pr.command)) p.allow = [...p.allow, { id: id(), command: pr.command, risk: pr.risk, agentName: pr.agentName, at: now() }].slice(-200);
    logEvent('permission', `You always allow in this project: ${pr.command.slice(0, 160)}`, { projectId: p.id });
    option = '1';
  }
  if (option !== 'deny' && !pr.options.some((o) => o.n === option)) return res.status(400).json({ error: 'unknown option' });
  const n = answerPrompt(pr, option, 'You');
  res.json({ ok: true, applied: n });
});
app.post('/api/merges/:id/:action', (req, res) => {
  const m = state.merges.find((x) => x.id === req.params.id && x.status === 'open'); if (!m) return res.status(404).end();
  return inTurn(m.projectId, () => decideMerge(m, req, res));
});
async function decideMerge(m, req, res) {
  if (!state.merges.includes(m) || m.status !== 'open') return res.status(409).json({ error: 'This was decided already.' }); // pressed twice, or in two windows
  const a = A(m.agentId); const p = P(m.projectId); const sig = req.body && req.body.sig;
  const shown = m.sig || m.tip; // needed on every approval. Without one on the card, the steps below put it there first.
  if (req.params.action === 'approve' && m.kind === 'final' && !shown && p) { const { left } = await lastLeft(p); m.branches = left; m.sig = sigOf(left); pushState(); return res.status(409).json({ error: STALE, stale: true }); }
  if (req.params.action === 'approve' && shown && sig !== shown) return res.status(409).json({ error: 'This request changed while you looked at it: there are new commits. Look at it again, then press Merge.', stale: true }); // S06
  if (m.kind === 'final') {
    if (!p) return res.status(409).json({ error: 'the project is gone' });
    if (req.params.action === 'approve') {
      const r = await runFinalMerge(p, m, req.body && req.body.into ? String(req.body.into) : ''); pushState();
      return r.error ? res.status(409).json(r) : res.json(r);
    }
    m.status = 'declined'; m.decidedAt = now(); p.mergeDeclined = m.sig;
    const t = state.tasks.find((x) => x.id === m.taskId);
    if (t && t.stage === 'merge') rejectTask(t, 'You', (req.body && req.body.note) || 'the merge into the main branch was declined');
    logEvent('merge', `You declined the merge into the main branch. Not merged: ${m.branches.map(leftText).join(', ')}`, { projectId: p.id });
    pushState(); return res.json({ ok: true });
  }
  if (req.params.action === 'approve') {
    if (!a || !p) return res.status(409).json({ error: 'agent or project is gone' });
    if (!m.tip) { const { tip, late } = await lateOf(p, a); if (tip) { Object.assign(m, { tip, late }); pushState(); } return res.status(409).json({ error: tip ? 'This request didn\'t say which commit it is about. It does now: look at the branch again, then press Merge.' : `${a.name}'s branch can't be read, so nothing was merged.`, stale: !!tip }); } // S06
    const r = await doMerge(p, a, req.body && req.body.into, m.tip); if (r.stale) { Object.assign(m, { tip: r.tip, late: (await lateOf(p, a)).late }); pushState(); } if (r.error) return res.status(409).json(r);
    m.status = 'merged'; m.decidedAt = now();
    setImmediate(() => checkFinished(p));
    const mgr = A(m.requestedById); if (mgr) tell(mgr, `The human merged ${a.name}'s branch for task ${m.taskId} into ${r.target}.`);
  } else {
    m.status = 'declined'; m.decidedAt = now();
    const mgr = A(m.requestedById); if (mgr) tell(mgr, `The human declined the merge request for task ${m.taskId}${req.body && req.body.note ? `: ${req.body.note}` : ''}.`);
    logEvent('merge', `Merge declined for ${a ? a.name : '?'}'s branch`, { projectId: m.projectId });
  }
  pushState(); res.json({ ok: true });
}

function resolveTeammate(pid, name) {
  const team = teamOf(pid);
  const exact = team.filter((x) => x.name.toLowerCase() === name.toLowerCase());
  const key = slug(name);
  const matches = exact.length ? exact : team.filter((x) => x.slug === key);
  if (!matches.length) return { error: `No teammate named "${name}". Run crew team to see names.` };
  if (matches.length > 1) return { error: `"${name}" is ambiguous: ${matches.map((x) => x.name).join(', ')}. Use the exact name.` };
  return { target: matches[0] };
}
