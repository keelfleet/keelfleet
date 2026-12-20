// Waking the Captain, what happens when a turn ends, and the commands you type to the Captain.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { closePrompts, turnEnded, answerPrompt, wakeCaptain, closeAgentRequests, runCaptainCommands, newsText };
const path = require('path');
const SC = require('./screen');
const ST = require('./status');
const RISK = require('./risk');
const CAPTAIN = require('./captain');
const HB = require('./heartbeat');
const LOOKUP = require('./lookup');
const APPROVERS = require('./approvers');
const SLICES = require('./slices');
const QUOTA = require('./quota');
const PLAIN = require('./plainfile');
const { madeByAgents, teamOf, news, state, now, A, sessions, isWorking, WORKING_WINDOW_MS, P, stamp, id } = require('./server-state');
const { pushState, logEvent } = require('./server-push');
const { keelfleetDir } = require('./server-files');
const { tell } = require('./server-mail');
const { startAgent } = require('./server-start');
const { settleChatPrompt, chatWrite } = require('./server-chat');
const { fullCommand } = require('./server-requests');
const { cancelTask, pausedError, topOf, assignTask, startNext, pauseAgent, unpauseAgent, currentTask } = require('./server-tasks');
const { releaseReviews, reviewTwice } = require('./server-review');
const { idleCheck } = require('./server-slices');
const { addComment, unassignTask, setTaskStatus } = require('./server-cards');

