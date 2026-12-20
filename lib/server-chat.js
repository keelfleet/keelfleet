// Agents in chat mode, and stopping and restarting any agent.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { chatBlocker, chatUnsupported, holdTerminal, chatEmit, restartOnExit, chatSend, spawnChat, chatInterrupt, stopAgent, chatPatch, helpCached, settleChatPrompt, chatWrite, CHAT_CONFIG, chatCapable, effectiveMode };
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const ENGINESLIB = require('./engines');
const CHAT = require('./chat');
const SC = require('./screen');
const SECRETS = require('./secrets');
const CMDRISK = require('./cmdrisk');
const SKILLENG = require('./skillengines');
const PROCS = require('./procs');
const MASK = require('./mask');
const DENY = require('./denylist');
const { DATA_DIR, ENGINES, CHATLOG, allClients, sessions, A, now, COLS, ROWS, LOG_DIR, save, CHANGES_DIR, BIN_DIR, pendingRestart, afterRestart, starting, startQueue } = require('./server-state');
const { wsSend, logEvent, pushState } = require('./server-push');
const { keelfleetDir, briefSig, roleFile, notesFile, memoryFile, briefing } = require('./server-files');
const { skillsOf, useSkill } = require('./server-skills');
const { appendLog, takeMail, mailText, sendItems } = require('./server-mail');
const { startAgent, failAgent, launchCtx, runsOn, queuePos } = require('./server-start');
const { denied, riskContext, openPrompt } = require('./server-requests');
const { flagPolling, reviewStop, watchCommand, commandRan } = require('./server-watch');
const { turnEnded } = require('./server-captain');
const { budgetOf, usageTurnEnded, recordUsage, stopForBudget, usageTask } = require('./server-usage');
const { lookAtProcs, endLeftovers } = require('./server-procs');
const { sessionEnded } = require('./server-exit');
const { currentTask, compactCaptain } = require('./server-tasks');
const { launch } = require('./server-launch');
const { demoTurnEnded, demoHow } = require('./server-demos');

// An agent in chat mode runs its CLI's structured mode over pipes instead of a terminal. The session object
// looks like a terminal one to the rest of the server (term.write/kill/resize, a screen with plain lines for
// the Terminal tab), so stopping, pausing, checkpoints and statuses work unchanged. Permission requests go
// through openPrompt / answerPrompt like the terminal's, so routing, the Captain's limits and sensitive
// requests behave the same.
function CHAT_CONFIG() { return ENGINESLIB.chatAllowedByConfig(DATA_DIR); }
const CHAT_START_MS = Number(process.env.KEELFLEET_CHAT_START_MS) || 30000;
// Why an agent can't run in chat mode here (null when it can).
function chatBlocker(a) {
  if (a.engine === 'custom') return 'A custom command runs in a terminal.';
  const cfg = CHAT_CONFIG(); if (!cfg.on) return cfg.why;
  const engine = ENGINES[a.engine];
  if (!engine || !engine.chat) return ENGINESLIB.chatSupport(engine, null);
  // The installed CLI's --help is checked once it is cached (warmed before the first start).
  return ENGINESLIB.chatSupport(engine, (engine.overridden || []).includes('chatStart') ? null : helpCached(engine.bin));
}
// Is the reason the CLI itself, and not a choice of yours (chat turned off, your own command in engines.json)?
function chatUnsupported(a) { const e = ENGINES[a.engine]; return !ENGINESLIB.checkedInTerminal(e) && CHAT_CONFIG().on && !!e && !!e.chat && !ENGINESLIB.chatSupport(e, null) && !!chatBlocker(a); }
// S03: an agent never moves to the terminal by itself when Keelfleet can check less there. Only Claude Code asks Keelfleet about
// every command in both. The others wait for you: "Run in the terminal" (a change of mode), or Retry for Chat.
function holdTerminal(a, why, note = null) {
  why = MASK.mask(why); // KF-F04: what its CLI said may have a key in it; blanked before it is cut, kept or shown
  a.chatFallback = { why: String(why).slice(0, 300), at: now(), ask: true }; if (note) a.handoffNote = [a.handoffNote, note].filter(Boolean).join('\n\n');
  const text = `Chat isn't possible: ${a.chatFallback.why}${/[.!?]$/.test(a.chatFallback.why) ? '' : '.'} In the terminal Keelfleet checks only what ${ENGINES[a.engine].label} asks about, so ${a.name} doesn't move there by itself. Choose "Run in the terminal" to allow it, or Retry to try Chat again.`;
  chatEmit(a, { type: 'error', fatal: true, text }); failAgent(a, text);
}
function helpCached(bin) { return ENGINESLIB.helpCached ? ENGINESLIB.helpCached(bin) : null; }
function effectiveMode(a) { return a.mode === 'chat' && !chatBlocker(a) ? 'chat' : 'terminal'; }
function chatCapable(engineKey) { return !!(ENGINES[engineKey] && ENGINES[engineKey].chat); }

