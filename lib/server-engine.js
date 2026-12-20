// Switching an agent to another engine, and reading the screen of one in a terminal.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { switchEngine };
const fs = require('fs');
const path = require('path');
const G = require('./git');
const SC = require('./screen');
const ST = require('./status');
const MODELS = require('./models');
const HANDOFF = require('./handoff');
const PLAIN = require('./plainfile');
const { ENGINES, sessions, now, A, CHATLOG, state, P } = require('./server-state');
const { logEvent, pushState } = require('./server-push');
const { notesFile, memoryFile, branchOf, keelfleetDir, appendNotes } = require('./server-files');
const { startAgent } = require('./server-start');
const { chatInterrupt, restartOnExit, stopAgent } = require('./server-chat');
const { closePrompts } = require('./server-captain');
const { currentTask } = require('./server-tasks');

// The new engine can't resume the old one's chat, so Keelfleet writes a hand-off into the agent's notes
// (current task + the last lines of its screen) and briefs the new engine to continue from there.
// model: the model to use on the new engine ('' = its default; model names don't carry across engines).
// Move an agent to another engine, at a safe point: a turn that is running gets a moment to finish, then it is
// interrupted. The agent keeps its name, role, level, tasks, branch and folder; the new CLI starts there with the
// normal brief and a handoff note. No session, model, setting or credential of the old engine goes along.
const SWITCH_WAIT_MS = Number(process.env.KEELFLEET_SWITCH_WAIT_MS || 30000);
function switchEngine(a, engine, by = 'You', model = '') {
  if (!ENGINES[engine]) throw new Error(`unknown engine ${engine}`);
  if (a.engine === engine) { if (!a.switching) return false; a.switching = undefined; logEvent('agent', `${a.name} stays on ${ENGINES[engine].label}`, { agentId: a.id, projectId: a.projectId }); pushState(); return true; }
  const s = sessions.get(a.id);
  const busy = () => sessions.get(a.id) === s && s && !s.stopRequested && !a.limitHit && (s.chat ? s.working && !s.chat.pending.size : ST.busyScreen(SC.screenText(s.screen)));
  if (!busy()) { a.switching = undefined; moveEngine(a, engine, by, model); return true; }
  const job = { to: engine, label: ENGINES[engine].label, at: now() };
  a.switching = job;
  logEvent('agent', `${a.name} moves to ${job.label} when its current turn ends`, { agentId: a.id, projectId: a.projectId });
  let interruptedAt = 0;
  const timer = setInterval(() => {
    if (!A(a.id) || a.switching !== job) return clearInterval(timer);
    if (busy()) {
      if (!interruptedAt && now() - job.at >= SWITCH_WAIT_MS) { interruptedAt = now(); if (s.chat) chatInterrupt(a, s); else s.term.write('\x1b'); }
      if (!interruptedAt || now() - interruptedAt < 3000) return;
    }
    clearInterval(timer); a.switching = undefined; moveEngine(a, engine, by, model);
  }, 250);
  pushState();
  return true;
}
// What the next engine needs to know, as a file in .keelfleet/handoffs and as its first message.
function writeHandoff(a, p, { from, to, by, task }) {
  const cwd = a.cwd && fs.existsSync(a.cwd) ? a.cwd : null; const base = a.baseBranch && a.baseBranch !== 'HEAD' ? a.baseBranch : null;
  const git = (...args) => { if (!cwd || !p.git) return []; const r = G.tryGit(cwd, args); return r.ok ? r.out.split('\n').map((l) => l.trimEnd()).filter(Boolean) : []; };
  const said = CHATLOG.get(a.id).filter((e) => e.type === 'message' && e.role === 'agent').pop();
  let notes = ''; try { notes = PLAIN.read(notesFile(p, a), p.path).trim().split('\n').slice(-25).join('\n'); } catch { /* none yet */ }
  let remembered = []; try { remembered = PLAIN.read(memoryFile(p), p.path).split('\n').filter((l) => l.includes(`_(${a.name}, `)).slice(-20).map((l) => l.replace(/^- /, '')); } catch { /* none */ }
  const t = now();
  const text = HANDOFF.handoffNote({ name: a.name, from, to, by, at: new Date(t).toLocaleString(), task, said: said && said.text, notes, remembered,
    queued: state.tasks.filter((x) => x.agentId === a.id && x.status === 'todo' && x !== task), branch: a.isolate ? branchOf(a) : null,
    commits: git('log', '--oneline', '--no-decorate', '-15', ...(a.isolate && base ? [`${G.refOf(base)}..HEAD`] : [])), uncommitted: git('status', '--short').slice(0, 60),
    questions: state.questions.filter((x) => x.agentId === a.id && x.status === 'open').map((x) => x.text) });
  const dir = path.join(keelfleetDir(p), 'handoffs'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, HANDOFF.fileName(a.slug, t)); PLAIN.write(file, text, p.path);
  return { file, text };
}
function moveEngine(a, engine, by, model) {
  if (!A(a.id)) return;
  const p = P(a.projectId); const s = sessions.get(a.id);
  const was = (ENGINES[a.engine] || {}).label || (a.engine === 'custom' ? 'a custom command' : a.engine); const to = ENGINES[engine].label;
  const task = currentTask(a);
  let note = null;
  try {
    const h = writeHandoff(a, p, { from: was, to, by, task }); a.handoff = h.file;
    note = `HAND-OFF: you were moved from ${was} to ${to}, in the same folder and branch. Carry on from this note (also at ${h.file}); check git status and git log first.\n\n${h.text}`;
  } catch (e) { console.error('handoff note:', e.message); }
  appendNotes(p, a, `HAND-OFF: switched from ${was} to ${to} by ${by}.${task ? ` Current task ${task.id}: ${task.title}.` : ''}${a.handoff ? ` Handoff note: ${path.relative(p.path, a.handoff)}` : ''}`);
  const wasLive = !!s || a.queued;
  // C4: it stays in Chat when the new engine has one. The old engine's chat trouble doesn't follow it.
  if (a.chatFallback) a.mode = 'chat';
  Object.assign(a, { engine, hasRun: false, limitHit: undefined, model: MODELS.cleanModel(model), chatSession: undefined, talks: undefined, step: undefined, lastRunMode: undefined, chatFallback: undefined, chatNote: undefined, command: undefined, lastError: undefined });
  closePrompts(a.id, 'engine switched');
  logEvent('agent', `${a.name} moved from ${was} to ${to} by ${by}`, { agentId: a.id, projectId: a.projectId });
  if (wasLive) {
    a.handoffNote = note || undefined; const restart = () => startAgent(a, { task: task || null });
    if (s) restartOnExit(a, s, restart); else { stopAgent(a); restart(); }
  } else if (note) a.handoffNote = note; // delivered when it is started
  pushState();
}