// ---------- waking the Captain (A11) ----------
// News the Captain would otherwise have to poll for, gathered for a moment and sent as one message.
const WAKE_MS = Number(process.env.KEELFLEET_WAKE_MS || 2500);
function newsText(n) { return n.lines.length === 1 ? `News: ${n.lines[0]}` : `News from the team:\n${n.lines.map((l) => `- ${l}`).join('\n')}`; }
function wakeCaptain(pid, text, exceptId = null, step = null) {
  const cap = RISK.captainOf(teamOf(pid)); if (!cap || cap.id === exceptId) return;
  const n = news.get(pid) || { lines: [] }; if (step) n.step = step;
  if (!n.lines.includes(text)) n.lines.push(text);
  clearTimeout(n.timer);
  n.timer = setTimeout(() => { news.delete(pid); const c = RISK.captainOf(teamOf(pid)); if (c) tell(c, newsText(n), false, n.step ? { step: n.step } : null); }, WAKE_MS);
  news.set(pid, n);
}
// L6: an agent that is removed can't answer or merge: close its open questions and merge requests.
function closeAgentRequests(a, why) {
  for (const q of state.questions) if (q.agentId === a.id && q.status === 'open') Object.assign(q, { status: 'closed', closedWhy: why, closedAt: now() });
  for (const m of state.merges) if (m.agentId === a.id && m.status === 'open') {
    Object.assign(m, { status: 'closed', closedWhy: why, decidedAt: now() });
    const mgr = A(m.requestedById); if (mgr && mgr.id !== a.id) tell(mgr, `The merge request for task ${m.taskId} was closed: ${a.name} was removed.`);
  }
}
function closePrompts(agentId, why) {
  let changed = false;
  for (const pr of state.prompts) if (pr.agentId === agentId && pr.status === 'open') {
    pr.status = 'closed'; pr.closedWhy = why; pr.closedAt = now(); changed = true;
    if (pr.chatEvent) settleChatPrompt(pr, { status: 'closed', closedWhy: why });
  }
  if (changed) pushState();
}
// Answer a prompt by pressing its option key; applies to every open prompt with the same request.
// who: the teammate answering, which only reaches the requests it may answer; you (no who) reach the ones on the same card.
function answerPrompt(pr, option, by, who = null, why = '') {
  const targets = state.prompts.filter((x) => x.status === 'open' && x.key === pr.key && x.projectId === pr.projectId && (who ? !APPROVERS.mayAnswer(x, who) : x.routedTo === pr.routedTo)); // only the requests that were on the card you answered
  for (const t of targets) {
    const s = sessions.get(t.agentId);
    if (!s) { Object.assign(t, { status: 'closed', closedWhy: 'agent stopped', closedAt: now() }); continue; } // nobody left to answer
    const whole = !who && option !== 'deny' && fullCommand(t); if (whole) (s.youAllowed = s.youAllowed || new Set()).add(whole);
    Object.assign(t, { status: 'answered', answer: option, answeredBy: by, closedAt: now(), answerWhy: why || undefined });
    if (s.chat) { // a chat agent: answer through its CLI's protocol
      const key = s.chat.pending.get(t.id);
      if (key) { s.chat.pending.delete(t.id); chatWrite(s, s.chat.adapter.answer(key, option !== 'deny', by, why).writes); }
      if (t.chatEvent) settleChatPrompt(t, { status: 'answered', answer: option === 'deny' ? 'Denied' : 'Allowed', by, answerWhy: why || undefined });
      continue;
    }
    if (option === 'deny') s.term.write('\x1b');
    else if (t.nav) {
      const cur = t.options.findIndex((o) => o.selected); const want = t.options.findIndex((o) => o.n === String(option));
      const d = want - (cur < 0 ? 0 : cur);
      s.term.write((d > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(d)));
      setTimeout(() => { if (sessions.has(t.agentId)) s.term.write('\r'); }, 300);
    } else {
      s.term.write(String(option));
      const sig = s.block && s.block.key;
      setTimeout(() => { const s2 = sessions.get(t.agentId); if (s2 && s2.block && s2.block.key === sig) s2.term.write('\r'); }, 1200);
    }
  }
  const label = option === 'deny' ? 'denied' : `option ${option}${(pr.options.find((o) => o.n === String(option)) || {}).label ? ` (${pr.options.find((o) => o.n === String(option)).label})` : ''}`;
  logEvent('permission', `${by} answered "${pr.question}" with ${label}${why ? ` (${why.slice(0, 160)})` : ''} for ${targets.map((t) => t.agentName).join(', ')}`, { projectId: pr.projectId });
  pushState();
  return targets.length;
}
// ---------- when a turn ends (E6, lib/heartbeat.js): the only thing that wakes anyone besides real events ----------
function turnEnded(a, s) {
  setImmediate(() => idleCheck(a.projectId));
  if (!A(a.id) || a.paused || a.switching || a.limitHit || a.freshFor || s.stopRequested || s.onExitOnce || (s.chat && s.chat.adapter.queued) || s.outbox.length) return;
  const own = (k) => state[k].filter((x) => x.projectId === a.projectId);
  for (const n of HB.afterTurn({ agent: a, team: teamOf(a.projectId), tasks: own('tasks'), prompts: own('prompts'), questions: own('questions'), startedAt: s.turnAt || null, said: s.lastSaid })) {
    const t = state.tasks.find((x) => x.id === n.taskId); if (!t || (t.told || []).includes(n.key)) continue;
    t.told = [...(t.told || []), n.key].slice(-10);
    if (n.to === 'captain') wakeCaptain(a.projectId, n.text); else tell(a, n.text, false, { task: t.id, stage: t.stage });
  }
}
// A terminal doesn't say when a turn ends: Keelfleet watches its screen go quiet. (Local: no model is asked.)
setInterval(() => {
  releaseReviews();
  for (const a of state.agents) {
    const s = sessions.get(a.id); if (!s || s.chat || !s.automated || !s.ready || s.block || s.typing) continue;
    // Answered and quiet again: it was read, also when nothing new appears on the screen to say so.
    if (s.unread && s.unread.length && s.lastOutputAt > s.unread[0].at && !ST.busyScreen(SC.screenText(s.screen))) s.unread = s.unread.filter((u) => now() - u.at < 1500 || s.lastOutputAt <= u.at);
    const w = isWorking(s, now(), a); if (w && !s.wasWorking) s.turnAt = now();
    if (!w && s.wasWorking && now() - s.lastOutputAt < 3 * WORKING_WINDOW_MS) turnEnded(a, s);
    s.wasWorking = w;
  }
}, 1000).unref();
// ---------- Captain commands (crew cmd; parsing in lib/captain.js) ----------
// Runs each command and logs it as a Captain comment on the task card it touches. Returns result lines.
function runCaptainCommands(cap, text) {
  const team = teamOf(cap.projectId);
  const { commands, errors } = CAPTAIN.parse(text, team.map((x) => x.name));
  const out = errors.map((e) => `✗ ${e}`);
  const byName = (n) => team.find((x) => x.name.toLowerCase() === String(n).toLowerCase());
  const findTask = (tid) => { const m = LOOKUP.matchTasks(state.tasks, cap.projectId, tid); return m.length === 1 ? m[0] : null; };
  const note = (t, msg) => { addComment(t, cap.name, 'Captain', msg); try { PLAIN.append(path.join(keelfleetDir(P(cap.projectId)), 'reviews', `${t.id}.md`), `- [${stamp()}] ${cap.name} (Captain): ${msg}\n`, P(cap.projectId).path); } catch { /* ignore */ } };
  const open = (x, statuses = ['todo', 'doing', 'blocked']) => state.tasks.filter((t) => t.agentId === x.id && statuses.includes(t.status));
  const topOnly = (t) => `"${t.title}" is the human's own task for you: only they hand it to somebody else or cancel it.`; // N08: else it would end without their approval
  for (const c of commands) {
    const many = c.taskId && LOOKUP.ambiguous(LOOKUP.matchTasks(state.tasks, cap.projectId, c.taskId), c.taskId);
    if (many) { out.push(`✗ ${many}`); continue; } // L12: never guess which task was meant
    const who = c.agent ? byName(c.agent) : null;
    if (c.kind === 'cancel') {
      const t = findTask(c.taskId);
      if (!t) { out.push(`✗ cancel ${c.taskId}: no such task. Run crew tasks.`); continue; }
      if (['done', 'cancelled'].includes(t.status)) { out.push(`✗ cancel ${t.id}: "${t.title}" is already ${t.status}.`); continue; }
      if (t.top) { out.push(`✗ ${topOnly(t)}`); continue; }
      cancelTask(t, cap.name); note(t, 'Cancelled this task.');
      out.push(`✓ Cancelled ${t.id} "${t.title}".`); continue;
    }
    if (!who) { out.push(`✗ No teammate called "${c.agent}".`); continue; }
    if (c.kind === 'assign') {
      if (who.id === cap.id) { out.push('✗ Assign work to a teammate, not yourself.'); continue; }
      if (who.paused) { out.push(`✗ ${pausedError(who)} Use @${who.name} resume.`); continue; }
      const no = c.taskId ? SLICES.takeError(findTask(c.taskId), who, P(cap.projectId).git) : reviewTwice(who, c.title); if (no) { out.push(`✗ ${no}`); continue; }
      const full = c.taskId ? null : QUOTA.taskError(madeByAgents(cap.projectId)); if (full) { out.push(`✗ ${full}`); continue; }
      let t;
      if (c.taskId) {
        t = findTask(c.taskId);
        if (!t) { out.push(`✗ @${who.name} ${c.taskId}: no such task. Run crew tasks.`); continue; }
        if (['done', 'cancelled'].includes(t.status)) { out.push(`✗ "${t.title}" is already ${t.status}.`); continue; }
        if (t.top) { out.push(`✗ ${topOnly(t)} Create a task for ${who.name} instead: @${who.name} <title>.`); continue; }
        if (t.agentId === who.id && t.status === 'doing') { out.push(`• ${who.name} is already on ${t.id} "${t.title}".`); continue; }
        if (t.agentId === who.id && t.status === 'todo' && t.queuedAt) { t.front = true; out.push(`• ${t.id} "${t.title}" is next in line for ${who.name}.`); continue; }
        if (t.agentId && t.agentId !== who.id) unassignTask(t, cap.name);
      } else {
        t = { id: id(), projectId: cap.projectId, title: c.title.slice(0, 200), detail: '', priority: 'medium', agentId: null, status: 'todo', createdBy: cap.name, createdAt: now(), comments: [], approvals: [], parentId: (topOf(cap.projectId) || {}).id };
        state.tasks.push(t);
        logEvent('task', `${cap.name} created task: ${t.title}`, { projectId: t.projectId, taskId: t.id, agentId: cap.id });
      }
      const how = assignTask(t, who.id, cap.name, cap); note(t, `Assigned to ${who.name}.`);
      out.push(`✓ ${c.taskId ? 'Assigned' : 'Created and assigned'} ${t.id} "${t.title}" to ${who.name}.${how === 'queued' ? ' It starts when their current task closes.' : ''}`); continue;
    }
    if (c.kind === 'unassign') {
      let list = open(who).filter((t) => !t.top);
      if (c.taskId) { const t = findTask(c.taskId); list = t && t.agentId === who.id && list.includes(t) ? [t] : []; }
      if (!list.length) { out.push(`• ${who.name} has no ${c.taskId ? `open task ${c.taskId}` : 'open tasks'} to take off.`); continue; }
      for (const t of list) { unassignTask(t, cap.name, false); note(t, `Unassigned ${who.name} (standby).`); }
      startNext(who);
      out.push(`✓ ${who.name} is on standby; unassigned ${list.map((t) => `${t.id} "${t.title}"`).join(', ')}.`); continue;
    }
    if (c.kind === 'pause') {
      if (who.id === cap.id) { out.push("✗ You can't pause yourself; the human can."); continue; }
      if (who.level === 'manager') { out.push(`✗ ${who.name} is a manager; only the human can pause them.`); continue; }
      if (!pauseAgent(who, cap.name)) { out.push(`• ${who.name} is already paused.`); continue; }
      for (const t of open(who, ['todo', 'doing', 'blocked', 'review'])) note(t, `Paused ${who.name}.`);
      out.push(`✓ Paused ${who.name}. It stays stopped and can't be assigned work until you write @${who.name} resume.`); continue;
    }
    // unpause / resume
    if (who.paused) {
      unpauseAgent(who, cap.name);
      for (const t of open(who, ['todo', 'doing', 'blocked', 'review'])) note(t, `Unpaused ${who.name}.`);
      out.push(`✓ Unpaused ${who.name}; it is starting again.`); continue;
    }
    if (c.kind === 'unpause') { out.push(`• ${who.name} is not paused.`); continue; }
    // resume a teammate that isn't paused: unblock it
    const blocked = open(who, ['blocked']);
    const doing = open(who, ['doing']);
    for (const t of blocked) { setTaskStatus(t, 'doing', cap.name, 'blocker resolved'); note(t, `Unblocked ${who.name}; resuming.`); }
    if (!blocked.length && doing.length) { tell(who, `${cap.name} says your blocker is resolved: resume task ${doing[0].id} "${doing[0].title}".`); note(doing[0], `Told ${who.name} to resume.`); }
    if (!sessions.has(who.id) && (blocked.length || doing.length)) startAgent(who, { resume: true, task: currentTask(who) });
    out.push(blocked.length || doing.length ? `✓ ${who.name} resumes ${[...blocked, ...doing].slice(0, 3).map((t) => `${t.id} "${t.title}"`).join(', ')}.` : `• ${who.name} is not paused or blocked and has no task to resume.`);
  }
  return out;
}
