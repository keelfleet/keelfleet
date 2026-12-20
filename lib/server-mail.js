// Talking to agents: messages, the mailbox of one who doesn't run, the outbox of one who is busy, and their logs.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { takesMail, tell, swapTalk, appendLog, deliverMail, flush, returnMail, takeMail, mailText, sendItems, tellLater, post, forgetLogs, readScrollback, stillMatters, flushAllLogs };
const fs = require('fs');
const path = require('path');
const { ROLES } = require('./roles');
const CHAT = require('./chat');
const SC = require('./screen');
const SECRETS = require('./secrets');
const HANDOFF = require('./handoff');
const { LOG_DIR, SCROLLBACK_BYTES, LOG_MAX_BYTES, now, sessions, CHATLOG, ENGINES, A, save, state, COMPACT_TOKENS, P, teamOf } = require('./server-state');
const { logEvent, pushState } = require('./server-push');
const { stepsApart, runsOn, startAgent } = require('./server-start');
const { chatEmit, restartOnExit, chatSend } = require('./server-chat');
const { compactCaptain, topOf } = require('./server-tasks');
const { turnOver, stageText } = require('./server-review');

function readScrollback(agentId) {
  flushLog(agentId);
  const f = path.join(LOG_DIR, `${agentId}.log`);
  if (!fs.existsSync(f)) return '';
  const size = fs.statSync(f).size;
  const start = Math.max(0, size - SCROLLBACK_BYTES);
  const fd = fs.openSync(f, 'r'); const buf = Buffer.alloc(size - start);
  fs.readSync(fd, buf, 0, buf.length, start); fs.closeSync(fd);
  return buf.toString('utf8');
}
// Terminal output is collected and written every LOG_FLUSH_MS instead of once per chunk (M5); the file's size
// is tracked in memory rather than read back after every write.
const LOG_FLUSH_MS = 200;
const logBufs = new Map(), logSizes = new Map();
let logErrorShown = false;
function appendLog(agentId, data) {
  let b = logBufs.get(agentId);
  if (!b) { b = []; logBufs.set(agentId, b); setTimeout(() => flushLog(agentId), LOG_FLUSH_MS); }
  b.push(data);
}
function flushLog(agentId) {
  const b = logBufs.get(agentId); if (!b) return;
  logBufs.delete(agentId);
  const f = path.join(LOG_DIR, `${agentId}.log`); const text = b.join('');
  try {
    fs.appendFileSync(f, text, { mode: SECRETS.FILE_MODE });
    let size = logSizes.has(agentId) ? logSizes.get(agentId) + Buffer.byteLength(text) : fs.statSync(f).size;
    if (size > LOG_MAX_BYTES) { fs.writeFileSync(f, readScrollback(agentId), { mode: SECRETS.FILE_MODE }); size = fs.statSync(f).size; }
    logSizes.set(agentId, size);
  } catch (e) {
    // A full disk must not stop the server (M8); say so once.
    if (!logErrorShown) { logErrorShown = true; logEvent('error', `Keelfleet couldn't write terminal logs to ${LOG_DIR}: ${e.message}`); }
  }
}
function flushAllLogs() { for (const aid of [...logBufs.keys()]) flushLog(aid); }
// Remove an agent's terminal log once its CLI has exited (the exit writes the screen file).
function forgetLogs(aid, waitUntil = now() + 5000) {
  if (sessions.has(aid) && now() < waitUntil) return void setTimeout(() => forgetLogs(aid, waitUntil), 100);
  logBufs.delete(aid); logSizes.delete(aid);
  for (const ext of ['log', 'screen']) fs.rmSync(path.join(LOG_DIR, `${aid}.${ext}`), { force: true });
  CHATLOG.forget(aid);
}

