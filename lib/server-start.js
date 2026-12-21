// Starting agents, a few seconds apart.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { rtkOn, stepsApart, runsOn, startAgent, launchCtx, failAgent, queuePos, guardCtx, neverRan, reach, checkersOf, identify };
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const pty = require('@homebridge/node-pty-prebuilt-multiarch');
const { commandFor, isClaude, warmHelp, INSTALL_HELP } = require('./engines');
const SC = require('./screen');
const MODELS = require('./models');
const REVIEWS = require('./reviews');
const RTK = require('./rtk');
const SECRETS = require('./secrets');
const SKILLENG = require('./skillengines');
const MASK = require('./mask');
const PLAIN = require('./plainfile');
const { startQueue, sessions, life, P, pendingRestart, afterRestart, A, starting, START_SPACING_MS, now, ENGINES, carried, state, DATA_DIR, BIN_DIR, skillsLoaded, PLAYBOOK_DIR, KEELFLEET_URL, tokenOf, startedHere, BROWSER, RUN_MARK, COLS, ROWS, LOG_DIR, UNKNOWN_SCREEN_MS, BRIEF_TIMEOUT_MS } = require('./server-state');
const { pushState, logEvent, wsSend } = require('./server-push');
const { scratchDir, keelfleetDir, ensureProjectFiles, ensureNotes, writeRoleFile, ensurePlaybook, ensureWorktree, memoryFile, notesFile, roleFile, briefSig, briefing } = require('./server-files');
const { skillText, reviewKinds, shq, guardFile, loadSkills } = require('./server-skills');
const { takesMail, tell, swapTalk, appendLog, deliverMail, flush } = require('./server-mail');
const { chatBlocker, chatUnsupported, holdTerminal, spawnChat } = require('./server-chat');
const { sayEnvKept, agentEnv, launch, prepareAgent, sandboxed } = require('./server-launch');
const { evaluateScreen } = require('./server-requests');
const { budgetBlock } = require('./server-usage');
const { sessionEnded } = require('./server-exit');
const { currentTask } = require('./server-tasks');
const { canCheck, askReviewer } = require('./server-review');

