// Permission requests: how risky each one is, and who answers it.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { evaluateScreen, sweepPrompts, denied, riskContext, openPrompt, pruneRequests, fullCommand, requestText, escalatePrompt };
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { ROLES } = require('./roles');
const ENGINESLIB = require('./engines');
const SC = require('./screen');
const ST = require('./status');
const MODELS = require('./models');
const USAGE = require('./usage');
const SECRETS = require('./secrets');
const CMDRISK = require('./cmdrisk');
const APPROVERS = require('./approvers');
const REQUESTS = require('./requests');
const MASK = require('./mask');
const DENY = require('./denylist');
const PLAIN = require('./plainfile');
const { checkScript } = require('./scriptcheck');
const { sessions, P, LIMIT, now, A, state, BROWSER, DATA_DIR, id, teamOf, ENGINES, asks, runUsage, save } = require('./server-state');
const { logEvent, pushState } = require('./server-push');
const { branchOf, keelfleetDir, scratchDir, memoryFile, notesFile, roleFile } = require('./server-files');
const { tell, flush } = require('./server-mail');
const { guardCtx } = require('./server-start');
const { chatPatch, helpCached } = require('./server-chat');
const { cleanShell, agentEnv } = require('./server-launch');
const { flagPolling } = require('./server-watch');
const { closePrompts, answerPrompt } = require('./server-captain');
const { checkBudget } = require('./server-usage');
const { currentTask } = require('./server-tasks');
const { reviewsOf } = require('./server-review');

