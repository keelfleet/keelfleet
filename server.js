#!/usr/bin/env node
// Keelfleet: open-source mission control for teams of AI coding agents.
// Runs agent CLIs (Claude Code, Codex, Gemini CLI, any command) in real terminals with safe
// default permissions, gives each agent a role and level, isolates each in its own git worktree,
// routes permission prompts and reviews through the team, and persists memory, notes and lessons.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const { ROLES, LEVELS } = require('./lib/roles');
const RANK = require('./lib/rank');
const SC = require('./lib/screen');
const RISK = require('./lib/risk');
const MODELS = require('./lib/models');
const REVIEWS = require('./lib/reviews');
const TEAMPLAN = require('./lib/teamplan');
const SECRETS = require('./lib/secrets');
const LIMITS = require('./lib/limits');
const QUOTA = require('./lib/quota');
const CAPTAIN = require('./lib/captain');
const LOOKUP = require('./lib/lookup');
const REVIEW = require('./lib/review');
const EDIT = require('./lib/agentedit');
const APPROVERS = require('./lib/approvers');
const REQUESTS = require('./lib/requests');
const VERDICTS = require('./lib/verdicts');
const LESSONS = require('./lib/lessons');
const FLOW = require('./lib/flow');
const SLICES = require('./lib/slices');
const DEMO = require('./lib/demo');
const SKILLS = require('./lib/skills');
const { parseRef } = require('./lib/skillsource');
const PROCS = require('./lib/procs');
const MASK = require('./lib/mask');
const PLAIN = require('./lib/plainfile');
const UNTESTED = require('./lib/untested');
const FRONT = require('./lib/frontdoor');
const G = require('./lib/git');
const { madeByAgents, state, save, SK, P, tracker, ROOT, life, TOKEN_FILE, allClients, tokenOf, teamOf, slug, sessions, now, id, stamp, A, pendingRestart, RESTART_COOLDOWN_MS, ENGINES, RESTART_NOTE, startQueue, TESTS_RULE, DESIGN_RULE, readParts, LOG_DIR, COLS, ROWS, CHATLOG, news, turns, writeState, DEMO_FILE, asks, PORT, HOST, DATA_DIR, recovered } = require('./lib/server-state');
const { app, admin, BROWSERS, HOSTS } = require('./lib/server-app');
const { logEvent, pushState, hello, wsSend } = require('./lib/server-push');
const { folderMissing, branchOf, migrateLegacyProject, appendNotes, scratchDir, notesFile, memoryFile, keelfleetDir } = require('./lib/server-files');
const { countHeld, shelf } = require('./lib/server-skills');
const { tellLater, tell, readScrollback, post, stillMatters, flushAllLogs, returnMail } = require('./lib/server-mail');
const { queuePos, startAgent, stepsApart } = require('./lib/server-start');
const { stopAgent, restartOnExit } = require('./lib/server-chat');
const { pruneRequests, requestText, escalatePrompt } = require('./lib/server-requests');
const { wakeCaptain, runCaptainCommands, answerPrompt, newsText } = require('./lib/server-captain');
const { endProcs } = require('./lib/server-procs');
const { closeBoxes, dropOldBoxes } = require('./lib/server-launch');
const { freed, currentTask, topOf, applyEffort, pausedError, assignTask } = require('./lib/server-tasks');
const { routeFinishedTask, stageText, watchContracts, routed, checkNames, isChecker, toHuman, rejectTask, reviewTwice, pendingChecks, approveTask, reopenTask, verdictError } = require('./lib/server-review');
const { uncommitted, slicesReady, goalSize, clashText, integrate, growTeam } = require('./lib/server-slices');
const { lateOf, teamStage, dropHalfMerges } = require('./lib/server-merge');
const { resolveTeammate } = require('./lib/server-cards');
const { stopOldDemos, crewDemo } = require('./lib/server-demos');
require('./lib/server-engine');
require('./lib/server-watch');
require('./lib/server-usage');
require('./lib/server-branches');
require('./lib/server-projects');
require('./lib/server-plans');
require('./lib/server-backups');
require('./lib/server-agents');
require('./lib/server-docs');

// ---------- state ----------
// Tasks left in 'checks' by an older version (which ran tests) are routed once the server is up; nothing is run.
setImmediate(() => { for (const t of state.tasks) if (t.status === 'review' && t.stage === 'checks') routeFinishedTask(t); });
dropOldBoxes(); // S03: temporary folders of sandboxes that a crash left
// ---------- files agents read (context that never gets lost) ----------
for (const p of state.projects) { if (folderMissing(p)) continue; try { migrateLegacyProject(p); dropHalfMerges(p); } catch (e) { console.error(`Could not migrate ${p.path}:`, e.message); } }
save();
// ---------- skills per role (lib/skills.js, docs/design-role-skills.md) ----------
 countHeld();
