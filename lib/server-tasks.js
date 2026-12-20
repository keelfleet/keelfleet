// Giving tasks to agents, the line each of them has, and pausing.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { compactCaptain, topOf, currentTask, pauseAgent, startNext, compactStep, resumeOrQueue, freed, unpauseAgent, countGoal, pausedError, assignTask, cancelTask, applyEffort };
const fs = require('fs');
const G = require('./git');
const ENGINESLIB = require('./engines');
const RISK = require('./risk');
const COSTS = require('./costs');
const HANDOFF = require('./handoff');
const FLOW = require('./flow');
const SLICES = require('./slices');
const { A, P, state, now, changes, sessions, isWorking, teamOf, COMPACT_TOKENS } = require('./server-state');
const { logEvent, pushState } = require('./server-push');
const { appendNotes, written, notesFile, memoryFile } = require('./server-files');
const { loadSkills, skillText, taskKinds } = require('./server-skills');
const { takesMail, flush, tell, swapTalk, tellLater } = require('./server-mail');
const { startAgent, stepsApart, runsOn } = require('./server-start');
const { restartOnExit, chatWrite, stopAgent } = require('./server-chat');
const { budgetBlock } = require('./server-usage');
const { endProcs } = require('./server-procs');
const { idleCheck, slicesReady } = require('./server-slices');