// Type a message into an agent: never while a prompt is on screen or before the CLI is ready.
// A message for an agent that isn't running, or that stops before reading it, waits in its mailbox (a.mailbox,
// saved with the state) and is delivered when it starts again (A12). Returns true when it was sent now.
// ref: { prompt } or { task, stage }: what the message is about, so it isn't delivered once that is settled.
const MAILBOX_MAX = 40;
function takesMail(a) { return ['claude', 'codex', 'gemini'].includes(a.engine) || (a.engine !== 'custom' && !!ENGINES[a.engine] && ENGINES[a.engine].automated === true); }
function post(a, text, manual = false, ref = null) {
  if (!A(a.id) || !takesMail(a)) return false;
  a.mailbox = [...(a.mailbox || []), { text: String(text).slice(0, 8000), manual, at: now(), ref: ref || undefined }].slice(-MAILBOX_MAX);
  save();
  return true;
}
function stillMatters(m) {
  if (m.ref && m.ref.prompt) return state.prompts.some((x) => x.id === m.ref.prompt && x.status === 'open');
  if (m.ref && m.ref.task) return state.tasks.some((x) => x.id === m.ref.task && x.status === 'review' && x.stage === m.ref.stage);
  return true;
}
function takeMail(a) { const m = (a.mailbox || []).filter(stillMatters); a.mailbox = undefined; return m; }
function mailText(items) { return items.length === 1 ? `${items[0].manual ? 'Message from the human' : 'Message'} that arrived while you were away: ${items[0].text}`
  : `Messages that arrived while you were away, oldest first:\n${items.map((m) => `- ${m.manual ? 'From the human: ' : ''}${m.text}`).join('\n')}`; }