function chatEmit(a, event) {
  const e = CHATLOG.append(a.id, MASK.maskAll(event)); // K3: before it is stored or shown
  const msg = JSON.stringify({ type: 'chat', agentId: a.id, event: e });
  for (const ws of allClients) if (ws.chatAgent === a.id) wsSend(ws, msg);
  const s = sessions.get(a.id); if (s && s.chat) chatScreen(a, s, CHAT.plainLine(e));
  return e;
}
function chatPatch(agentId, eventId, patch) {
  const e = CHATLOG.update(agentId, eventId, MASK.maskAll(patch)); if (!e) return;
  const msg = JSON.stringify({ type: 'chat', agentId, event: e, replaces: e.id });
  for (const ws of allClients) if (ws.chatAgent === agentId) wsSend(ws, msg);
  const a = A(agentId); const s = sessions.get(agentId); if (a && s && s.chat) chatScreen(a, s, CHAT.plainLine(e));
}
// A line for the Terminal tab of a chat agent (its raw view), the log and the attached terminals.
function chatScreen(a, s, text) {
  if (!text) return;
  const data = `${MASK.mask(String(text)).replace(/\r?\n/g, '\r\n')}\r\n`;
  s.screen.write(data); appendLog(a.id, data);
  for (const ws of s.clients) wsSend(ws, JSON.stringify({ type: 'data', agentId: a.id, data }));
}
// Settle the chat card of a permission request when it is answered or closed.
function settleChatPrompt(pr, patch) {
  const s = sessions.get(pr.agentId);
  const evId = pr.chatEvent; if (!evId) return;
  if (s && s.chat && patch.status !== 'answered') { // closed without an answer: the CLI must not wait on it
    const key = s.chat.pending.get(pr.id);
    if (key) { s.chat.pending.delete(pr.id); chatWrite(s, s.chat.adapter.answer(key, false, 'Keelfleet').writes); }
  }
  chatPatch(pr.agentId, evId, patch);
}
function chatWrite(s, writes) {
  for (const w of writes || []) if (s.chat.child.stdin.writable) {
    if (s.chat.child.stdin.writableLength > 32e6) { console.error('a chat CLI reads nothing any more: it is stopped'); s.term.kill(); return; } // P03
    s.chat.child.stdin.write(`${w}\n`);
  }
}
function chatSend(a, s, text, role) {
  chatEmit(a, { type: 'message', role, text: CHAT.clip(text, 20000) });
  s.chat.sent = true;
  if (!s.chat.deadline) s.chat.deadline = setTimeout(() => { if (sessions.get(a.id) === s && !s.chat.adapter.ok) chatFallback(a, s, `no structured output within ${Math.round(CHAT_START_MS / 1000)} seconds`); }, CHAT_START_MS);
  chatWrite(s, s.chat.adapter.send(text).writes);
  if ((s.chat.adapter.busy || s.chat.adapter.queued) && !s.working) { s.working = true; s.turnAt = now(); } // working from the moment it is asked, not from its first output
  s.lastOutputAt = now();
}
// The stream didn't look right: switch the agent to the terminal and carry on with the same task.
function chatFallback(a, s, why) {
  if (s.chat.fellBack || s.stopRequested) return;
  s.chat.fellBack = true; why = MASK.mask(why);
  if (!ENGINESLIB.checkedInTerminal(s.engine)) return restartOnExit(a, s, () => holdTerminal(a, why, s.note));
  a.mode = 'terminal'; a.chatFallback = { why: String(why).slice(0, 300), at: now() };
  chatEmit(a, { type: 'error', fatal: true, text: `Chat mode stopped: ${why}. Keelfleet moved ${a.name} to the terminal; switch back to Chat from its menu once this is fixed.` });
  logEvent('error', `${a.name}'s chat mode stopped (${why}), so it was moved to the terminal`, { agentId: a.id, projectId: a.projectId });
  restartOnExit(a, s, () => startAgent(a, { resume: true, task: s.task || currentTask(a), note: s.note }));
  pushState();
}