// ---------- tasks and the two-stage review ----------
// One task at a time per agent (A5): while one is in progress or in review, the next ones stay "to do", in line.
// byAgent: the teammate who gave it (its lead answers its low-risk requests). A task the human gives the Captain
// is top-level: the Captain manages it, so it doesn't hold up, or wait for, anything (A7, A18).
function assignTask(t, agentId, by = 'You', byAgent = null) {
  const a = A(agentId); if (!a || a.paused || (byAgent && t.top) || SLICES.takeError(t, a, P(a.projectId).git)) return false; // callers check first and explain; this is the safety net
  const p = P(a.projectId);
  t.top = FLOW.wouldBeTop(t, a);
  Object.assign(t, { agentId: a.id, assignedById: byAgent ? byAgent.id : undefined, stage: null, summary: undefined, reviewNote: undefined, approvals: [] }); a.idleTold = undefined;
  const busy = !t.top && FLOW.holding(state.tasks, a.id, t);
  if (!busy && tooMany(t, a)) {
    const n = SLICES.limitOf(p.policy); Object.assign(t, { status: 'todo', queuedAt: now(), waitsFor: 'limit' });
    logEvent('task', `${by} → ${a.name}: ${t.title} (starts when fewer than ${n} are building)`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
    return 'queued';
  }
  if (busy) {
    Object.assign(t, { status: 'todo', queuedAt: now() });
    appendNotes(p, a, `In line, from ${by}: ${t.title} (task ${t.id}). It starts when "${busy.title}" closes.`);
    logEvent('task', `${by} → ${a.name}: ${t.title} (starts after "${busy.title}")`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
    return 'queued';
  }
  beginTask(t, a, by);
  return true;
}
// E5: each task in its own conversation. The last one's history would be read again at every step of the new one.
const FRESH_WAIT_MS = Number(process.env.KEELFLEET_FRESH_WAIT_MS || 15000);
function needsFresh(a, t) {
  if (t.top || a.level === 'manager' || !takesMail(a) || !a.sessionTask || a.sessionTask === t.id) return false;
  const last = state.tasks.find((x) => x.id === a.sessionTask);
  return !last || last.agentId !== a.id || ['done', 'cancelled'].includes(last.status);
}
function taskHandoff(a, t) {
  const p = P(a.projectId); const c = changes.get(a.id); const bullets = (f) => written(f, p).split('\n').map((l) => l.replace(/^\s*[-*]\s+/, '')).filter(Boolean);
  return HANDOFF.taskHandoff({ last: state.tasks.find((x) => x.id === a.sessionTask) || null, files: c ? c.files.map((f) => f.path) : [], notes: bullets(notesFile(p, a)).filter((l) => !/Assigned by|In line, from/.test(l)),
    decisions: sessions.get(a.id) && sessions.get(a.id).chat || a.mode === 'chat' ? [] : bullets(memoryFile(p)), reviewNote: t.reviewNote }); // (in Chat the brief carries the memory)
}
// Ends the old conversation once its turn is over (it may still be reading the answer to crew done), then starts anew.
function freshStart(a) {
  const s = sessions.get(a.id); const since = now(); a.freshFor = (currentTask(a) || {}).id;
  const go = () => {
    const t = currentTask(a); a.freshFor = undefined;
    if (sessions.get(a.id) !== s || s.stopRequested || !t) return;
    const note = taskHandoff(a, t); logEvent('agent', `${a.name} starts "${t.title}" in a new conversation`, { agentId: a.id, projectId: a.projectId });
    restartOnExit(a, s, () => startAgent(a, { task: currentTask(a), note }));
  };
  const timer = setInterval(() => { if (sessions.get(a.id) !== s || !isWorking(s, now(), a) || now() - since > FRESH_WAIT_MS) { clearInterval(timer); if (A(a.id)) go(); } }, 200);
}
// The Captain keeps its conversation; when a goal is finished it is shortened to what matters (its CLI's /compact).
const COMPACT_TURNS = Number(process.env.KEELFLEET_COMPACT_TURNS || 8);
const COMPACT_STEP_TURNS = Number(process.env.KEELFLEET_COMPACT_STEP_TURNS || 4);
// F4: after each approval or merge too, once its conversation is long enough for a summary to pay for itself: by the
// size of its last step when the CLI reports it, else by turns. It waits for the end of the Captain's turn.
function compactStep(pid) {
  const a = RISK.captainOf(teamOf(pid)); const s = a && sessions.get(a.id); if (!s || !s.automated) return;
  if (s.context ? s.context < COMPACT_TOKENS : (a.turns || 0) < COMPACT_STEP_TURNS) return;
  a.compactDue = true; if (!isWorking(s, now(), a) && !s.outbox.length) compactCaptain(a, true);
}
function compactCaptain(a, step = false) {
  const s = a && sessions.get(a.id); if (a) a.compactDue = undefined;
  if (!s || !s.automated || (!step && (a.turns || 0) < COMPACT_TURNS)) return;
  if (s.chat ? !s.chat.adapter.compact : !['claude', 'codex'].includes(a.engine)) return;
  a.turns = 0; s.context = 0; const keep = 'Keep: the team and who is good at what, decisions, conventions, how to run and test, and anything still open.';
  if (!s.chat) { s.outbox.push(a.engine === 'claude' ? `/compact ${keep}` : '/compact'); flush(a); } else chatWrite(s, s.chat.adapter.compact(keep).writes);
  logEvent('agent', `${a.name}'s conversation is shortened for the next ${step ? 'step' : 'goal'}`, { agentId: a.id, projectId: a.projectId });
}
// H7: what this goal costs is counted from here.
function countGoal(t) { const p = P(t.projectId); p.goal = { taskId: t.id, at: now(), base: COSTS.snapshot((p.usage && p.usage.rows) || []) }; }
function beginTask(t, a, by) {
  const fresh = needsFresh(a, t);
  Object.assign(t, { status: 'doing', stage: null, assignedAt: now(), queuedAt: undefined, front: undefined, waitsFor: undefined }); a.idleTold = undefined;
  if (t.top) countGoal(t);
  if (SLICES.isSlice(t) && !t.startedFrom && a.cwd && fs.existsSync(a.cwd)) t.startedFrom = G.head(a.cwd);
  appendNotes(P(a.projectId), a, `Assigned by ${by}: ${t.title} (task ${t.id})${t.detail ? `. ${t.detail}` : ''}`);
  if (sessions.has(a.id) && fresh) freshStart(a);
  else if (sessions.has(a.id)) {
    if (!t.top) a.sessionTask = t.id;
    if (a.cwd && fs.existsSync(a.cwd)) loadSkills(a, P(a.projectId), a.cwd); // approved or changed since its last task
    if (applyEffort(a, t) && !t.top) { /* T3: it starts again with this task */ } else tell(a, t.top ? `New top-level task from the human (id ${t.id}): ${t.title}${t.detail ? `. Details: ${t.detail}` : ''}. Send your plan and the team it needs with crew propose, then end your turn; Keelfleet wakes you when something happens.${skillText(a, t, taskKinds(a, t))}`
      : `New task from ${by} (id ${t.id}): ${t.title}${t.detail ? `. Details: ${t.detail}` : ''}${t.reviewNote ? `. Sent back: ${t.reviewNote}` : ''}. Record it with crew note, do it in your own branch, commit, then run crew done "<summary>".${skillText(a, t, taskKinds(a, t))}`, false, t.top ? { step: 'lead' } : null);
  } else if (t.top && a.step === 'routine' && stepsApart(a)) { const r = swapTalk(a, 'lead'); startAgent(a, { resume: r.resume, task: t }); } else startAgent(a, fresh ? { task: t, note: taskHandoff(a, t) } : { resume: true, task: t });
  logEvent('task', `${by} → ${a.name}: ${t.title}`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
}
// A running agent whose task asks for another effort than it started with: restart it on the same conversation.
function applyEffort(a, t) {
  const s = sessions.get(a.id); const e = runsOn(a, t).effort; if (!s || !s.on || s.on.effort === e) return false;
  if (s.chat && s.chat.adapter.setEffort) { s.chat.adapter.setEffort(ENGINESLIB.codexEffort(e)); s.on.effort = e; return false; }
  if (!['claude', 'codex'].includes(a.engine)) return false;
  restartOnExit(a, s, () => startAgent(a, { resume: true, task: currentTask(a), note: t.reviewNote ? `Sent back: ${t.reviewNote}` : null })); return true;
}
// The agent's current task closed: start the next one in line.
function startNext(a) {
  if (!a || !A(a.id)) return;
  freed(a.projectId); if (a.paused || FLOW.holding(state.tasks, a.id)) return;
  const t = FLOW.nextFor(state.tasks, a.id); if (t && !tooMany(t, a)) beginTask(t, a, 'Keelfleet (next in line)');
}
// G5: at most so many build at once in a project; the rest wait in line.
const tooMany = (t, a) => SLICES.isBuild(t, a) && SLICES.building(state.tasks.filter((x) => x.projectId === a.projectId && x !== t), A).length >= SLICES.limitOf(P(a.projectId).policy);
// Somebody stopped building: whoever waited longest for that starts, and the Captain hears who is idle.
function freed(pid) {
  setImmediate(() => {
    if (!P(pid)) return;
    const waiting = state.tasks.filter((t) => t.projectId === pid && t.status === 'todo' && t.waitsFor === 'limit' && t.queuedAt).sort((x, y) => x.queuedAt - y.queuedAt);
    for (const w of waiting) { const a = A(w.agentId); if (!a || a.paused || FLOW.holding(state.tasks, a.id)) continue; const t = FLOW.nextFor(state.tasks, a.id); if (t && !tooMany(t, a)) beginTask(t, a, 'Keelfleet (next in line)'); }
    idleCheck(pid); pushState();
  });
}
// Back to work on a task (sent back, unblocked, reopened): now, or first in line when the agent is on another one.
function resumeOrQueue(t, a) {
  if (a && !t.top && FLOW.holding(state.tasks, a.id, t)) { Object.assign(t, { status: 'todo', queuedAt: now(), front: true }); return 'queued'; }
  if (a && tooMany(t, a)) { Object.assign(t, { status: 'todo', queuedAt: now(), front: true, waitsFor: 'limit' }); freed(a.projectId); return 'queued'; }
  Object.assign(t, { status: 'doing', queuedAt: undefined, front: undefined }); return 'doing';
}
// The top-level task a teammate's new task belongs to: the Captain's latest one that is open.
function topOf(pid) { return state.tasks.filter((x) => x.projectId === pid && x.top && ['doing', 'blocked'].includes(x.status)).sort((x, y) => (y.assignedAt || 0) - (x.assignedAt || 0))[0] || null; }
function pausedError(a) { return `${a.name} is paused. Unpause it before assigning work.`; }
// ---------- pause / unpause: a paused agent is stopped, stays stopped, and can't be assigned work ----------
function pauseAgent(a, by = 'You') {
  if (a.paused) return false;
  Object.assign(a, { paused: true, pausedBy: by, pausedAt: now() });
  stopAgent(a);
  appendNotes(P(a.projectId), a, `Paused by ${by}. Open tasks stay as they are.`);
  logEvent('agent', `${by} paused ${a.name}`, { agentId: a.id, projectId: a.projectId });
  return true;
}
function unpauseAgent(a, by = 'You') {
  if (!a.paused || budgetBlock(P(a.projectId))) return false;
  Object.assign(a, { paused: false, pausedBy: undefined, pausedAt: undefined });
  startAgent(a, { resume: true, task: currentTask(a), unpause: true, note: `You were paused by your team and are now resumed by ${by}. Check git status and your notes, then continue your task.` });
  logEvent('agent', `${by} unpaused ${a.name}`, { agentId: a.id, projectId: a.projectId });
  return true;
}
function cancelTask(t, by = 'You', reason = '') {
  const a = A(t.agentId); const active = t.status === 'doing';
  Object.assign(t, { status: 'cancelled', stage: null, route: null, reviewerId: null, checks: null, cancelledBy: by, cancelledAt: now(), blockedReason: undefined, blockedBy: undefined, blockedAt: undefined });
  if (a) (active ? tell : tellLater)(a, `${by} cancelled task ${t.id} "${t.title}"${reason ? `: ${reason}` : ''}. Stop working on it; leave your branch as it is.`);
  logEvent('task', `${by} cancelled "${t.title}"`, { projectId: t.projectId, taskId: t.id });
  if (a) endProcs(a, `"${t.title}" was cancelled`);
  if (SLICES.isSlice(t)) slicesReady(t.projectId, t.parentId);
  startNext(a);
}
function currentTask(a) { return state.tasks.filter((x) => x.agentId === a.id && x.status === 'doing').sort((x, y) => (y.assignedAt || 0) - (x.assignedAt || 0))[0]; }