// What a session had not read when it ended goes back to the mailbox.
function returnMail(a, s) {
  if (!A(a.id) || s.mailReturned) return; s.mailReturned = true;
  const left = [...(s.unread || []), ...s.outbox.filter((x) => x && x.items)].flatMap((x) => x.items).filter(stillMatters);
  if (left.length) a.mailbox = [...left, ...(a.mailbox || [])].slice(-MAILBOX_MAX);
}
// Something worth knowing but not worth a turn of its own: it goes along with the next message (E6).
function tellLater(a, text) {
  const s = sessions.get(a.id); if (!s) return post(a, text);
  if (s.automated) a.mailbox = [...(a.mailbox || []), { text: String(text).slice(0, 8000), manual: false, at: now() }].slice(-MAILBOX_MAX);
  return true;
}
function tell(a, text, manual = false, ref = null) {
  const s = sessions.get(a.id);
  if (!s || s.stopRequested) { post(a, text, manual, ref); return false; }
  if (!manual && !s.automated) return false;
  const step = (ref && ref.step) || (manual ? 'lead' : 'routine'); // what you write yourself goes to the conversation that planned with you
  if (step !== 'same' && stepsApart(a) && (s.steps || step !== (a.step || 'lead'))) { queueStep(a, s, { text: String(text), manual, ref, step }); return true; }
  return deliver(a, s, text, manual, ref);
}
// H3: messages for the Captain's other conversation wait for the end of its turn; several are taken over together.
function queueStep(a, s, job) {
  if (job.manual) { chatEmit(a, { type: 'message', role: 'you', text: CHAT.clip(job.text, 20000) }); job.shown = true; }
  if (s.steps) { s.steps.push(job); return; }
  s.steps = [job]; a.freshFor = 'step';
  turnOver(a, s, 10 * 60000).then(async () => {
    const live = () => A(a.id) && sessions.get(a.id) === s && !s.stopRequested; const want = () => (s.steps.some((j) => j.step === 'lead') ? 'lead' : 'routine');
    // Leaving a long planning conversation: shortened while it is still cached, so picking it up again costs little.
    if (live() && want() !== (a.step || 'lead') && (a.step || 'lead') === 'lead' && s.context >= COMPACT_TOKENS && s.chat.kind === 'claude') { compactCaptain(a, true); s.working = true; s.turnAt = now(); await turnOver(a, s, 120000); }
    const jobs = s.steps.filter((j) => stillMatters({ ref: j.ref })); const step = want(); s.steps = null; a.freshFor = undefined;
    if (!A(a.id) || !jobs.length) return;
    if (!live()) { for (const j of jobs) post(a, j.text, j.manual, j.ref); return; }
    const items = jobs.map((j) => ({ text: j.text, manual: j.manual, at: now(), ref: j.ref || undefined })); const text = jobs.length === 1 ? jobs[0].text : mailText(items);
    const about = (jobs.map((j) => j.ref && j.ref.task).find(Boolean)) || null; const you = jobs.some((j) => j.manual);
    if (step === (a.step || 'lead')) { s.aboutTask = about; if (you) s.fromYou = true; sendItems(a, s, [...takeMail(a), ...items], text, you && !jobs.every((j) => j.shown) ? 'you' : 'keelfleet'); return; }
    restartOnExit(a, s, () => {
      const was = s.lastSaid; const r = swapTalk(a, step); const on = runsOn(a); pushState();
      logEvent('captain', `${a.name} goes on with ${step === 'routine' ? 'routine steps' : 'planning and decisions'} on ${on.model || 'its own model'}${r.resume ? '' : ', in a new conversation'}`, { agentId: a.id, projectId: a.projectId });
      startAgent(a, { resume: r.resume, note: `${stepNote(a, step, !r.resume, was)}\n\n${text}`, about, fromYou: you, step: true });
    });
  });
}
// Puts the Captain's conversation for this kind of step in place of the other one. Returns { resume }: whether there is one
// to go on with. Routine steps start anew for each goal, so that conversation stays short.
function swapTalk(a, step) {
  const was = a.step || 'lead'; const goal = (topOf(a.projectId) || {}).id || null; const talks = { ...(a.talks || {}), [was]: { session: a.chatSession, base: a.usageBase, turns: a.turns || 0, goal } };
  const to = step === was ? talks[was] : talks[step]; const resume = !!(to && to.session && (step === 'lead' || to.goal === goal));
  Object.assign(a, { talks, step, chatSession: resume ? to.session : undefined, usageBase: resume ? to.base : undefined, turns: resume ? to.turns : 0, compactDue: undefined });
  return { resume };
}
function stepNote(a, step, first, said) {
  const p = P(a.projectId); const top = topOf(p.id); const plan = (p.teamPlans || []).filter((x) => x.status === 'accepted' && x.kind !== 'grow' && (!top || x.taskId === top.id)).at(-1); const other = { ...a, step: step === 'routine' ? 'lead' : 'routine' };
  const line = (t) => `${t.id} "${t.title}": ${t.status}${t.status === 'review' ? `, waiting for ${stageText(t)}` : ''}${A(t.agentId) ? ` (${A(t.agentId).name})` : ''}`;
  return HANDOFF.stepNote({ step, first, said, model: runsOn(a).model, other: runsOn(other).model, goal: top, plan: plan && plan.plan, team: teamOf(p.id).filter((x) => x.id !== a.id).map((x) => `${x.name} (${ROLES[x.roleKey].label})`), tasks: state.tasks.filter((t) => t.projectId === p.id && !t.top && t.status !== 'cancelled' && (!top || t.parentId === top.id)).map(line) });
}
function deliver(a, s, text, manual = false, ref = null) {
  s.aboutTask = ref && ref.task ? ref.task : null; // a reviewer's work counts for the task it reviews
  const items = [...(s.automated ? takeMail(a) : []), { text: String(text), manual, at: now(), ref: ref || undefined }];
  sendItems(a, s, items, items.length > 1 ? `${mailText(items.slice(0, -1))}\n\n${String(text)}` : String(text), manual ? 'you' : 'keelfleet');
  return true;
}
function sendItems(a, s, items, text, role) {
  if (role === 'you') s.fromYou = true; // the human asked for this turn
  if (s.chat) { (s.unread = s.unread || []).push({ items, during: s.working }); chatSend(a, s, text, role); return; }
  s.outbox.push({ text: text.replace(/\r?\n/g, ' '), items });
  setTimeout(() => flush(a), 50);
}
function deliverMail(a, s) {
  if (!s.automated) return;
  const items = takeMail(a); if (items.length) sendItems(a, s, items, mailText(items), 'keelfleet');
}
function flush(a) {
  const s = sessions.get(a.id);
  if (!s || s.stopRequested || s.typing || !s.outbox.length || !s.ready || s.block) return;
  const next = s.outbox.shift(); const text = typeof next === 'string' ? next : next.text;
  if (next.items) (s.unread = s.unread || []).push({ items: next.items, at: now() });
  s.typing = true;
  const e = s.engine;
  if (e.paste) s.term.write(`\x1b[200~${text}\x1b[201~`); else s.term.write(text);
  setTimeout(() => {
    if (sessions.get(a.id) !== s || s.stopRequested) return;
    s.term.write('\r');
    // Some TUIs (Codex) can swallow an Enter that arrives right after a paste: check and resend once.
    setTimeout(() => {
      if (sessions.get(a.id) !== s || s.stopRequested) return;
      const scr = SC.screenText(s.screen);
      const probe = text.slice(0, 40);
      if (e.paste && (/\[Pasted (?:Content|text)[^\]]*\]\s*$/m.test(scr) || scr.split('\n').slice(-6).some((l) => l.includes(probe) && /^[\s>›❯│]*/.test(l))) && now() - s.lastOutputAt > 1500) s.term.write('\r');
      s.typing = false;
      flush(a);
    }, 2500);
  }, e.submitDelay || 400);
}