function queuePos(id) { return startQueue.findIndex((q) => q.a.id === id); }
let lastSpawnAt = 0;
// Reaches a teammate also when it has not had anything to do yet: then this is what it starts with.
function neverRan(x) { return !!x && !x.hasRun && !x.paused && !x.limitHit && x.status !== 'error' && takesMail(x) && !sessions.has(x.id); }
// Who else checks a finished task: those who can now, or one who was never started, when its role has nobody else.
function checkersOf(list) { return list.filter((x) => canCheck(x) || (neverRan(x) && !list.some((y) => y.roleKey === x.roleKey && canCheck(y)))); }
function reach(a, t, text, ref) {
  if (neverRan(a)) return startAgent(a, { note: text, about: t.id });
  if (a.roleKey === 'reviewer') askReviewer(a, t, text, ref); else tell(a, text + skillText(a, t, reviewKinds(a, t)), false, ref);
}
function startAgent(a, opts = {}) {
  if (life.closing) return; if (a.paused && !opts.unpause) return; // a paused agent stays stopped until it is unpaused
  const broke = budgetBlock(P(a.projectId)); if (broke) return failAgent(a, broke);
  const old = sessions.get(a.id); if (old && !old.stopRequested) return;
  if (old && !pendingRestart.has(a.id)) { // C5: it is still closing: started again once it has
    pendingRestart.add(a.id);
    old.onExitOnce = () => { const late = afterRestart.get(a.id); afterRestart.delete(a.id); if (pendingRestart.delete(a.id) && A(a.id)) { startAgent(a, opts); if (late) startAgent(a, late.opts); } };
    return;
  }
  // Already on its way: a task (or note) given meanwhile goes along, or the agent would come up knowing nothing of it.
  const onItsWay = startQueue.find((q) => q.a.id === a.id) || starting.get(a.id) || (pendingRestart.has(a.id) ? afterRestart.get(a.id) || afterRestart.set(a.id, { opts: {} }).get(a.id) : null);
  if (onItsWay) {
    if (opts.task) onItsWay.opts.task = opts.task;
    if (opts.note && !String(onItsWay.opts.note || '').includes(opts.note)) onItsWay.opts.note = [onItsWay.opts.note, opts.note].filter(Boolean).join('\n\n');
    return;
  }
  startQueue.push({ a, opts });
  a.queued = true; a.status = 'stopped'; a.lastError = undefined;
  pushState();
  pumpStarts();
}
function pumpStarts() {
  if (life.restoring) return void setTimeout(pumpStarts, 500); if (life.closing || !startQueue.length) return;
  const wait = lastSpawnAt + START_SPACING_MS - now();
  if (wait > 0) { setTimeout(pumpStarts, wait + 20); return; }
  const job = startQueue.shift(); const { a, opts } = job;
  a.queued = false;
  if (A(a.id)) {
    lastSpawnAt = now(); starting.set(a.id, job);
    const engine = engineFor(a);
    // Checking the CLI is installed (and reading codex --help) runs a login shell: done without blocking (M5).
    const wantsChat = a.mode === 'chat' && engine && engine.chat && engine.bin;
    Promise.all([checkBin(engine && engine.bin), engine && ['codex', 'claude'].includes(engine.bin) ? warmHelp(engine.bin) : null, wantsChat && !['codex', 'claude'].includes(engine.bin) ? warmHelp(engine.bin) : null]).then(async ([ok]) => {
      if (starting.get(a.id) !== job) return; // Q01: stopped, and perhaps started again: that start has a job of its own
      starting.delete(a.id); if (!A(a.id) || sessions.has(a.id)) return; // removed meanwhile
      if (!engine) return failAgent(a, `Unknown engine "${a.engine}".`);
      if (!ok) return failAgent(a, `${engine.label} is not installed or not on your PATH. ${INSTALL_HELP[a.engine] || ''}`.trim());
      const p = P(a.projectId); let box = null; // S03: its sandbox. Ours to close, unless a session took it over
      try {
        if (sandboxed(p)) { // S03: the walls are tried before anything starts behind them
          starting.set(a.id, job); let failed = null; try { ensureProjectFiles(p); box = await prepareAgent(a, p, ensureWorktree(p, a)); } catch (e) { failed = e; }
          if (starting.get(a.id) !== job || !starting.delete(a.id) || !A(a.id) || sessions.has(a.id)) return; // stopped, started again or removed meanwhile
          if (failed) throw failed;
        }
        spawnAgent(a, opts, box);
      } catch (e) { failAgent(a, e.message); } finally { if (box && (sessions.get(a.id) || {}).box !== box) box.close(); }
    });
  }
  if (startQueue.length) setTimeout(pumpStarts, START_SPACING_MS);
}
const engineFor = (a) => (a.engine === 'custom' ? { label: a.command, bin: null, paste: false, submitDelay: 300, nativeResume: false, start: a.command } : ENGINES[a.engine]);

// Is a CLI on the PATH? Found ones are remembered; a missing one is checked again after 30 s.
const binCache = new Map();
function checkBin(bin) {
  if (!bin) return Promise.resolve(true);
  const c = binCache.get(bin);
  if (c && (c.ok || now() - c.at < 30000)) return Promise.resolve(c.ok);
  return new Promise((resolve) => execFile(process.env.SHELL || 'bash', ['-lc', `command -v ${bin}`], { encoding: 'utf8', timeout: 10000 }, (err, out) => {
    const ok = !err && String(out).trim().length > 0;
    binCache.set(bin, { ok, at: now() }); resolve(ok);
  }));
}
function failAgent(a, message) {
  message = MASK.mask(message); // it may have a key in it
  if (carried.has(a.id)) { a.handoffNote = a.handoffNote || carried.get(a.id); carried.delete(a.id); }
  a.status = 'error'; a.lastError = message; a.queued = false;
  logEvent('error', `${a.name} could not start: ${message}`, { agentId: a.id, projectId: a.projectId });
  pushState();
}