// ---------- reading the screen: ready, prompts, logins ----------
function evaluateScreen(a) {
  const s = sessions.get(a.id); if (!s) return;
  const text = SC.screenText(s.screen);
  const block = SC.detectBlock(text, { ready: s.engine.ready instanceof RegExp ? s.engine.ready : null });
  if (block) {
    const key = SC.groupKey(a.engine, block);
    if (!s.block || s.block.key !== key) {
      closePrompts(a.id, 'screen changed');
      s.block = { ...block, key };
      const pr = openPrompt(a, block, key, text); const p = P(a.projectId);
      const off = block.kind !== 'login' && denied(a, p, { command: block.question.replace(/ ⏎ /g, '\n') }); // K1
      if (off) { logEvent('flag', `Refused: ${a.name} wanted to touch ${off}`, { agentId: a.id, projectId: a.projectId }); answerPrompt(pr, 'deny', 'Keelfleet (never allowed)', null, `touches ${off}`); tell(a, DENY.message(off), false, { step: 'same' }); }
    }
    return;
  }
  if (s.block) { s.block = null; closePrompts(a.id, 'answered'); }
  const lim = SC.lastLines(text, 6).split('\n').find((l) => LIMIT.test(l));
  // Not from a session that is ending: its old screen would flag the agent again right after an engine switch.
  if (lim && !a.limitHit && !s.stopRequested && !s.onExitOnce) { a.limitHit = MASK.mask(lim).slice(0, 200); logEvent('agent', `${a.name} is near or at its ${s.engine.label} usage limit: ${a.limitHit}`, { agentId: a.id, projectId: a.projectId }); pushState(); }
  if (!s.ready && s.engine.ready && s.engine.ready.test(text)) { s.ready = true; }
  if (!ST.busyScreen(text)) { if (s.unread) s.unread = s.unread.filter((u) => now() - u.at < 1500); if (a.flag) a.flag = undefined; }
  else if (/\bsleep \d{2,}/.test(ST.readActivity(text) || '')) flagPolling(a, ST.readActivity(text));
  flush(a);
}
// ---------- permission requests: how risky, and who answers (lib/cmdrisk.js, lib/approvers.js) ----------
const PROMPT_RETRY_MS = Number(process.env.KEELFLEET_PROMPT_RETRY_MS || APPROVERS.RETRY_MS);
const PROMPT_STUCK_MS = Number(process.env.KEELFLEET_PROMPT_STUCK_MS || APPROVERS.STUCK_MS);
const approverLive = (aid) => { const s = sessions.get(aid); const x = A(aid); return !!(s && !s.stopRequested && s.automated && x && !x.paused); };
// A lead that is itself waiting on a permission request can't read another one: it is skipped until that is answered.
const leadFree = (aid) => approverLive(aid) && !state.prompts.some((x) => x.agentId === aid && x.status === 'open');
const canApproveNow = (pr) => (pr.routedTo === 'lead' && !askable(pr, A(pr.approverId)) ? leadFree(pr.approverId) : approverLive(pr.approverId));
// Where an agent may work, for judging a command: its worktree and .keelfleet, inside the project's folder.
function riskContext(a, p, cwd) {
  const home = a.cwd || p.path; if (a.isolate && a.cwd && !PLAIN.straight(p.path, a.cwd)) return { cwd: home, cwdRoot: p.path, sure: false, roots: [], project: p.path, sharedFolder: true, scratch: '', env: { HOME: os.homedir(), PWD: home } }; // N05: its folder was swapped for a link, so nothing there is its own
  const s = sessions.get(a.id);
  return { cwd: cwd || home, cwdRoot: home, sure: !!(cwd || (s && s.chat && !s.moved)), branch: a.isolate ? branchOf(a) : undefined, baseBranch: a.baseBranch, roots: [home, keelfleetDir(p)], project: p.path, sharedFolder: home === p.path, scratch: scratchDir(p, a),
    env: { KEELFLEET_BROWSER: BROWSER || '', KEELFLEET_SCRATCH: scratchDir(p, a), ...(scratchDir(p, a).length <= 72 ? { TMPDIR: scratchDir(p, a) } : {}), KEELFLEET_MEMORY: memoryFile(p), KEELFLEET_NOTES: notesFile(p, a), KEELFLEET_ROLE: roleFile(p, a), KEELFLEET_AGENT: a.name, KEELFLEET_PROJECT: p.name, HOME: os.homedir(), PWD: cwd || home } };
}
const SERVER_RULE = 'This command starts a server or watcher that keeps running. ALLOW it only when the agent needs it for a moment to test its own work; DENY it when it is meant to show the app (the human has a Demo button for that).';
// F7: the whole command of a request, however long. null: Keelfleet only has a part of it.
const REQ = REQUESTS.store(path.join(DATA_DIR, 'requests'));
function fullCommand(pr) { return pr.long ? REQ.read(pr.id) : pr.command || null; }
function pruneRequests() { return REQ.prune(new Set(state.prompts.map((x) => x.id))); }
setInterval(pruneRequests, 3600e3).unref();
const CUT_WHY = "can't be shown in full: the CLI cut it off, so only you can decide, in its terminal";
// K1: what a request would touch that nobody may, or null.
function denied(a, p, { tool, command, input, title }) {
  const i = input && typeof input === 'object' ? input : {}; const ctx = { ...guardCtx(a, p), cwd: i.cwd || a.cwd || p.path, env: riskContext(a, p).env };
  const named = command || DENY.FILE_KEYS.some((k) => typeof i[k] === 'string') || Array.isArray(i.locations);
  return DENY.hit({ tool, command, input: i }, ctx) || (!named && title && tool !== 'Skill' ? DENY.hit({ command: title }, ctx) : null);
}
function openPrompt(a, block, key, screen = '', info = {}) {
  const p = P(a.projectId); if (info.command) { const m = MASK.mask(info.command); info = { ...info, masked: m !== info.command, command: m }; } block = { ...block, question: MASK.mask(block.question), options: (block.options || []).map((o) => ({ ...o, label: MASK.mask(o.label) })) }; if (info.why) info = { ...info, why: MASK.mask(info.why) };
  // A request that touches Keelfleet's own secrets (its data folder, tokens) always goes to the human.
  const sensitive = SECRETS.isSensitive(`${block.question}\n${(block.options || []).map((o) => o.label).join('\n')}\n${String(screen).split("\n").slice(-40).join("\n")}`, DATA_DIR);
  const v = info.verdict || CMDRISK.assessScreen(block.question, riskContext(a, p));
  const command = info.command ? String(info.command) : ''; const long = command.length > REQUESTS.SHORT;
  // A command nobody can read to its end is never an approver's to answer.
  const cut = !!block.cut || (command ? REQUESTS.looksCut(command) && !!info.mayBeCut : false); const huge = command.length > REQUESTS.ASK_MAX;
  const reasons = [...(sensitive ? ["touches Keelfleet's private data"] : []), ...(cut ? [CUT_WHY] : []), ...(huge ? [`is very long (${REQUESTS.sizeText(command)})`] : []), ...(v.reasons || [])];
  const pr = { id: id().slice(0, 6), projectId: a.projectId, agentId: a.id, agentName: a.name, engine: a.engine, kind: block.kind, question: block.question,
    options: block.options, nav: !!block.nav, key, status: 'open', sensitive: sensitive || undefined, at: now(),
    chat: !!info.verdict || undefined, command: command ? command.slice(0, REQUESTS.SHORT) : undefined, long: long ? { chars: command.length, lines: command.split('\n').length } : undefined, cut: cut || undefined, server: info.serves || undefined, why: info.why || undefined,
    risk: sensitive || cut || huge || v.level === 'high' ? 'high' : 'low', reasons, always: !!(command && !long && !cut && !sensitive && !info.masked) || undefined };
  if (long) REQ.save(pr.id, command);
  routePrompt(pr, a);
  state.prompts.push(pr);
  if (state.prompts.length > 500) state.prompts = state.prompts.slice(-500);
  logEvent('permission', block.kind === 'login' ? `${a.name} needs a sign-in: ${block.question}` : `${a.name} asks: ${block.question}${pr.risk === 'high' && pr.kind === 'prompt' ? ` (for you: it ${reasons.join('; ')})` : ''}`, { agentId: a.id, projectId: a.projectId });
  tellApprover(pr);
  if (a.level === 'lead') sweepPrompts(); // requests it was answering go to someone who can
  pushState();
  return pr;
}
// Decide who answers (again, when the one it went to is gone or silent). skip: who already had their chance.
function routePrompt(pr, a, skip = []) {
  const p = P(pr.projectId);
  const to = APPROVERS.approverFor({ agent: a, team: teamOf(pr.projectId), cost: pr.chat ? askCost : null, live: (x) => ((A(x) || {}).level === 'lead' && !askable(pr, A(x)) ? leadFree(x) : approverLive(x)), risk: pr.risk, sensitive: !!pr.sensitive, kind: pr.kind, route: p.policy.route, task: currentTask(a), skip });
  Object.assign(pr, { routedTo: to.to, approverId: to.id || undefined, approverName: to.name, toldAt: undefined, tries: 0 });
  if (pr.chatEvent) chatPatch(pr.agentId, pr.chatEvent, { routedTo: pr.routedTo, approver: pr.approverName, stuck: pr.stuck });
}
// F2: an approver is asked in a separate, one-off run of its CLI that sees this request and a short summary only. Its
// own conversation, which costs the whole history again on every message, is the way out when that isn't possible.
const ASK_MS = Number(process.env.KEELFLEET_ASK_MS || 45000);
const askModel = (by) => { const e = ENGINES[by.engine] || {}; return e.modelFlag ? MODELS.askModelFor(by, e.roleModels || (e.roleModels === false ? null : undefined)) : ''; };
const askCost = (aid) => { const by = A(aid); return by ? MODELS.costRank(askModel(by)) : 9; };
const askCmd = (by) => (by && by.engine !== 'custom' ? ENGINESLIB.askCommand(ENGINES[by.engine], { model: askModel(by), system: REQUESTS.ASK_SYSTEM, help: helpCached((ENGINES[by.engine] || {}).bin) }) : null);
const askable = (pr, by) => !!(pr.chat && pr.command && !pr.askFailed && process.env.KEELFLEET_ASK !== 'off' && askCmd(by));
function askApprover(pr, by) {
  const command = fullCommand(pr); const p = P(pr.projectId); const a = A(pr.agentId); const cmd = askCmd(by);
  if (!command || !a || !cmd) return false;
  pr.asking = { at: now(), by: by.id, model: askModel(by) || undefined };
  const dir = path.join(DATA_DIR, 'ask'); fs.mkdirSync(dir, { recursive: true, mode: SECRETS.DIR_MODE }); // an empty folder: nothing of the project is loaded
  const text = REQUESTS.askText({ approver: by.name, agent: a.name, role: ROLES[a.roleKey].label, task: currentTask(a), review: reviewsOf(a)[0], project: p.name, command, scripts: scriptsOf(pr, a, command), why: pr.why, rules: pr.server ? [SERVER_RULE] : [] });
  const child = spawn(process.env.SHELL || 'bash', ['-lc', cleanShell(`exec ${cmd}`, p)], { cwd: dir, env: agentEnv(p), stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  let out = ''; let over = false; const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
  const finish = () => {
    if (over) return; over = true; clearTimeout(timer); asks.delete(child);
    const r = REQUESTS.readRun(out); if (r && r.usage && P(p.id)) recordAsk(by, a, r.usage);
    pr.asking = undefined; if (pr.status !== 'open' || pr.approverId !== by.id) return pushState(); // answered or moved meanwhile
    const say = r && r.answer; const why = APPROVERS.mayAnswer(pr, A(by.id));
    if (!say || why || !A(by.id)) { pr.askFailed = true; if (!canApproveNow(pr)) sweepPrompts(); else tellApprover(pr); return pushState(); }
    if (say.act === 'escalate') { escalatePrompt(pr, by, say.why); return pushState(); }
    answerPrompt(pr, say.act === 'deny' ? 'deny' : pr.options[0].n, by.name, by, say.act === 'deny' ? say.why : '');
  };
  const timer = setTimeout(() => { kill(); finish(); }, ASK_MS); asks.add(child);
  child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { if (out.length < 1e6) out += d; }); child.on('error', finish); child.on('close', finish);
  child.stdin.on('error', () => {}); child.stdin.end(text);
  return true;
}
// I5: what the scripts in a request say, read when somebody decides: the agent waits meanwhile, so they don't change.
function scriptsOf(pr, a, command = fullCommand(pr)) {
  const p = P(pr.projectId); if (!p || !command) return []; const ctx = riskContext(a, p); if (!ctx.scratch) return []; // its folder was swapped for a link
  // KF-F06: only what is in its own two folders, through no link, and never a place on the list of lib/denylist.js: what is read here goes to
  // another agent and its AI provider. In a project without worktrees its folder is the project, but not what .keelfleet has of the others.
  const own = [ctx.cwdRoot, ctx.scratch].map(CMDRISK.realish); const team = CMDRISK.realish(keelfleetDir(p)); const reads = [...own, team, CMDRISK.realish(p.path)];
  const mine = (f) => CMDRISK.insideAny(f, [own[1]]) || (CMDRISK.insideAny(f, [own[0]]) && (CMDRISK.insideAny(own[0], [team]) || !CMDRISK.insideAny(f, [team])));
  const read = (f) => { try { const real = CMDRISK.realish(f); return mine(real) && !DENY.hit({ tool: 'Read', input: { file_path: real } }, guardCtx(a, p)) ? PLAIN.read(path.resolve(f), CMDRISK.insideAny(path.resolve(f), [path.resolve(ctx.scratch), own[1]]) ? ctx.scratch : ctx.cwdRoot, 1e6) : false; } catch (e) { return e.code === 'ENOENT' ? null : false; } };
  const check = (f) => (/\.[mc]?js$/.test(f) ? checkScript(CMDRISK.realish(f), { read, cwd: ctx.cwdRoot, roots: own, reads, inside: CMDRISK.insideAny, scratch: ctx.scratch, tmpInside: true }).why : null);
  return REQUESTS.scriptsIn(command, { cwd: ctx.cwd, env: ctx.env, roots: own, read, inside: (f) => mine(CMDRISK.realish(f)), check });
}
// The whole request as an approver reads it in its own shell: the command, then its scripts.
function requestText(pr) {
  const a = A(pr.agentId); const command = fullCommand(pr) || pr.question; const s = a ? scriptsOf(pr, a, command) : [];
  return s.length ? `${command}\n\nThe scripts it runs or builds on:\n${REQUESTS.scriptsText(s)}` : command;
}
function recordAsk(by, a, u) {
  const p = P(by.projectId); if (!p) return; p.usage = p.usage || { since: now(), rows: [] };
  for (const [model, x] of Object.entries(USAGE.since(null, u).models)) {
    const row = { ...x, turns: 1 }; USAGE.add(p.usage.rows, { agent: by, task: currentTask(a) }, model, row);
    if (!runUsage.has(p.id)) runUsage.set(p.id, USAGE.zero()); USAGE.addTo(runUsage.get(p.id), row);
  }
  save(); checkBudget(p);
}
function escalatePrompt(pr, by, text) {
  for (const x of state.prompts) if (x.status === 'open' && x.key === pr.key && x.projectId === pr.projectId && !APPROVERS.mayAnswer(x, by)) {
    Object.assign(x, { routedTo: 'human', approverId: undefined, approverName: 'you', escalatedBy: by.name, escalatedWhy: text.slice(0, 300) || undefined, reasons: [...(x.reasons || []), `${by.name} wants you to decide${text ? `: ${text.slice(0, 200)}` : ''}`] });
    if (x.chatEvent) chatPatch(x.agentId, x.chatEvent, { routedTo: 'human', approver: 'you', reasons: x.reasons });
  }
  logEvent('permission', `${by.name} escalated "${pr.question}" to the human${text ? `: ${text}` : ''}`, { projectId: pr.projectId });
}
function tellApprover(pr, again = false) {
  if (pr.routedTo === 'human') return;
  const by = A(pr.approverId); if (!by) return;
  pr.toldAt = now(); pr.tries = (pr.tries || 0) + 1;
  // The same request from several agents is asked once; one answer applies to all of them.
  if (!again && state.prompts.some((x) => x !== pr && x.status === 'open' && x.key === pr.key && x.projectId === pr.projectId && x.approverId === pr.approverId && x.toldAt)) return;
  if (askable(pr, by) && askApprover(pr, by)) return;
  const what = pr.long ? `"${pr.command.slice(0, 600)}" … This is only the start (${REQUESTS.sizeText(fullCommand(pr) || '')} in all): read all of it with crew request ${pr.id} before you answer` : `"${pr.command || pr.question}"`;
  const scripts = pr.long ? [] : scriptsOf(pr, A(pr.agentId) || by); const doing = currentTask(A(pr.agentId) || by) ? null : reviewsOf(A(pr.agentId) || by)[0];
  tell(by, `${again ? 'Still waiting for you: permission' : 'Permission'} request ${pr.id} from ${pr.agentName} (${pr.engine}): ${what}. ${pr.why ? `Why: ${pr.why}. ` : ''}${doing ? `It was asked to check "${doing.title}". ` : ''}${scripts.length ? `It runs ${scripts.map((x) => path.basename(x.path)).join(', ')}: read that with crew request ${pr.id}, then decide yourself. ` : ''}Keelfleet rates it low risk. Options: ${pr.options.map((o) => `${o.n}) ${o.label}`).join('; ')}. Answer with crew allow ${pr.id} <option-number>, or crew deny ${pr.id}. Only if it installs, uses the network, deletes work or writes outside the project: crew escalate ${pr.id} "<why>".`, false, { prompt: pr.id });
}
// A13: a request never waits on someone who can't answer it. Told again once, then it goes to the human, marked stuck.
function sweepPrompts() {
  let changed = false;
  for (const pr of state.prompts) {
    if (pr.status !== 'open' || pr.routedTo === 'human') continue;
    const a = A(pr.agentId); if (!a) continue;
    const step = APPROVERS.nextStep(pr, { now: now(), approverLive: canApproveNow(pr), retryMs: PROMPT_RETRY_MS, stuckMs: PROMPT_STUCK_MS });
    if (!step) continue;
    changed = true;
    if (step === 'retry') { tellApprover(pr, true); continue; }
    const was = pr.approverName;
    if (step === 'stuck') pr.stuck = `${was} didn't answer for ${Math.max(1, Math.round((now() - pr.at) / 60000))} min`;
    routePrompt(pr, a, step === 'stuck' ? teamOf(pr.projectId).map((x) => x.id) : [pr.approverId]);
    logEvent('permission', step === 'stuck' ? `Stuck request: ${pr.stuck}, so ${pr.agentName}'s "${pr.question}" came to you` : `${was} can't answer ${pr.agentName}'s request now, so it went to ${pr.approverName}`, { agentId: pr.agentId, projectId: pr.projectId });
    tellApprover(pr);
  }
  if (changed) pushState();
}
setInterval(sweepPrompts, Math.max(200, Math.min(5000, PROMPT_RETRY_MS / 4))).unref();