try { for (const f of fs.readdirSync(SK.dirs.PROJECTS)) { const pid = f.replace(/\.json$/, ''); if (!P(pid) && !state.trash.some((t) => t.projectId === pid)) fs.rmSync(path.join(SK.dirs.PROJECTS, f), { force: true }); } } catch { /* none yet */ } // of deleted projects
// ---------- permission requests: how risky, and who answers (lib/cmdrisk.js, lib/approvers.js) ----------
pruneRequests();
// ---------- what agents leave running (F8, lib/procs.js) ----------
tracker.cleanUp().then((l) => { tracker.scan(() => []); if (l.length) logEvent('agent', `Stopped what agents left running when Keelfleet was closed: ${PROCS.shown(l).map((x) => x.command.slice(0, 80)).join('; ')}`); });
// ---------- http ----------
app.use(express.static(path.join(ROOT, 'public')));
// Pure modules shared with the browser (and unit-tested in Node).
for (const f of ['cards', 'tree', 'onboarding', 'models', 'usage', 'attention', 'drafts', 'access', 'taskfilter', 'notify', 'trashlist', 'chatmd', 'chatui', 'rank', 'crew', 'crewui']) app.get(`/${f}.js`, (req, res) => res.type('application/javascript').sendFile(path.join(ROOT, 'lib', `${f}.js`)));
app.use('/vendor/xterm', express.static(path.join(ROOT, 'node_modules/@xterm/xterm')));
app.use('/vendor/fit', express.static(path.join(ROOT, 'node_modules/@xterm/addon-fit')));
// M10: a new access token. Open tabs and the old link stop working; this tab gets the new token.
app.post('/api/token/rotate', (req, res) => {
  if (process.env.KEELFLEET_TOKEN) return res.status(409).json({ error: 'The token comes from KEELFLEET_TOKEN. Change that variable and restart Keelfleet instead.' });
  life.token = crypto.randomBytes(18).toString('hex'); MASK.learn([life.token]);
  SECRETS.writePrivate(TOKEN_FILE, life.token); BROWSERS.clear();
  logEvent('project', 'The access token was changed. Open tabs and old links need the new one.');
  setTimeout(() => { for (const ws of allClients) ws.close(4001, 'token changed'); }, 50);
  res.json({ token: life.token, key: BROWSERS.open() });
});
// ---------- demos (A23; the process is in lib/demo.js) ----------
setImmediate(stopOldDemos); // once the rest of this file is loaded: it writes to the log
// ---------- the crew API (called by agents from their terminal) ----------
const sizeOf = (f) => { try { return fs.lstatSync(f).size; } catch { return 0; } };
app.post('/api/crew', async (req, res) => {
  const given = req.get('x-keelfleet-agent-token');
  const a = given ? state.agents.find((x) => SECRETS.sameToken(given, tokenOf(x))) : null;
  if (!a) return res.status(401).json({ error: 'unknown agent token' });
  const p = P(a.projectId);
  const b = MASK.maskAll(req.body || {}); // K3: notes, lessons, comments and summaries are stored and shown
  if (b.agentName !== undefined && !EDIT.knownName(a, b.agentName)) {
    return res.status(401).json({ error: `crew identity mismatch: this terminal is ${b.agentName}, the token belongs to ${a.name}` });
  }
  const often = life.quota.take(a.id, a.projectId, String(b.cmd || ''), now()); if (often) return res.status(429).set('retry-after', String(often.wait)).json({ error: often.error }); // an agent in a loop is held back
  const long = LIMITS.tooLong(String(b.cmd || ''), b); // L5
  if (long) return res.status(413).json({ error: long });
  const lvl = LEVELS[a.level];
  const text = String(b.text || '').trim();
  const ok = (message) => { pushState(); res.json({ message, as: a.name }); };
  const fail = (code, error) => res.status(code).json({ error });
  const byName = (n) => teamOf(a.projectId).find((x) => x.name.toLowerCase() === String(n || '').toLowerCase() || x.slug === slug(n || ''));
  const findTask = (tid) => { const m = LOOKUP.matchTasks(state.tasks, a.projectId, tid, 4); return m.length === 1 ? m[0] : null; };
  const many = b.taskId && LOOKUP.ambiguous(LOOKUP.matchTasks(state.tasks, a.projectId, b.taskId, 4), b.taskId);
  if (many) return fail(409, many); // L12

  switch (b.cmd) {
    case 'done': {
      // A6: the task it is on, or the one it names; never a guess between several.
      const wanted = b.taskId ? findTask(b.taskId) : null;
      if (b.taskId && !wanted) return fail(404, 'No such task in this project. Run crew tasks.');
      const pick = FLOW.taskToClose(state.tasks, a.id, wanted); if (pick.error) return fail(409, pick.error);
      const t = pick.task;
      if (t && t.top) {
        const parts = state.tasks.filter((x) => x.parentId === t.id && FLOW.isOpen(x));
        if (parts.length) return fail(409, `The team still has ${parts.length} open task${parts.length === 1 ? '' : 's'} for this: ${parts.map((x) => `${x.id} "${x.title}" (${x.status}${x.stage ? `, waiting for ${stageText(x)}` : ''})`).join(', ')}. Finish or cancel them first.`);
        const missing = [['--tests', b.tests], ['--run', b.run]].filter(([, v]) => !String(v || '').trim()).map(([k]) => k);
        if (!text || missing.length) return fail(400, `This is the human's top-level task, so your report becomes the finish message (leave out whether it is merged: Keelfleet adds that when it is). Usage: crew done "<what was built>" --tests "<test results>" --run "<how to run it>" --open "<anything left open, or none>" (missing: ${[!text && 'what was built', ...missing].filter(Boolean).join(', ')}).`);
        t.report = { built: text, tests: String(b.tests).slice(0, 2000), run: String(b.run).slice(0, 2000), open: String(b.open || '').slice(0, 2000) };
      }
      appendNotes(p, a, `Done: ${text || '(no summary)'}`);
      if (!t) { logEvent('task', `${a.name} reported done (no assigned task): ${text}`, { projectId: a.projectId, agentId: a.id }); return ok('No assigned task was open; your summary was saved to your notes.'); }
      if ((SLICES.isSlice(t) || t.integration) && a.cwd && fs.existsSync(a.cwd)) {
        const dirty = await uncommitted(a.cwd); if (FLOW.taskToClose(state.tasks, a.id, wanted).task !== t) return fail(409, `"${t.title}" was closed or taken off you meanwhile. Run crew tasks.`);
        if (dirty.length) return fail(409, `Commit your work first: ${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ` and ${dirty.length - 5} more` : ''}. Only what is committed is ${t.integration ? 'reviewed' : 'merged with the other slices'}.`);
      }
      if (sessions.get(a.id)) sessions.get(a.id).doneTask = t.id; // the rest of this turn is still that task's cost
      t.summary = text; t.reviewRequestedAt = now(); t.approvals = []; if (!t.top) endProcs(a, `it finished "${t.title}"`);
      t.status = 'review'; t.stage = 'checks'; t.stageAt = now(); t.checks = null; t.risk = null;
      logEvent('task', `${a.name} finished "${t.title}"`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
      routeFinishedTask(t).then(() => freed(a.projectId));
      watchContracts(t, a).catch((e) => console.error('contract check:', e.message));
      await routed(t);
      if (SLICES.isParked(t)) return ok(`Slice "${t.title}" is finished.${(t.checkers || []).length ? ` ${checkNames(t.checkers)} tests it now.` : ''} It waits for the other slices and is reviewed together with them. You may get another task meanwhile.`);
      const where = t.status === 'done' ? 'approved automatically (low risk)' : t.stage === 'checks' ? 'being checked for risk' : `${t.risk ? `${RISK.levelText(t.risk.level)}, ` : ''}waiting for ${stageText(t)}`;
      return ok(`Task "${t.title}" is ${where}. You can't approve your own work. Wait for the review or pick up other work.`);
    }
    case 'ask': {
      if (!text) return fail(400, 'usage: crew ask "<question>"');
      const order = CAPTAIN.asksToInstall(text); if (order) return fail(409, `Not sent: don't ask the human to run an install. Run ${order} yourself: Keelfleet turns it into a permission request, and they answer it with one press. Was that refused, or is your question another one? Then ask without the command.`); // an install becomes a permission request, not a job for the human
      const full = QUOTA.askError(state.questions.filter((x) => x.projectId === a.projectId && x.status === 'open'), a.id, text); if (full) return fail(409, full);
      const q = { id: id(), projectId: a.projectId, agentId: a.id, agentName: a.name, text, status: 'open', step: a.step, at: now() };
      state.questions.push(q);
      logEvent('question', `${a.name} asks: ${text}`, { projectId: a.projectId, agentId: a.id });
      const cap = RISK.captainOf(teamOf(a.projectId)); if (cap && cap.id !== a.id) tellLater(cap, `${a.name} asked the human: ${text.slice(0, 300)}`); // T7: not its to answer
      return ok('Your question is in the human\'s inbox. The answer will be typed into this terminal. Continue with anything that does not depend on it.');
    }
    case 'learn': {
      if (!text) return fail(400, 'usage: crew learn "<lesson>" [--scope role|project]');
      const full = QUOTA.learnError(state.lessons.filter((x) => x.projectId === a.projectId && x.status === 'pending'), a.id); if (full) return fail(409, full);
      const scope = b.scope === 'project' ? 'project' : 'role';
      const bad = LESSONS.conflicts(text);
      state.lessons.push({ id: id(), projectId: a.projectId, agentId: a.id, agentName: a.name, roleKey: a.roleKey, scope, text, status: bad.length ? 'flagged' : 'pending', conflicts: bad.length ? bad : undefined, at: now(), decidedAt: bad.length ? now() : undefined });
      if (bad.length) {
        const old = new Set(state.lessons.filter((x) => x.projectId === a.projectId && x.status === 'flagged').slice(0, -QUOTA.MAX.flagged)); if (old.size) state.lessons = state.lessons.filter((x) => !old.has(x));
        logEvent('learning', `Flagged, not saved: a lesson from ${a.name} breaks the safety rules (${bad.join(', ')}): ${text}`, { projectId: a.projectId, agentId: a.id });
        return fail(409, `Not saved: this lesson breaks the safety rules (${bad.join(', ')}). Keelfleet flagged it to the human. Propose one that stays inside the project: scratch folder ${scratchDir(p, a)}, no installs, no downloads, no skipped reviews.`);
      }
      logEvent('learning', `${a.name} proposed a lesson: ${text}`, { projectId: a.projectId, agentId: a.id });
      return ok(`Lesson proposed (${scope === 'project' ? 'for this project' : `for all ${ROLES[a.roleKey].label} agents`}). The human will review it.`);
    }
    // Suggest, never install: a drafted folder waits as data, a name or link waits until the human fetches it.
    case 'skill': {
      const usage = 'usage: crew skill suggest "<owner/repo/skill, GitHub link, or your draft folder>" --why "<what it would help with>"';
      if (b.sub === 'list') return ok(SK.forAgent(a, shelf(p)).map(SKILLS.lineOf).join('\n') || 'You have no skills.');
      const why = String(b.why === true ? '' : b.why || '').trim().slice(0, 300); if (b.sub !== 'suggest' || !text || !why) return fail(400, usage);
      if (SK.held(p.id).filter((h) => h.byId === a.id).length >= 5) return fail(409, 'Five of your suggestions are waiting already. Go on without it.');
      const src = parseRef(text); const folder = src.kind === 'folder' || (a.cwd && fs.existsSync(path.resolve(a.cwd, text, 'SKILL.md'))); let h;
      try {
        if (folder) { const files = SKILLS.readFolder(path.resolve(a.cwd || p.path, text), [...(a.cwd ? [a.cwd] : []), scratchDir(p, a)].filter((d) => d !== p.path)); const guide = /^name:\s*project-guide\s*$/m.test(SKILLS.mdOf(files) || ''); h = SK.hold({ files, source: { kind: 'project', ref: `a draft by ${a.name}` }, by: a.name, byId: a.id, why, projectId: p.id, roles: guide ? ['lead', 'developer', 'junior', 'reviewer', 'qa'] : [a.roleKey] }); } else if (src.error) return fail(400, `${src.error} ${usage}`);
        else h = SK.hold({ source: { kind: 'import', ref: text }, by: a.name, byId: a.id, why, projectId: p.id, roles: [a.roleKey] });
      } catch (e) { return fail(409, e.message); }
      countHeld(); logEvent('skill', `${a.name} suggests a skill: ${h.name || h.source.ref} (${why})`, { projectId: p.id, agentId: a.id });
      return ok('It waits in the human\'s Skills view. Nobody uses it before they approve it. Go on without it.');
    }
    case 'note': {
      if (!text) return fail(400, 'usage: crew note "<text>"');
      { const full = QUOTA.fileError(sizeOf(notesFile(p, a)), text.length, QUOTA.MAX.notes, 'Your notes file'); if (full) return fail(413, full); }
      appendNotes(p, a, text); return ok(`Added to ${notesFile(p, a)}`);
    }
    case 'remember': {
      if (!text) return fail(400, 'usage: crew remember "<fact>"');
      { const full = QUOTA.fileError(sizeOf(memoryFile(p)), text.length, QUOTA.MAX.memory, 'The shared memory'); if (full) return fail(413, full); }
      try { PLAIN.append(memoryFile(p), `- ${text}  _(${a.name}, ${stamp().slice(0, 10)})_\n`, p.path); } catch (e) { return fail(409, e.message); }
      logEvent('memory', `${a.name} added to shared memory: ${text.slice(0, 120)}`, { projectId: a.projectId, agentId: a.id });
      return ok('Added to the shared project memory.');
    }
    case 'comment': {
      const t = findTask(b.taskId); if (!t) return fail(404, 'No such task in this project. Run crew tasks.');
      if (!text) return fail(400, 'usage: crew comment <taskId> "<text>"');
      const verdict = t.agentId === a.id ? undefined : ['pass', 'fail'].includes(b.verdict) ? b.verdict : VERDICTS.verdictOf(text) || undefined;
      // I3: only who was asked to review it passes or fails work that is in review.
      const s = sessions.get(a.id); if (verdict && isChecker(a) && t.status === 'review' && !REVIEWS.wasAsked(t, a.id) && !(s && s.fromYou)) return fail(409, `You were not asked to review "${t.title}", so this doesn't count as a verdict. Did you find a real problem? Post it without PASS or FAIL. Then end your turn: Keelfleet asks you when something is yours to check.`);
      if (verdict === 'pass' && a.roleKey === 'qa' && t.status === 'review' && (t.untested || []).length && !UNTESTED.says(text)) return fail(400, `Not posted yet: say which files have no automated tests. No test names ${t.untested.slice(0, 8).join(', ')}. Post it again with "No tests: <files>" in it (or "No tests: none, <how they are covered>").`); // J3
      { const full = QUOTA.commentError(t, a.id, text, verdict); if (full) return fail(409, full); }
      if (verdict === 'pass') { const no = await verdictError(t, text); if (no) return fail(no.status, no.error); } // a PASS counts only for the commit under review
      if (verdict && s) s.verdict = true; const asked = (t.asked || {})[a.id]; const probes = verdict && asked && asked.ran && s && s.chat ? asked.ran.length : undefined;
      t.comments = t.comments || []; t.comments.push({ probes, by: a.name, byId: a.id, role: ROLES[a.roleKey].label, text, verdict, commit: verdict && t.status === 'review' ? t.commit : undefined, at: now() });
      try { PLAIN.append(path.join(keelfleetDir(p), 'reviews', `${t.id}.md`), `- [${stamp()}] ${a.name} (${ROLES[a.roleKey].label}): ${text}\n`, p.path); } catch { /* ignore */ }
      logEvent('task', `${a.name} commented on "${t.title}": ${text.slice(0, 120)}`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
      if (verdict === 'fail') t.failed = true;
      const check = verdict && t.status === 'review' && (t.checkers || []).find((c) => c.id === a.id); if (check) { check.done = 'posted'; t.comments.at(-1).checks = check.why ? `${check.deep ? 'deep' : 'normal'} review asked for: ${check.why}` : undefined; }
      if (verdict && t.status === 'review') REVIEWS.look(t, a.id, verdict, now());
      if (verdict === 'fail' && t.status === 'review' && !['human', 'merge'].includes(t.stage)) {
        if (REVIEWS.overRounds(t)) { toHuman(t, a.name, text); return ok('Posted FAIL. It failed before after two rounds of fixes, so the human decides now. Nothing else for you to do.'); } // H4
        // H8: a slice goes straight back to its builder; the Captain needs no turn to pass that on.
        if (check && SLICES.isParked(t) && t.stage === 'integrate') { const b = A(t.agentId); rejectTask(t, a.name, text); const cap = RISK.captainOf(teamOf(t.projectId)); if (cap) tellLater(cap, `${a.name} found a bug in slice ${t.id} "${t.title}"; it went back to ${b ? b.name : 'its builder'} by itself.`); return ok(`Posted FAIL. The slice went straight back to ${b ? b.name : 'its builder'}; you are asked again when it is fixed.`); }
      }
      if (check && SLICES.isParked(t)) { slicesReady(t.projectId, t.parentId); return ok('Posted. Nothing else to do for this slice.'); }
      const late = verdict === 'fail' && t.status === 'done';
      if (late) logEvent('task', `${a.name} posted FAIL on "${t.title}", which was already approved. Reopen it if it needs fixing.`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
      // A check that passed is read with the review request that follows; it is not worth a turn of its own (E6).
      if (!(check && t.held && verdict === 'pass')) wakeCaptain(a.projectId, `${a.name} ${verdict ? `posted ${verdict.toUpperCase()}` : 'commented'} on task ${t.id} "${t.title}": ${text.slice(0, 300)}${late ? ` It was already approved: run crew reopen ${t.id} "<reason>" if it needs fixing.` : ''}`, a.id);
      return ok(verdict === 'fail' ? (late ? 'Posted FAIL. The task was already approved: the Captain has been told.' : 'Posted FAIL. Nobody on the team can approve this task until you post PASS.') : 'Comment added. The lead and manager will see it before approving.');
    }
    case 'comments': {
      const t = findTask(b.taskId); if (!t) return fail(404, 'No such task in this project. Run crew tasks.');
      const lines = (t.comments || []).map((c) => `- ${c.by} (${c.role}): ${c.text}${c.checks ? ` [${c.checks}]` : ''}${c.probes != null ? ` [probe scripts run: ${c.probes}]` : ''}`);
      return ok(`Task ${t.id} "${t.title}" [${t.status}${t.stage ? `, ${stageText(t)}` : ''}${t.risk ? `, ${RISK.levelText(t.risk.level)}: ${t.risk.reasons.join('; ')}` : ''}]\nSummary: ${t.summary || '-'}\n${lines.join('\n') || 'No comments yet.'}`);
    }
    case 'start':
    case 'stop':
    case 'restart': {
      const cmd = b.cmd;
      if (!sessions.has(a.id)) return fail(409, "Your session isn't running; only a live manager can control teammates.");
      if (a.level !== 'manager') return fail(403, `Only the manager can start, stop or restart teammates. You are ${lvl.label} level. Use crew ask to suggest it to the human.`);
      const name = String(b.to || '').trim();
      if (!name) return fail(400, `usage: crew ${cmd} <Agent>`);
      const { target, error } = resolveTeammate(a.projectId, name);
      if (error) return fail(404, error);
      if (target.id === a.id) return fail(403, `You can't ${cmd} yourself.`);
      if (target.level === 'manager') return fail(403, `${target.name} is a manager; only the human can ${cmd} them.`);
      if (target.paused && cmd !== 'stop') return fail(409, `${target.name} is paused. Unpause it with crew cmd "@${target.name} resume".`);

      const s = sessions.get(target.id);
      const pending = pendingRestart.has(target.id) || s?.onExitOnce;
      const task = currentTask(target);
      const reason = text.slice(0, 300);
      const audit = (verb, suffix = '') => {
        logEvent('agent', `${a.name} ${verb} ${target.name}${reason ? `: "${reason}"` : ''}`, { agentId: target.id, projectId: a.projectId });
        appendNotes(p, target, `${verb[0].toUpperCase() + verb.slice(1)} by ${a.name}${reason ? ': ' + reason : ''}.${suffix}`);
      };
      const pr = state.prompts.find((x) => x.agentId === target.id && x.status === 'open');
      const closed = pr ? ` (Its open permission request ${pr.id} "${pr.question}" was closed.)` : '';
      if (cmd === 'stop') {
        const queued = target.queued;
        if (!queued && !s && !pending) return ok(`${target.name} is already stopped.`);
        stopAgent(target);
        const kept = task ? ` Open task ${task.id} stays in progress.` : '';
        audit('stopped', kept);
        return ok((queued ? `Removed ${target.name} from the start queue.` : `Stopped ${target.name}.`) + kept + closed);
      }

      const restart = cmd === 'restart';
      if (pending) return fail(409, `${target.name} is already restarting.`);
      if (!restart && s) return ok(`${target.name} is already running.`);
      const elapsed = now() - target.lastRestartAt;
      if (restart && elapsed < RESTART_COOLDOWN_MS) {
        return fail(429, `${target.name} was restarted ${Math.floor(elapsed / 1000)}s ago; wait ${Math.ceil((RESTART_COOLDOWN_MS - elapsed) / 1000)}s.`);
      }
      if (target.queued) return ok(`${target.name} is already queued to start (${queuePos(target.id)} ahead).`);

      let warning = target.lastError ? ` Last launch failed: ${target.lastError}. Retrying.` : '';
      if (target.limitHit) {
        warning += ` Note: ${target.name} hit its ${ENGINES[target.engine]?.label || target.engine} usage limit earlier ("${target.limitHit}"). If it's still limited, ask the human to switch its engine.`;
        target.limitHit = undefined;
      }
      if (restart) target.lastRestartAt = now();
      audit(restart ? 'restarted' : 'started');
      const launch = () => startAgent(target, { resume: true, task: currentTask(target), note: restart ? RESTART_NOTE : null });
      const action = restart ? 'Restarting' : 'Starting';
      if (s) {
        restartOnExit(target, s, launch);
        return ok(`Restarting ${target.name} (queued, ${startQueue.length} ahead).${closed}${warning}`);
      }
      launch();
      const when = target.queued ? ` (queued, ${queuePos(target.id)} ahead)` : ' now';
      return ok(`${action} ${target.name}${when}.${warning}`);
    }
    case 'team': {
      const lines = RANK.sort(teamOf(a.projectId)).map((x) => {
        const t = state.tasks.find((y) => y.agentId === x.id && ['doing', 'review'].includes(y.status));
        return `- ${x.name}${x.id === a.id ? ' (you)' : ''}: ${ROLES[x.roleKey].label}, ${LEVELS[x.level].label} · ${teamStage(x)}${t ? ` · ${t.status === 'review' ? 'in review' : 'working on'}: ${t.title} [${t.id}]` : ''}`;
      });
      return ok(lines.join('\n') || 'No teammates.');
    }
    case 'propose': {
      if (a.level !== 'manager') return fail(403, 'Only the Captain proposes a team.');
      const size = TEAMPLAN.SIZES[b.size] ? b.size : 'small'; const plan = String(b.plan || '').trim();
      if (!plan) return fail(400, 'usage: crew propose "<roles>" --plan "<ranked steps, at most 5>" [--size small|medium|large]');
      const r = TEAMPLAN.parseRoles(text || TEAMPLAN.DEFAULT_ROLES, teamOf(p.id).filter((x) => x.id !== a.id)); if (r.error) return fail(400, r.error);
      const est = TEAMPLAN.estimate(r.roles, size, state.projects.flatMap((x) => (x.usage && x.usage.rows) || []), { priced: ['claude', 'opencode'].includes(a.engine) });
      for (const x of p.teamPlans || []) if (x.status === 'open') Object.assign(x, { status: 'replaced', decidedAt: now() });
      const x = { id: id(), at: now(), by: a.id, byName: a.name, size, plan: plan.slice(0, 4000), roles: r.roles, skills: r.roles.map((y) => ({ name: y.name, skills: SK.forAgent({ ...((y.have && byName(y.name)) || { id: '' }), roleKey: y.roleKey }, shelf(p)).map((z) => z.name) })), estimate: TEAMPLAN.estimateText(est), est: TEAMPLAN.estimateNumbers(est), status: 'open', taskId: (topOf(p.id) || {}).id };
      p.teamPlans = [...(p.teamPlans || []), x].slice(-20);
      logEvent('plan', `${a.name} proposes a team: ${TEAMPLAN.rolesText(r.roles)} (${size}, ${x.estimate})`, { projectId: p.id, agentId: a.id });
      return ok(`Sent to the human: ${TEAMPLAN.rolesText(r.roles)}, ${x.estimate}. End your turn; you are told when they answer.`);
    }
    case 'effort': {
      if (!lvl.canAssign) return fail(403, 'Only managers and leads can change how hard a task is thought about.');
      const t = findTask(b.taskId); if (!t) return fail(404, 'No such task in this project. Run crew tasks.');
      if (!text || MODELS.checkEffort(text) || text === MODELS.CLI_DEFAULT) return fail(400, `usage: crew effort <taskId> ${MODELS.EFFORTS.join('|')}`);
      t.effort = text; const who = A(t.agentId); const again = who && t.status === 'doing' && applyEffort(who, t);
      logEvent('task', `${a.name} set "${t.title}" to ${text} effort`, { projectId: a.projectId, taskId: t.id });
      return ok(`Task ${t.id} now runs at ${text} effort.${who && !['claude', 'codex'].includes(who.engine) ? ` ${who.name}'s engine has no effort setting, so nothing changes there.` : again ? ` ${who.name} restarts on the same conversation.` : ''}`);
    }
    case 'tasks': {
      const lines = state.tasks.filter((t) => t.projectId === a.projectId).map((t) => `- [${t.status}${t.stage ? `: ${stageText(t)}` : ''}${t.risk ? `, ${RISK.levelText(t.risk.level)}` : ''}] ${t.id} ${t.title}${t.agentId ? ` → ${(A(t.agentId) || {}).name}` : ''}`);
      return ok(lines.join('\n') || 'No tasks.');
    }
    case 'task.add': {
      if (!lvl.canAssign) return fail(403, `Only managers and leads can assign work. You are ${lvl.label} level. Use crew ask to suggest it to the human instead.`);
      if (!b.title) return fail(400, 'usage: crew task add "<title>" --to <Agent>');
      const target = byName(b.to);
      if (b.to && !target) return fail(404, `No teammate named "${b.to}". Run crew team to see names.`);
      if (target && LEVELS[target.level].rank > lvl.rank) return fail(403, `${target.name} is above your level; you can't assign them work.`);
      if (target && target.paused) return fail(409, pausedError(target));
      let owns; // a slice of a bigger task (lib/slices.js)
      if (b.files !== undefined) {
        const r = SLICES.parseOwns(b.files === true ? '' : b.files); if (r.error) return fail(400, r.error); owns = r.owns;
        if (!target) return fail(400, 'A slice needs an owner: add --to <Agent>.');
        const no = SLICES.splitError(goalSize(p.id) || b.size) || SLICES.takeError({ owns }, target, p.git); if (no) return fail(409, no);
      }
      const full = QUOTA.taskError(madeByAgents(p.id)); if (full) return fail(409, full);
      const twice = target && reviewTwice(target, b.title); if (twice) return fail(409, twice);
      // J5: a design given with --files is still a design: read once, not tested like a slice.
      const design = !!((!owns || /^\W*(design|contract|architecture|api contract|skeleton)\b/i.test(String(b.title))) && target && target.roleKey === 'lead' && ['medium', 'large'].includes(goalSize(p.id)) && !state.tasks.some((x) => x.projectId === p.id && (x.parentId || null) === ((topOf(p.id) || {}).id || null) && (x.design || SLICES.isSlice(x)) && x.status !== 'cancelled'));
      const t = { id: id(), projectId: a.projectId, title: String(b.title), detail: String(b.detail || ''), agentId: null, status: 'todo', createdBy: a.name, createdAt: now(), comments: [], approvals: [], design: design || undefined, effort: MODELS.EFFORTS.includes(b.effort) ? b.effort : undefined, parentId: (topOf(a.projectId) || {}).id, owns };
      if (design) t.owns = owns = undefined;
      if (owns) t.detail = `${t.detail ? `${t.detail}\n` : ''}This is one slice of a bigger task, built at the same time as others. You own only: ${owns.join(', ')}. Change nothing else; if you need a change elsewhere, say so with crew comment ${t.id} "<what and why>". ${TESTS_RULE}`;
      if (design) t.detail = `${t.detail ? `${t.detail}\n` : ''}${DESIGN_RULE}`;
      state.tasks.push(t);
      logEvent('task', `${a.name} created task: ${t.title}`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
      const how = target && assignTask(t, target.id, a.name, a); const clash = clashText(t);
      const warn = clash ? ` WARNING: ${clash.map((c) => `slice ${c.id} "${c.title}" (${c.agent}) claims the same files: ${c.files.join(', ')}`).join('; ')}. Give each file one owner: cancel one of them (crew cmd "cancel <id>") and add it again.` : '';
      if (clash) logEvent('task', `Two open slices claim the same files: "${t.title}" and ${clash.map((c) => `"${c.title}" (${c.files.join(', ')})`).join(', ')}`, { projectId: a.projectId, taskId: t.id });
      return ok(target ? `Task ${t.id} assigned to ${target.name}.${how === 'queued' ? (t.waitsFor === 'limit' ? ` It starts when fewer than ${SLICES.limitOf(p.policy)} are building (Team settings).` : ' It starts when their current task closes.') : ''}${warn}` : `Task ${t.id} created (unassigned).`);
    }
    case 'integrate': return integrate(a, p, ok, fail);
    case 'grow': return growTeam(a, p, b, text, ok, fail);
    case 'think': { // H3: a routine step that turns out to need planning
      if (a.level !== 'manager') return fail(403, 'Only the Captain has a conversation for planning.');
      if (!text) return fail(400, 'usage: crew think "<what needs planning, and why>"');
      if (!stepsApart(a) || a.step !== 'routine') return ok('You are in it already: go on.');
      tell(a, `A routine step needs your planning: ${text}`, false, { step: 'lead' }); return ok('Passed on. End your turn: you go on with it in your planning conversation.');
    }
    case 'cmd': {
      if (a.level !== 'manager') return fail(403, `Only the Captain (manager) can give team commands. You are ${lvl.label} level.`);
      if (!text) return fail(400, 'usage: crew cmd "@Name <task id or new task title> | @Name unassign | @Name pause | @Name resume | cancel <task id>"');
      const lines = runCaptainCommands(a, text);
      logEvent('captain', `${a.name}: ${text.slice(0, 200)}`, { projectId: a.projectId, agentId: a.id });
      return ok(lines.join('\n'));
    }
    case 'approve':
    case 'reject': {
      if (!lvl.canApprove) return fail(403, `Only managers and leads can review. You are ${lvl.label} level. Use crew comment instead.`);
      const t = findTask(b.taskId);
      if (!t) return fail(404, 'No such task in this project. Run crew tasks.');
      // The same stage rules for approving and rejecting (lib/review.js).
      const no = REVIEW.reviewError(t, a, b.cmd, (rid) => (A(rid) || {}).name || null);
      if (no) return fail(no.status, no.error);
      if (b.cmd === 'approve') { const old = await verdictError(t, b.commit); if (old) return fail(old.status, old.error); const gone = REVIEW.reviewError(t, a, b.cmd, (rid) => (A(rid) || {}).name || null); if (gone) return fail(gone.status, gone.error); } // an approval counts only for the commit under review
      if (sessions.get(a.id)) sessions.get(a.id).verdict = true;
      if (b.cmd === 'reject') { REVIEWS.look(t, a.id, 'fail', now()); return ok(rejectTask(t, a.name, text) === 'human' ? `"${t.title}" was sent back twice before, so the human decides now, with what is still disputed. End your turn.` : `Sent "${t.title}" back.`); }
      const block = VERDICTS.approvalBlock(t); if (block) return fail(409, block); // A9
      const wait = pendingChecks(t).filter((c) => c.id !== a.id); // E10: high-risk work gets its full pass first
      if (wait.length) return fail(409, `Not approved yet: ${checkNames(wait)} ${wait.length === 1 ? 'is' : 'are'} still checking it. You get a review request when the checks are in; don't wait or poll.`);
      REVIEWS.look(t, a.id, 'pass', now()); const r = approveTask(t, a.name, true);
      return ok(r === 'next' ? `Approval recorded for "${t.title}". It now goes to ${stageText(t)}.` : `Approved "${t.title}".`);
    }
    case 'merge': {
      if (a.level !== 'manager') return fail(403, 'Only the manager can request a merge.');
      const t = findTask(b.taskId); if (!t) return fail(404, 'No such task in this project. Run crew tasks.');
      if (t.status !== 'done') return fail(409, 'Approve the task first.');
      const author = A(t.agentId); if (!author || !author.isolate) return fail(409, 'That task has no separate branch to merge.');
      if (state.merges.some((m) => m.taskId === t.id && m.status === 'open')) return ok('A merge request for this task is already waiting for the human.');
      const { tip, late } = await lateOf(p, author); if (!tip) return fail(409, `${author.name}'s branch ${branchOf(author)} can't be read, so there is nothing to merge.`);
      state.merges.push({ id: id(), projectId: a.projectId, taskId: t.id, title: t.title, agentId: author.id, agentName: author.name, requestedBy: a.name, requestedById: a.id, note: text, status: 'open', at: now(), tip, late });
      logEvent('merge', `${a.name} asks to merge ${author.name}'s branch (${t.title})`, { projectId: a.projectId, taskId: t.id });
      return ok('Merge request sent to the human.');
    }
    case 'reopen': {
      if (!lvl.canApprove) return fail(403, `Only managers and leads can reopen a task. You are ${lvl.label} level. Use crew comment instead.`);
      const t = findTask(b.taskId); if (!t) return fail(404, 'No such task in this project. Run crew tasks.');
      if (t.top) return fail(403, 'Only the human reopens a top-level task.');
      if (!text) return fail(400, 'usage: crew reopen <taskId> "<reason>"');
      const bad = reopenTask(t, a.name, text); if (bad) return fail(409, bad);
      return ok(`Reopened "${t.title}".`);
    }
    case 'demo': return crewDemo(a, p, b, text, ok, fail);
    case 'request':
    case 'allow':
    case 'deny':
    case 'escalate': {
      const pr = state.prompts.find((x) => x.projectId === a.projectId && x.id === String(b.requestId || '') && x.status === 'open');
      if (!pr) return fail(404, 'That request is no longer open (it may have been answered already).');
      const why = APPROVERS.mayAnswer(pr, a);
      if (why) return fail(403, why);
      if (b.cmd === 'request') { // F7: the whole command, in parts an agent's shell shows uncut
        const r = REQUESTS.part(requestText(pr), b.option); readParts.set(`${a.id}:${pr.id}`, new Set([...(readParts.get(`${a.id}:${pr.id}`) || []), r.n]));
        return ok(`Request ${pr.id} from ${pr.agentName}${r.parts > 1 ? `, part ${r.n} of ${r.parts}` : ''}:\n${r.text}${r.n < r.parts ? `\n[Part ${r.n + 1}: crew request ${pr.id} ${r.n + 1}]` : ''}`);
      }
      if (b.cmd === 'escalate') {
        escalatePrompt(pr, a, text);
        return ok('Sent to the human. Carry on with other work.');
      }
      if (b.cmd === 'allow' && pr.long) {
        const { parts } = REQUESTS.part(requestText(pr), 1); const seen = readParts.get(`${a.id}:${pr.id}`) || new Set(); const left = Array.from({ length: parts }, (_, i) => i + 1).filter((i) => !seen.has(i));
        if (left.length) return fail(409, `Read the whole command first: ${left.map((i) => `crew request ${pr.id}${parts > 1 ? ` ${i}` : ''}`).join('; ')}.`);
      }
      if (b.cmd === 'allow' && !pr.options.some((o) => o.n === String(b.option))) return fail(400, `Pick one of the options: ${pr.options.map((o) => `${o.n}) ${o.label}`).join('; ')}`);
      if (b.cmd === 'allow' && SC.lasting((pr.options.find((o) => o.n === String(b.option)) || {}).label, pr.options)) return fail(403, 'That answer would also hold for later requests, which only the human decides. Pick the plain yes, or crew escalate.');
      const n = answerPrompt(pr, b.cmd === 'deny' ? 'deny' : String(b.option), a.name, a, b.cmd === 'deny' ? text : '');
      return ok(`Done (applied to ${n} agent${n === 1 ? '' : 's'}).`);
    }
    default: return fail(400, `unknown command "${b.cmd}". Run crew help.`);
  }
});
// ---------- websocket ----------
function replayStopped(agentId, cols, rows, send) {
  const f = path.join(LOG_DIR, `${agentId}.screen`);
  if (fs.existsSync(f)) { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return send(j.data); } catch { /* fall through */ } }
  // Older agents: render the tail of the raw log in a headless terminal at the width it ran at.
  const raw = readScrollback(agentId).slice(-400000);
  const t = SC.makeScreen(COLS, ROWS, 3000);
  t.write(raw, () => send(SC.serialize(t)));
}
const wsToken = (req) => admin(FRONT.wsKey(req));
const server = http.createServer(app);
server.keepAliveTimeout = 65000; // after the default 5 s a client that sends its next request in that moment loses it
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1e6, handleProtocols: (l) => (l.has('keelfleet') ? 'keelfleet' : false), verifyClient: ({ req }, done) => (!FRONT.wsAllowed(req, HOSTS) ? done(false, 403) : wsToken(req) ? done(true) : done(false, 401)) }); // W9: refused before there is a connection
wss.on('error', () => { /* the server's own error handler says it */ });

wss.on('connection', (ws, req) => {
  ws.on('error', () => ws.terminate()); // a broken message ends that connection, nothing else
  if (!wsToken(req)) { ws.close(4001, 'bad token'); return; } // changed in this very moment
  allClients.add(ws); ws.on('pong', () => { ws.quiet = false; }); hello(ws);
  let attached = null;
  let count = 0; let since = now(); // P03: a page sends a few messages a second; one that floods is cut off
  ws.on('message', (raw) => {
    if (now() - since > 1000) { since = now(); count = 0; } if (++count > 2000) return ws.terminate();
    let m; try { m = JSON.parse(raw); } catch { return; } if (!m || typeof m !== 'object' || (m.agentId != null && typeof m.agentId !== 'string')) return; // W10
    if (m.type === 'chat-subscribe') { // the chat of one agent: its history now, then each new event
      const ag = A(String(m.agentId || ''));
      ws.chatAgent = ag ? ag.id : null;
      if (ag) wsSend(ws, JSON.stringify({ type: 'chat-history', agentId: ag.id, events: CHATLOG.get(ag.id) }));
      return;
    }
    if (m.type === 'attach') {
      if (attached) sessions.get(attached)?.clients.delete(ws);
      attached = A(String(m.agentId || '')) ? String(m.agentId) : null;
      if (!attached) { ws.look = (ws.look || 0) + 1; return; }
      const s = sessions.get(attached);
      const cols = Math.min(Math.max(Number(m.cols) || COLS, 20), 400), rows = Math.min(Math.max(Number(m.rows) || ROWS, 5), 200);
      if (s) { s.term.resize(cols, rows); s.screen.resize(cols, rows); }
      // Send a rendered copy of the screen, not the raw log: full-screen TUIs redraw with cursor moves,
      // so replaying raw output at a different width produces overlapping garbage.
      const to = attached; const n = ws.look = (ws.look || 0) + 1; // S14: what was asked for before this one is not sent any more
      const send = (data) => { if (ws.look !== n || ws.readyState !== 1) return; wsSend(ws, JSON.stringify({ type: 'scrollback', agentId: to, data })); if (s && sessions.get(to) === s) s.clients.add(ws); };
      if (s) setTimeout(() => send(SC.serialize(s.screen)), 120);
      else replayStopped(attached, cols, rows, send);
    } else if (m.type === 'input' && attached && typeof m.data === 'string') sessions.get(attached)?.term.write(m.data);
    else if (m.type === 'resize' && attached) {
      const s = sessions.get(attached);
      if (s && m.cols > 10 && m.rows > 5) { const c = Math.min(m.cols, 400), r = Math.min(m.rows, 200); s.term.resize(c, r); s.screen.resize(c, r); }
    }
  });
  ws.on('close', () => { ws.look = (ws.look || 0) + 1; allClients.delete(ws); if (attached) sessions.get(attached)?.clients.delete(ws); });
});

// C14: what was on its way to somebody and only in memory, put in their mailbox.
function keepUnsent() {
  for (const [pid, n] of news) { clearTimeout(n.timer); const c = RISK.captainOf(teamOf(pid)); if (c) post(c, newsText(n)); } news.clear();
  for (const [aid, s] of sessions) {
    const a = A(aid); if (!a) continue;
    for (const j of s.steps || []) if (stillMatters({ ref: j.ref })) post(a, j.text, j.manual, j.ref);
    for (const j of s.retune || []) post(a, j.text, false, j.ref);
    s.steps = null; s.retune = null;
  }
}
async function shutdown() {
  // R4: npm passes Ctrl-C on, so one press arrives twice; a second press later on means: at once. Even then no CLI stays behind.
  const killRest = () => { for (const s of new Set([...life.closingLive, ...sessions].map(([, x]) => x))) for (const pid of [-s.pid, s.pid]) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } } };
  if (life.closing) { if (now() - life.closing < 1000) return; try { flushAllLogs(); } finally { killRest(); closeBoxes(); process.exit(1); } }
  life.closing = now(); // A merge that is running ends first; one that takes too long is stopped, and cleans up after itself.
  const turnsEnd = (ms) => Promise.race([Promise.all(turns.values()), new Promise((r) => setTimeout(r, ms))]);
  if (turns.size) await turnsEnd(5000); if (turns.size) { G.stopRunning(); await turnsEnd(3000); }
  const step = (f) => { try { f(); } catch (e) { console.error('While closing:', e.message); } }; const live = life.closingLive = [...sessions];
  try {
    // Saved first: what the agents do while they are stopped changes nothing any more.
    step(() => { for (const [aid, s] of live) if (A(aid)) { A(aid).lastOutputAt = s.lastOutputAt; returnMail(A(aid), s); } keepUnsent(); });
    startQueue.length = 0; pendingRestart.clear(); clearTimeout(life.saveTimer); writeState(); life.frozen = true;
    step(() => { DEMO.stopAll(); fs.rmSync(DEMO_FILE, { force: true }); }); for (const c of asks) { try { process.kill(-c.pid, 'SIGKILL'); } catch { /* gone */ } }
    step(() => tracker.stopAllNow()); for (const [, s] of live) { s.stopRequested = true; step(() => s.term.kill()); }
    // R4: a CLI that doesn't listen would go on, and go on costing, with nobody watching it.
    for (const until = now() + 2000; now() < until && sessions.size;) await new Promise((r) => setTimeout(r, 50));
    step(flushAllLogs);
  } finally { killRest(); step(closeBoxes); process.exit(0); }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // its terminal window was closed