// F3, H2: is this reviewer asked to read something risky by its content, or to look again after a FAIL? Then it gets the top model.
const reviewsNow = (a) => (a.roleKey === 'reviewer' && state.tasks.some((t) => t.status === 'review' && REVIEWS.isHard(t, a.id)
  && ((t.stage === 'reviewer' && t.reviewerId === a.id) || (t.checkers || []).some((c) => c.id === a.id && !c.done))) ? 'hard' : null);
// H3: the Captain's routine steps run on the middle model, in a conversation of their own. Only where Keelfleet chooses the
// model by role, the engine has two to choose from, and the conversation can be picked up again (Chat).
const STEPS_ON = process.env.KEELFLEET_CAPTAIN_STEPS !== 'off';
function stepsApart(a) {
  if (!STEPS_ON || a.roleKey !== 'manager' || a.level !== 'manager' || a.mode !== 'chat') return false;
  const e = ENGINES[a.engine]; if (!e || !e.modelFlag || e.roleModels === false || chatBlocker(a)) return false;
  const top = MODELS.modelFor(a, e.roleModels || undefined); return top.from === 'role' && MODELS.modelFor(a, e.roleModels || undefined, 'routine').model !== top.model;
}
const stepNow = (a) => (a.step === 'routine' && stepsApart(a) ? 'routine' : reviewsNow(a));
// What an agent runs on: model and effort (its own setting, the task's, or its role's), tools and hooks (E3, E4, E7, E8).
function runsOn(a, task = currentTask(a)) {
  const e = ENGINES[a.engine]; if (!e || a.engine === 'shell') return { model: '', effort: '', modelFrom: 'cli', effortFrom: 'cli' };
  const m = e.modelFlag ? MODELS.modelFor(a, e.roleModels || (e.roleModels === false ? null : undefined), stepNow(a)) : { model: '', from: 'cli' };
  const f = ['claude', 'codex'].includes(a.engine) ? MODELS.effortFor(a, task, stepNow(a)) : { effort: '', from: 'cli' };
  return { model: m.model, modelFrom: m.from, effort: f.effort, effortFrom: f.from };
}
function rtkOn(engine) { return !!(state.rtk && state.rtk.on) && RTK.ready(DATA_DIR, engine); }
// K1: the folders that are an agent's own, for the list of places nobody may touch (lib/denylist.js).
const GUARDED_TOOLS = 'Bash|Read|Edit|Write|MultiEdit|NotebookEdit|Grep|Glob|LS';
function guardCtx(a, p, cwd = a.cwd || p.path) { return { own: a.isolate && a.cwd && !PLAIN.straight(p.path, a.cwd) ? [] : [cwd, scratchDir(p, a)], cwd, home: os.homedir(), dataDir: DATA_DIR }; }
function launchCtx(a, p, cwd, task) {
  const rtk = rtkOn(a.engine); const trim = (ENGINES[a.engine] || {}).trimOutput !== false; let settings = null; const claude = isClaude(ENGINES[a.engine]);
  if (claude) {
    const hooks = { ...(rtk ? RTK.claudeHooks(DATA_DIR) : {}) };
    // K1: asked before every command and file tool, also for those Claude Code allows by itself.
    hooks.PreToolUse = [{ matcher: GUARDED_TOOLS, hooks: [{ type: 'command', command: [process.execPath, path.join(BIN_DIR, 'secret-guard'), JSON.stringify(guardCtx(a, p, cwd))].map(shq).join(' '), timeout: 20 }] }, ...(hooks.PreToolUse || [])];
    if (trim) hooks.PostToolUse = [{ matcher: 'Bash', hooks: [{ type: 'command', command: [process.execPath, path.join(BIN_DIR, 'trim-output')].map((x) => `'${x.replace(/'/g, `'\\''`)}'`).join(' '), timeout: 10 }] }];
    const sk = skillsLoaded.get(a.id); if (sk && sk.how === 'native' && sk.others) hooks.PreToolUse = [...(hooks.PreToolUse || []), { matcher: 'Skill', hooks: [{ type: 'command', command: [process.execPath, path.join(BIN_DIR, 'skill-guard'), guardFile(a)].map(shq).join(' '), timeout: 10 }] }];
    const only = sk && sk.how === 'native' && Object.keys(sk.copies).length && a.tools !== 'all' ? SKILLENG.claudeSettings(sk.others || []) : {};
    if (Object.keys(hooks).length || Object.keys(only).length) settings = JSON.stringify({ ...(Object.keys(hooks).length ? { hooks, disableAllHooks: false } : {}), ...only }); // said out loud: a settings file in the project can't switch the guard off (G4)
  }
  const sk = skillsLoaded.get(a.id); const names = sk && sk.how === 'native' ? Object.keys(sk.copies) : null;
  return { keelfleetDir: keelfleetDir(p), dataDir: DATA_DIR, playbookDir: PLAYBOOK_DIR, cwd, roleKey: a.roleKey, tools: a.tools, rtk, trim, settings, guarded: claude, sandboxed: sandboxed(p), skills: names, locked: a.engine === 'claude' && sk && sk.how === 'native' ? [path.join(cwd, '.claude'), path.join(keelfleetDir(p), '.claude')] : [], codexSkills: names && a.engine === 'codex' && a.tools !== 'all' ? SKILLENG.codexSettings(SKILLENG.codexOthers(cwd)) : [], ...runsOn(a, task) };
}
// Who works in this worktree, for bin/crew. pid: its process, so crew can tell the agent from someone who changed into its folder (W3).
function identify(a, p, pid = null) {
  if (!a.isolate || !a.cwd || a.cwd === p.path) return;
  try { SECRETS.writeIdentity(DATA_DIR, a.cwd, { url: KEELFLEET_URL, token: tokenOf(a), agent: a.name, pid }); } catch (e) { console.error('identity file:', e.message); }
}
function spawnAgent(a, { resume = false, task = null, note = null, about = null, fromYou = false, step = false } = {}, box = null) {
  if (life.closing) return; const p = P(a.projectId);
  if (!p) throw new Error('project not found');
  if (!startedHere.has(a.id)) startedHere.set(a.id, now());
  if (a.step === 'routine' && !stepsApart(a)) resume = swapTalk(a, 'lead').resume || (resume && !!a.hasRun); // its model was chosen by hand, or it left Chat
  carried.delete(a.id); if (a.handoffNote) { carried.set(a.id, a.handoffNote); note = [a.handoffNote, note].filter(Boolean).join('\n\n'); task = task || currentTask(a); }
  const engine = engineFor(a);
  if (!engine) return failAgent(a, `Unknown engine "${a.engine}".`);
  ensureProjectFiles(p); ensureNotes(p, a); writeRoleFile(p, a); ensurePlaybook(a.roleKey);
  const cwd = ensureWorktree(p, a);
  a.cwd = cwd; loadSkills(a, p, cwd); a.handoffNote = undefined;
  const wasRun = !!a.hasRun;
  if (a.isolate && cwd !== p.path) {
    // Per-agent identity for its worktree (see bin/crew), kept in Keelfleet's private data folder: a file in
    // the worktree would be readable by every other agent in the project. Older versions wrote one there.
    identify(a, p); try { fs.rmSync(path.join(cwd, '.keelfleet-agent.json'), { force: true }); } catch { /* gone */ }
  }
  const scratch = scratchDir(p, a); fs.mkdirSync(scratch, { recursive: true });
  // TMPDIR points there too, so tools that make temporary files stay inside the project. Not when the path is
  // very long: some tools put sockets in TMPDIR, and a socket's path must stay under about 100 characters.
  sayEnvKept(p);
  const env = { ...agentEnv(p), KEELFLEET_BROWSER: BROWSER || '', KEELFLEET_SCRATCH: scratch, ...(scratch.length <= 72 ? { TMPDIR: scratch, TMP: scratch, TEMP: scratch } : {}), PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH}`, KEELFLEET_URL, KEELFLEET_RUN: `${RUN_MARK}:${a.id}`, KEELFLEET_AGENT_TOKEN: tokenOf(a), KEELFLEET_DATA: DATA_DIR,
    KEELFLEET_AGENT: a.name, KEELFLEET_PROJECT: p.name, KEELFLEET_MEMORY: memoryFile(p), KEELFLEET_NOTES: notesFile(p, a), KEELFLEET_ROLE: roleFile(p, a) };
  // A failed command's output can't be shortened by the hook, so Claude's own limit is lowered too (your setting wins).
  if (a.engine === 'claude' && ENGINES.claude.trimOutput !== false && !process.env.BASH_MAX_OUTPUT_LENGTH) env.BASH_MAX_OUTPUT_LENGTH = '16000';
  if (rtkOn(a.engine)) Object.assign(env, RTK.envFor(DATA_DIR, a.engine));
  if (task && !task.top) a.sessionTask = task.id;
  const on = runsOn(a, task || currentTask(a));
  if (a.mode === 'chat') {
    const why = chatBlocker(a);
    if (!why) {
      Object.assign(spawnChat(a, p, engine, cwd, env, { resume, wasRun, task, note, step, box }).s, { aboutTask: about, fromYou }); identify(a, p, sessions.get(a.id) && sessions.get(a.id).pid);
      a.status = 'running'; a.hasRun = true; a.lastRunMode = 'chat'; a.lastStartedAt = now(); a.lastError = undefined; a.chatNote = undefined;
      logEvent('agent', `${a.name} ${resume ? 'resumed' : 'started'} (${engine.label}, chat)`, { agentId: a.id, projectId: a.projectId });
      pushState();
      return;
    }
    if (chatUnsupported(a)) { holdTerminal(a, why, note); return; }
    a.chatNote = why; // shown in the chat: it runs in the terminal until this is fixed
  }
  // Back from chat mode: resume the chat's own conversation by its id (Claude --resume, codex resume).
  const fromChat = resume && wasRun && a.lastRunMode === 'chat' && a.chatSession && engine.resumeSession;
  const cmd = commandFor(engine, { resume: resume && wasRun && a.engine !== 'custom', session: fromChat ? a.chatSession : null, ctx: launchCtx(a, p, cwd, task || currentTask(a)) });
  const run = launch(box, p, cmd, env, { tty: true });
  const term = pty.spawn(run.file, run.args, { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd, env: run.env });
  const usedResume = resume && wasRun && a.engine !== 'custom'; identify(a, p, term.pid);
  const s = { term, box: run.box, engine, on, screen: SC.makeScreen(COLS, ROWS), clients: new Set(), lastOutputAt: now(), startedAt: now(), ready: !engine.ready, block: null,
    pid: term.pid, usedResume, task, note, outTail: '',
    // Only AI CLIs get briefings typed in (never a shell). engines.json can opt a CLI in with automated: true.
    automated: ['claude', 'codex', 'gemini'].includes(a.engine) || (a.engine !== 'custom' && engine.automated === true),
    outbox: [], typing: false, outputSinceCheckpoint: false, lastCheckpointAt: now(), evalTimer: null };
  sessions.set(a.id, s);
  try { fs.unlinkSync(path.join(LOG_DIR, `${a.id}.screen`)); } catch { /* ignore */ }
  appendLog(a.id, `\r\n\x1b[2m── ${resume ? 'resumed' : 'started'} ${new Date().toLocaleString()} · ${cmd.length > 140 ? cmd.slice(0, 140) + '…' : cmd} ──\x1b[0m\r\n`);

  const native = resume && wasRun && (engine.nativeResume || fromChat); const needsBrief = !native || task; const sig = briefSig(a);
  const again = !!native && (fromChat ? (a.briefed || {})[a.chatSession] : (a.briefed || {}).terminal) === sig;
  if (s.automated && needsBrief) {
    s.outbox.push(resume && wasRun && !task
      ? `You were restarted. Re-read your role brief at ${roleFile(p, a)}, your notes at ${notesFile(p, a)} and ${memoryFile(p)}, then continue where you left off.`
      : briefing(p, a, task, { again, more: !!(note || (a.mailbox || []).length) }));
    if (!again && !(resume && wasRun && !task)) a.briefed = { ...(a.briefed || {}), terminal: sig };
  }
  if (s.automated && note) s.outbox.push(note.replace(/\s*\r?\n\s*/g, ' ')); // a terminal takes one line
  deliverMail(a, s);
  // Fallback for engines without a known "ready" screen: ready once output goes quiet.
  const quietCheck = setInterval(() => {
    if (!sessions.has(a.id)) return clearInterval(quietCheck);
    if (!s.ready && !engine.ready && now() - s.lastOutputAt > 2000) { s.ready = true; flush(a); }
    // M12: quiet for a while on a screen that looks like it waits for a key, but isn't a prompt Keelfleet knows.
    if (!s.block && !s.warnedUnknown && now() - s.lastOutputAt > UNKNOWN_SCREEN_MS && SC.looksBlocked(SC.screenText(s.screen))) {
      s.warnedUnknown = true;
      logEvent('error', `${a.name} may be waiting on a screen Keelfleet doesn't recognise. Open its terminal to check: "${SC.lastLines(SC.screenText(s.screen), 2).replace(/\n/g, ' | ')}"`, { agentId: a.id, projectId: a.projectId });
    }
    if (!s.ready && now() - s.startedAt > BRIEF_TIMEOUT_MS && !s.block && !s.warnedSlow) { s.warnedSlow = true; logEvent('agent', `${a.name} hasn't shown its ready screen after 2 minutes; its briefing is waiting`, { agentId: a.id, projectId: a.projectId }); }
  }, 1000);

  // K3: tokens are blanked before anything is kept or shown. The start of one at the end of a piece waits for the next.
  const masker = MASK.stream(); let maskTimer = null;
  const show = (data) => {
    if (!data) return;
    s.screen.write(data);
    if (s.usedResume) s.outTail = (s.outTail + data).slice(-4000);
    appendLog(a.id, data);
    for (const ws of s.clients) wsSend(ws, JSON.stringify({ type: 'data', agentId: a.id, data }));
  };
  term.onData((data) => {
    s.lastOutputAt = now(); s.outputSinceCheckpoint = true; s.warnedUnknown = false;
    show(masker.push(data)); clearTimeout(maskTimer); if (masker.waiting) maskTimer = setTimeout(() => show(masker.flush()), 150);
    clearTimeout(s.evalTimer); s.evalTimer = setTimeout(() => evaluateScreen(a), 600);
  });
  term.onExit(({ exitCode }) => {
    clearInterval(quietCheck); clearTimeout(s.evalTimer); clearTimeout(maskTimer); show(masker.end());
    const text = SC.screenText(s.screen); const tail = SC.lastLines(text, 3);
    sessionEnded(a, p, engine, s, exitCode, { said: `${s.outTail}\n${text}`, tail, missing: /command not found|not found:/i.test(tail),
      lost: () => appendLog(a.id, `\r\n\x1b[2m── exited (${exitCode}): no conversation to continue; starting fresh ──\x1b[0m\r\n`) });
  });

  a.status = 'running'; a.hasRun = true; a.lastRunMode = 'terminal'; a.lastStartedAt = now(); a.lastError = undefined;
  logEvent('agent', `${a.name} ${resume ? 'resumed' : 'started'} (${engine.label})`, { agentId: a.id, projectId: a.projectId });
  pushState();
}