const toldIn = (a, session, sig) => { if ((a.briefed || {})[session] !== sig) a.briefed = Object.fromEntries([...Object.entries(a.briefed || {}).filter(([k]) => k !== session), [session, sig]].slice(-6)); };
function spawnChat(a, p, engine, cwd, env, { resume, wasRun, task, note, step = false, box = null }) {
  const kind = engine.chat;
  const session = resume && wasRun && a.lastRunMode === 'chat' && a.chatSession ? a.chatSession : null;
  const continueLast = !!(resume && wasRun && !session);
  const money = budgetOf(p);
  const ctx = { ...launchCtx(a, p, cwd, task || currentTask(a)), budgetUsd: money && money.unit === 'usd' ? money.left : null };
  const cmd = ENGINESLIB.commandFor(engine, { mode: 'chat', ctx, session: kind === 'claude' ? session : null, continueLast: kind === 'claude' && continueLast });
  const adapter = CHAT.createAdapter(kind, { ...engine.chatOpts, cwd, model: ctx.model, effort: ctx.effort ? ENGINESLIB.codexEffort(ctx.effort) : '', threadId: kind !== 'claude' ? session : null, continueLast: kind !== 'claude' && continueLast, writableRoots: [keelfleetDir(p)], sandboxed: !!ctx.sandboxed });
  const run = launch(box, p, `exec ${cmd}`, { ...env, ...(engine.chatEnv ? engine.chatEnv(ctx) : {}) });
  const child = spawn(run.file, run.args, { cwd, env: run.env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  child.stdin.on('error', () => { /* the CLI exited: its exit handler reports it */ });
  const killTree = (sig) => { try { process.kill(-child.pid, sig); } catch { try { child.kill(sig); } catch { /* gone */ } } };
  const term = {
    write() { /* raw keys don't apply to a chat agent */ },
    resize() {},
    kill() { killTree('SIGTERM'); setTimeout(() => { if (child.exitCode === null && child.signalCode === null) killTree('SIGKILL'); }, 3000).unref(); },
  };
  const resumedNatively = !!(session || continueLast);
  const s = { term, box: run.box, engine, on: runsOn(a, task || currentTask(a)), screen: SC.makeScreen(COLS, ROWS), clients: new Set(), lastOutputAt: now(), startedAt: now(), ready: true, block: null,
    pid: child.pid, usedResume: resumedNatively, task, note, outTail: '', automated: true, outbox: [], typing: false, outputSinceCheckpoint: false, lastCheckpointAt: now(), evalTimer: null,
    working: false, activity: null,
    budget: money && money.unit === 'usd' ? money.limit : null,
    chat: { kind, adapter, child, pending: new Map(), garbage: 0, stderr: '', sent: false, deadline: null, fellBack: false } };
  sessions.set(a.id, s);
  try { fs.unlinkSync(path.join(LOG_DIR, `${a.id}.screen`)); } catch { /* ignore */ }
  appendLog(a.id, `\r\n\x1b[2m── chat ${resume ? 'resumed' : 'started'} ${new Date().toLocaleString()} · ${cmd.length > 140 ? cmd.slice(0, 140) + '…' : cmd} ──\x1b[0m\r\n`);
  chatEmit(a, { type: 'status', state: 'starting', text: `${resume && wasRun ? 'Resumed' : 'Started'} in chat mode (${engine.label})` });
  chatWrite(s, adapter.start().writes);
  if (kind !== 'claude') s.chat.deadline = setTimeout(() => { if (sessions.get(a.id) === s && !adapter.ok) chatFallback(a, s, `no answer from ${kind === 'codex' ? 'the Codex app server' : engine.label} within ${Math.round(CHAT_START_MS / 1000)} seconds`); }, CHAT_START_MS);

  const mail = takeMail(a); const sig = briefSig(a); const again = resumedNatively && (a.briefed || {})[session || 'terminal'] === sig;
  const brief = resume && wasRun && !task
    ? `You were restarted. Re-read your role brief at ${roleFile(p, a)}, your notes at ${notesFile(p, a)} and ${memoryFile(p)}, then continue where you left off.`
    : briefing(p, a, task, { inline: true, step, again, more: !!(note || mail.length) });
  if (!again && !step && (!resumedNatively || task)) s.briefSig = sig; if (s.briefSig && session) toldIn(a, session, s.briefSig);
  // A conversation that was resumed remembers its briefing; a fresh one (or one that couldn't be found) gets it.
  // One message, so one turn: the brief, the note and what arrived while it was away.
  const first = [!resumedNatively || task ? brief : null, note, mail.length ? mailText(mail) : null].filter(Boolean);
  if (first.length) sendItems(a, s, mail, first.join('\n\n'), 'keelfleet');

  const act = (x) => {
    switch (x.type) {
      case 'session': if (x.id && s.briefSig) toldIn(a, x.id, s.briefSig);
        if (x.id && a.chatSession !== x.id) { a.chatSession = x.id; save(); } break;
      case 'turn':
        if (x.state === 'start' && !s.working) s.turnAt = now();
        s.working = x.state === 'start'; s.lastOutputAt = now();
        if (!s.working) {
          s.activity = null; a.flag = undefined;
          usageTurnEnded(a, s); a.turns = (a.turns || 0) + 1;
          // A finished turn has read what was sent to it, except what the adapter still holds for the next one.
          const left = adapter.queued || 0; s.unread = left ? (s.unread || []).slice(-left) : [];
          demoTurnEnded(a, s); s.fromYou = false; s.verdict = false; s.strayTold = false;
          if (a.compactDue && !(s.chat.adapter.queued)) compactCaptain(a, true);
          lookAtProcs(a); setTimeout(() => endLeftovers(a).catch(() => {}), 1500).unref(); turnEnded(a, s);
        }
        break;
      case 'permission': {
        const isRun = ['Bash', 'command'].includes(x.tool);
        // A skill you approved opens at once; one you didn't is refused. What it then runs is asked like any command.
        const sk = (x.tool === 'Skill' || x.skill) && !x.command ? SKILLENG.opens({ name: 'Skill', title: x.title, input: x.skill || x.input }, skillsOf(a, p).copies) : null;
        if (sk && (sk.name || a.tools !== 'all')) {
          chatWrite(s, adapter.answer(x.key, !!sk.name, 'Keelfleet', `${sk.as ? `"${sk.as}"` : 'That'} is not one of your approved skills. You can suggest it to the human: crew skill suggest <name> --why "<reason>".`).writes);
          chatEmit(a, { type: 'permission_request', tool: x.tool, title: x.title, detail: x.detail, risk: 'low', reasons: [sk.name ? 'opens a skill you approved' : 'opens a skill nobody approved'], status: 'answered', answer: sk.name ? 'Allowed' : 'Denied', by: 'Keelfleet (skills)', auto: true });
          break;
        }
        // K1: places nobody may touch come first: no rule, approver or "Always allow" of yours lets one through.
        const off = denied(a, p, { tool: x.tool, command: x.command, input: x.input, title: x.title });
        if (off) {
          chatWrite(s, adapter.answer(x.key, false, 'Keelfleet', DENY.message(off)).writes);
          chatEmit(a, { type: 'permission_request', tool: x.tool, title: x.title, detail: x.detail, risk: 'high', reasons: [`touches ${off}`], status: 'answered', answer: 'Denied', by: 'Keelfleet (never allowed)', auto: true });
          logEvent('flag', `Refused: ${a.name} wanted to touch ${off}`, { agentId: a.id, projectId: a.projectId });
          break;
        }
        const ctx = riskContext(a, p, x.input && x.input.cwd);
        if (s.cds && s.cds.size > (CHANGES_DIR.test(x.command || '') ? 1 : 0)) ctx.sure = false; // another command may still move the shell
        const verdict = CMDRISK.assess({ tool: x.tool, command: x.command, input: x.input }, ctx);
        const secret = !(verdict.talk && verdict.level === 'safe') && SECRETS.isSensitive(x.sensitiveText, DATA_DIR); // I4: a message may mention them
        if (verdict.polls) flagPolling(a, x.command);
        // F8: the Captain shows the app with the Demo; its own copy of the server would be left running.
        const serves = x.command ? PROCS.startsServer(x.command) : null;
        if (serves && a.level === 'manager' && !secret) {
          const how = `Keelfleet doesn't let the Captain start its own copy of the app. If the human wants to see it: ${demoHow(p)}`;
          chatWrite(s, adapter.answer(x.key, false, 'Keelfleet', how).writes);
          chatEmit(a, { type: 'permission_request', tool: x.tool, title: x.title, detail: x.detail, risk: verdict.level, reasons: ['starts the app: the Demo does that'], status: 'answered', answer: 'Denied', by: 'Keelfleet (use the Demo)', auto: true });
          break;
        }
        const stop = reviewStop(a, s, p, { command: x.command, tool: x.tool, input: x.input, verdict });
        if (stop) {
          chatWrite(s, adapter.answer(x.key, false, 'Keelfleet', stop.text).writes);
          chatEmit(a, { type: 'permission_request', tool: x.tool, title: x.title, detail: x.detail, risk: verdict.level, reasons: [stop.why], status: 'answered', answer: 'Denied', by: `Keelfleet (${stop.by})`, auto: true });
          break;
        }
        // A1, A14: read-only commands inside the project, and ones you chose "Always allow" for, go ahead at once.
        const rule = !secret && x.command ? (p.allow || []).find((r) => r.command === x.command) : null;
        if (!secret && (verdict.level === 'safe' || rule)) {
          chatWrite(s, adapter.answer(x.key, true, 'Keelfleet').writes);
          chatEmit(a, { type: 'permission_request', tool: x.tool, title: x.title, detail: x.detail, risk: verdict.level, reasons: verdict.reasons, status: 'answered', answer: 'Allowed', by: rule ? 'your "Always allow"' : `Keelfleet (${verdict.reasons.join('; ')})`, auto: true });
          break;
        }
        const pr = openPrompt(a, { kind: 'prompt', question: isRun ? `Run: ${x.title}` : x.title, options: [{ n: '1', label: 'Allow' }], nav: false },
          // The whole command decides what counts as the same request, never the shortened title.
          `chat:${x.tool}:${crypto.createHash('sha256').update(x.command || JSON.stringify(x.input || {})).digest('hex')}`, x.sensitiveText,
          { verdict, command: x.command, why: x.detail, serves, mayBeCut: s.chat.kind === 'acp' });
        s.chat.pending.set(pr.id, x.key);
        const e = chatEmit(a, { type: 'permission_request', promptId: pr.id, tool: x.tool, title: x.title, detail: x.detail, routedTo: pr.routedTo, approver: pr.approverName, command: pr.command, long: pr.long, risk: pr.risk, reasons: pr.reasons, always: pr.always, sensitive: !!pr.sensitive, status: 'open' });
        pr.chatEvent = e.id;
        break;
      }
      case 'usage': recordUsage(a, s, x); break;
      case 'context': s.context = x.tokens; break;
      case 'output': s.outChars = (s.outChars || 0) + x.chars; break;
      case 'budget': { // C3: its CLI was given what was left when it started; the budget may have been raised since
        const m = budgetOf(p); const more = !m || (m.level !== 'over' && (m.unit !== 'usd' || m.limit > (s.budget || 0)));
        if (more && !s.stopRequested) restartOnExit(a, s, () => startAgent(a, { resume: true, note: 'The budget was raised while you worked. Go on with what you were doing.' }));
        else stopForBudget(p, `${a.name}'s engine reached the amount left in the budget`);
        break;
      }
      case 'limit': if (!a.limitHit) { a.limitHit = MASK.mask(x.text); logEvent('agent', `${a.name} is near or at its ${engine.label} usage limit: ${x.text}`, { agentId: a.id, projectId: a.projectId }); pushState(); } break;
      case 'lost':
        logEvent('agent', `${a.name} had no conversation to continue, so it was started fresh with its notes and briefing`, { agentId: a.id, projectId: a.projectId });
        if (resumedNatively && !task) chatSend(a, s, `Your previous conversation could not be found, so you were started fresh. Your notes at ${notesFile(p, a)} say where you were: check git status and git log in your branch, then continue your task.\n\n${briefing(p, a, currentTask(a))}`, 'keelfleet');
        break;
      case 'bad':
        // A shell profile may print a few lines before the CLI starts: only a protocol failure, or a lot of
        // unexpected output before any JSON, means the stream is wrong.
        if (x.fatal || ++s.chat.garbage > 40) chatFallback(a, s, x.why);
        else chatScreen(a, s, `\x1b[2m${x.why}\x1b[0m`);
        break;
      default: break;
    }
  };
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8'); // R1: a character can be split between two chunks
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    if (buf.length > 16e6) buf = buf.slice(-1e6); // one runaway line must not exhaust memory
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (sessions.get(a.id) !== s) return;
      let r;
      try { r = adapter.onLine(line); } catch (e) { r = { events: [], writes: [], actions: [{ type: 'bad', why: `unreadable output (${e.message})` }] }; }
      s.lastOutputAt = now(); s.outputSinceCheckpoint = true;
      chatWrite(s, r.writes);
      for (const { command, ...e } of r.events) {
        if (e.type === 'tool_call') { const sk = SKILLENG.opens({ ...e, command }, skillsOf(a, p).copies); if (sk && sk.name) useSkill(a, sk.name, usageTask(a, s)); s.activity = MASK.mask(e.title); if (command) { watchCommand(a, s, p, e.toolId, command); if (CHANGES_DIR.test(command)) (s.cds = s.cds || new Set()).add(e.toolId); } }
        if (e.type === 'tool_result') { commandRan(a, s, e); if (s.cds && s.cds.delete(e.toolId)) s.moved = true; lookAtProcs(); }
        if (s.unread && s.unread.length) s.unread = s.unread.filter((u) => u.during);
        if (e.type === 'message' && e.role === 'agent') s.lastSaid = MASK.mask(e.text);
        chatEmit(a, e);
      }
      for (const x of r.actions) act(x);
      if (r.events.length || r.actions.some((x) => x.type !== 'session')) pushState();
    }
  });
  const masker = MASK.stream(); let maskTimer = null; // KF-F04: blanked as it comes in, also a key that is cut in two, so the raw text is kept nowhere
  const said = (t) => { if (!t) return; s.chat.stderr = (s.chat.stderr + t).slice(-4000); if (t.trim()) chatScreen(a, s, `\x1b[2m${t.trimEnd()}\x1b[0m`); };
  child.stderr.on('data', (d) => { said(masker.push(d)); clearTimeout(maskTimer); if (masker.waiting) maskTimer = setTimeout(() => said(masker.flush()), 150); });
  let exited = false;
  const onExit = (code, signal) => {
    if (exited) return; exited = true;
    clearTimeout(s.chat.deadline); clearTimeout(maskTimer); said(masker.end());
    const exitCode = code == null ? (signal ? 128 : 1) : code;
    const tail = SC.lastLines(`${s.chat.stderr}`, 3); const missing = /command not found|not found:|No such file or directory/i.test(tail);
    sessionEnded(a, p, engine, s, exitCode, { said: s.chat.stderr, tail, missing,
      lost: () => {
        chatEmit(a, { type: 'status', state: 'stopped', text: 'No conversation to continue: starting fresh with its notes and briefing' });
        a.chatSession = undefined; a.lastRunMode = undefined; a.hasRun = false;
      },
      instead: (again) => {
        if (adapter.ok || missing) return false;
        // It never spoke the protocol: this CLI (or its flags) doesn't support chat mode here.
        const why = `it exited before chat started (code ${exitCode})${tail ? `: ${tail}` : ''}`.slice(0, 300); if (!ENGINESLIB.checkedInTerminal(engine)) { holdTerminal(a, why, s.note); return true; }
        a.mode = 'terminal'; a.chatFallback = { why, at: now() };
        chatEmit(a, { type: 'error', fatal: true, text: `Chat mode stopped: ${a.chatFallback.why}. Keelfleet moved ${a.name} to the terminal; switch back to Chat from its menu once this is fixed.` });
        logEvent('error', `${a.name}'s chat mode stopped (${a.chatFallback.why}), so it was moved to the terminal`, { agentId: a.id, projectId: a.projectId });
        again({ resume: true, note: s.note }); return true;
      },
      ended: () => chatEmit(a, { type: 'status', state: 'stopped', text: s.stopRequested ? 'Stopped' : `Exited (code ${exitCode})` }) });
  };
  child.on('close', onExit); child.on('exit', (code, signal) => setTimeout(() => onExit(code, signal), 500)); // C22: its last lines may still be in the pipe
  child.on('error', (e) => { s.chat.stderr += `\n${MASK.mask(e.message)}`; onExit(127, null); });
  return { s, cmd };
}
// Interrupt what a chat agent is doing (its Stop button), keeping the process and the conversation.
function chatInterrupt(a, s) {
  const r = s.chat.adapter.interrupt();
  chatWrite(s, r.writes);
  if (r.signal) { try { process.kill(s.chat.child.pid, r.signal); } catch { /* gone */ } }
  chatEmit(a, { type: 'status', state: 'idle', text: 'Interrupted by You' });
}
function killSession(s) {
  s.stopRequested = true;
  s.term.kill();
}

function restartOnExit(a, s, launch) {
  // Keep cancellation possible even after onExit drops the session, until the timer fires.
  pendingRestart.add(a.id);
  s.onExitOnce = () => {
    const late = afterRestart.get(a.id); afterRestart.delete(a.id);
    if (pendingRestart.delete(a.id) && A(a.id)) { launch(); if (late) startAgent(a, late.opts); }
  };
  killSession(s);
}

function stopAgent(a) {
  pendingRestart.delete(a.id); afterRestart.delete(a.id); starting.delete(a.id);
  const qi = queuePos(a.id);
  if (qi >= 0) { startQueue.splice(qi, 1); a.queued = false; }
  const s = sessions.get(a.id);
  if (s && !s.stopRequested) killSession(s);
}