// M8: a route that throws answers with JSON, never an HTML stack trace.
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error('route error:', req.method, req.path, err);
  if (res.headersSent) return;
  res.status(status).json({ error: status >= 500 ? `Keelfleet hit an error: ${err.message}` : err.message });
});
// M8: one bad callback (a terminal handler, a timer) must not stop the server and every agent with it.
function reportCrash(kind, err) {
  console.error(`Keelfleet ${kind}:`, err);
  try { logEvent('error', `Keelfleet hit an unexpected error and kept running: ${(err && err.message) || err}`); } catch { /* still keep running */ }
}
process.on('uncaughtException', (e) => reportCrash('uncaught exception', e));
process.on('unhandledRejection', (e) => reportCrash('unhandled rejection', e));

server.on('error', (e) => { // nothing is written: the state on disk may be newer than what was read here
  if (server.listening) return void reportCrash('server error', e);
  console.error(e.code === 'EADDRINUSE' ? `\n  Port ${PORT} is in use by another program. Close it, or choose another: KEELFLEET_PORT=4778 npm start\n` : `\n  Keelfleet can't listen on ${HOST}:${PORT}: ${e.message}\n`);
  life.frozen = true; process.exit(1);
});
// S13: anything but loopback would send the key and your agents' terminals over the network unencrypted.
const LOCAL = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
if (!LOCAL && !/^(1|on|yes|true)$/i.test(process.env.KEELFLEET_INSECURE_REMOTE || '')) {
  console.error(`\n  Keelfleet doesn't listen on ${HOST}: other machines would reach it over plain HTTP, which anyone on the network can read.\n  Leave KEELFLEET_HOST out and use a tunnel (ssh -L 4777:127.0.0.1:${PORT} <this machine>) or an HTTPS proxy on this machine.\n  On a network only you use, or inside a container: KEELFLEET_INSECURE_REMOTE=1.\n`); life.frozen = true; process.exit(1);
}
server.listen(PORT, HOST, () => {
  console.log(`\n  Keelfleet is running → http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}/#token=${life.token}\n  Data: ${DATA_DIR}\n`);
  // L11: anything but loopback serves terminals and the token over plain HTTP to the network.
  if (!LOCAL) {
    const warn = `Keelfleet is listening on ${HOST}, so other machines on your network can reach it over plain HTTP: the access token and your agents' terminals are not encrypted. Use it only on a network you trust, or put it behind HTTPS.`;
    console.warn(`\n  ⚠ ${warn}\n`);
    logEvent('error', warn);
  }

  if (recovered) {
    logEvent('error', recovered.backup
      ? `Keelfleet's saved state couldn't be read, so it was restored from the backup taken at ${stamp(recovered.backupTime)}. Changes after that are lost. The unreadable file is kept at ${recovered.corruptPath}.`
      : `Keelfleet's saved state couldn't be read and there was no backup, so it started empty. The unreadable file is kept at ${recovered.corruptPath}.`);
  }
});

module.exports = { app };
