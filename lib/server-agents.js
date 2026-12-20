// Routes for agents: add, change, move, start, stop, remove.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { moveAgent, createAgent, removeWork };
const fs = require('fs');
const G = require('./git');
const { ROLES, LEVELS, inferRole } = require('./roles');
const { INSTALL_HELP } = require('./engines');
const RISK = require('./risk');
const MODELS = require('./models');
const SECRETS = require('./secrets');
const ENGINE_STATUS = require('./enginestatus');
const LOOKUP = require('./lookup');
const EDIT = require('./agentedit');
const HK = require('./housekeeping');
const REMOTES = require('./remotes');
const NEWWORK = require('./newwork');
const SLICES = require('./slices');
const PLAIN = require('./plainfile');
const { ENGINES, A, now, sessions, P, teamOf, state, slug, id, giveToken, CHATLOG, DEMO_ASK, statusTracker, dropToken, DATA_DIR, changes } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState } = require('./server-push');
const { branchOf, appendNotes, ensureProjectFiles, writeRoleFile, roleFile, ensureNotes, folderMissing } = require('./server-files');
const { tell, takesMail, forgetLogs, tellLater } = require('./server-mail');
const { startAgent, runsOn, identify } = require('./server-start');
const { stopAgent, restartOnExit, chatCapable, CHAT_CONFIG, effectiveMode, chatBlocker, chatInterrupt } = require('./server-chat');
const { switchEngine } = require('./server-engine');
const { closePrompts, closeAgentRequests } = require('./server-captain');
const { budgetBlock } = require('./server-usage');
const { checkpoint } = require('./server-procs');
const { computeChanges, inTurn } = require('./server-branches');
const { freed, countGoal, unpauseAgent, pauseAgent, currentTask } = require('./server-tasks');
const { reviewerGone } = require('./server-review');
const { slicesReady } = require('./server-slices');
const { lateOf, lateText, leakIn, pushBranch, doMerge, localBranches } = require('./server-merge');
const { forgetTreeItem } = require('./server-docs');
const { unassignTask } = require('./server-cards');
const { askForDemo, demoHow } = require('./server-demos');

// Which engines an agent can move to: installed and signed in (B1). A switch to any other one is refused.
app.get('/api/engines', async (req, res) => {
  const st = await ENGINE_STATUS.allStatus(ENGINES, { fresh: req.query.fresh === '1' });
  res.json({ engines: Object.fromEntries(Object.entries(st).map(([k, v]) => [k, { label: ENGINES[k].label, ...v }])) });
});
async function engineProblem(key) {
  if (!ENGINES[key] || key === 'shell') return { status: 400, error: 'unknown engine' };
  const st = await ENGINE_STATUS.oneStatus(key, ENGINES, { fresh: true });
  return st.ok ? null : { status: 409, error: `${ENGINES[key].label} is ${st.why}. ${INSTALL_HELP[key] || ''}`.trim() };
}
app.post(['/api/agents/:id/:action', '/api/projects/:id/engine'], async (req, res, next) => {
  const want = req.body && req.body.engine; const act = req.params.action;
  if (!want || (act && !['edit', 'engine', 'model', 'role'].includes(act))) return next();
  const a = act && A(req.params.id); if (a && a.engine === want) return next();
  if (act === 'model' && req.body.model && ENGINES[want] && !ENGINES[want].modelFlag) return next(); // the route says which engine takes no model
  const bad = await engineProblem(String(want)); if (bad) return res.status(bad.status).json({ error: bad.error });
  return next();
});
// ---------- clean up: what removed agents left behind ----------
// Delete a removed agent's worktree and branch, once its CLI has exited and it is this project's turn. Until then a new teammate
// of the same name gets another folder and branch: these are on their way out.
const leaving = new Map(); // agent -> project id
const slugsIn = (pid) => new Set([...teamOf(pid), ...[...leaving].filter(([, x]) => x === pid).map(([a]) => a)].map((x) => x.slug));
function removeWork(a, p, waitUntil = now() + 5000) {
  leaving.set(a, p.id);
  if (sessions.has(a.id) && now() < waitUntil) return void setTimeout(() => removeWork(a, p, waitUntil), 100);
  inTurn(p.id, () => dropWork(a, p)).catch(() => { /* closing: it stays, and clean-up finds it */ }).finally(() => leaving.delete(a));
}
function dropWork(a, p) {
  const branch = branchOf(a);
  try { G.dropWorktree(p.path, a.cwd); } catch (e) { logEvent('error', `Couldn't delete ${a.name}'s folder: ${e.message}`, { projectId: p.id }); }
  const br = G.tryGit(p.path, ['branch', '-D', branch]);
  if (!br.ok && !/not found/.test(br.out)) logEvent('error', `Couldn't delete branch ${branch} of ${a.name}: ${br.out}`, { projectId: p.id });
}
// ---------- shared teammates: one agent that can move between projects (e.g. a Captain) ----------
// Moving stops it, hands its open tasks back to the old project's board, and starts it fresh in the new
// project (its own branch there) if it was running. Returns an error message, or null when moved.
function moveAgent(a, to, by = 'You', { start = true } = {}) {
  const from = P(a.projectId);
  if (!to || to === from) return 'Pick another project.';
  if (teamOf(to.id).some((x) => x.name.toLowerCase() === a.name.toLowerCase())) return `"${to.name}" already has a teammate called ${a.name}. Rename one of them first.`;
  for (const t of state.tasks) if (t.agentId === a.id && !['done', 'cancelled'].includes(t.status)) unassignTask(t, by, false);
  closePrompts(a.id, 'moved to another project');
  if (from) {
    appendNotes(from, a, `Moved to project "${to.name}" by ${by}.`);
    forgetTreeItem(from.id, `a:${a.id}`);
    logEvent('agent', `${by} moved ${a.name} to "${to.name}"`, { agentId: a.id, projectId: from.id });
  }
  const s = sessions.get(a.id); const wasQueued = a.queued;
  const sl = LOOKUP.uniqueSlug(slug(a.name), slugsIn(to.id));
  Object.assign(a, { projectId: to.id, slug: sl, branch: undefined, cwd: undefined, baseBranch: undefined, hasRun: false, isolate: !!to.git, limitHit: undefined, lastError: undefined });
  if (from) { reviewerGone(from.id); freed(from.id); }
  logEvent('agent', `${a.name} joined from "${from ? from.name : 'another project'}" (moved by ${by})`, { agentId: a.id, projectId: to.id });
  const note = `You were moved from project "${from ? from.name : '?'}" to "${to.name}" by ${by}. Your notes for this project start fresh; read the shared memory before you begin.`;
  const relaunch = () => startAgent(a, { note });
  if (!start) stopAgent(a);
  else if (s) restartOnExit(a, s, relaunch);
  else { stopAgent(a); if (wasQueued) relaunch(); }
  pushState();
  return null;
}
// ---------- adding a teammate ----------
app.get('/api/roles/infer', (req, res) => {
  const key = inferRole(req.query.name, req.query.purpose);
  res.json({ roleKey: key, label: ROLES[key].label, level: ROLES[key].level });
});

function createAgent(p, { name, purpose, roleKey: rk, level: lv, engine, command, isolate, shared, model, mode, effort, tools }) {
  const roleKey = ROLES[rk] ? rk : inferRole(name, purpose);
  const level = LEVELS[lv] ? lv : ROLES[roleKey].level;
  const sl = LOOKUP.uniqueSlug(slug(name), slugsIn(p.id));
  const a = { id: id(), projectId: p.id, name: String(name).trim(), slug: sl, roleKey, level, purpose: purpose || '', engine: engine || 'claude', command: command || '',
    isolate: isolate !== false && p.git, shared: !!shared, model: engine === 'custom' ? '' : MODELS.cleanModel(model), effort: effort || '', tools: tools === 'all' ? 'all' : 'role', status: 'stopped', createdAt: now(), hasRun: false };
  // Chat is the default only for new agents whose engine has it (and only while chat is on); others use the terminal.
  a.mode = chatCapable(a.engine) && CHAT_CONFIG().on && mode !== 'terminal' ? 'chat' : 'terminal';
  state.agents.push(a); giveToken(a);
  logEvent('agent', `${a.name} joined as ${ROLES[roleKey].label} (${LEVELS[level].label})`, { agentId: a.id, projectId: p.id });
  return a;
}
app.post('/api/agents', (req, res) => {
  const { projectId, name, purpose, roleKey: rk, level: lv, engine, command, isolate, shared, model, task: firstTask, mode, effort, tools } = req.body || {};
  const p = P(projectId);
  if (!p) return res.status(400).json({ error: 'pick a project' });
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'name required' });
  const badName = EDIT.nameError(name); if (badName) return res.status(400).json({ error: badName });
  if (teamOf(p.id).some((x) => x.name.toLowerCase() === String(name).trim().toLowerCase())) return res.status(400).json({ error: 'an agent with that name already exists here' });
  if (engine === 'custom' && !command) return res.status(400).json({ error: 'command required for a custom engine' });
  if (engine === 'custom') { const bad = EDIT.commandError(command); if (bad) return res.status(400).json({ error: bad }); }
  if (engine && engine !== 'custom' && !ENGINES[engine]) return res.status(400).json({ error: `unknown engine ${engine}` });
  const badModel = MODELS.checkModel(model); if (badModel) return res.status(400).json({ error: badModel });
  const a = createAgent(p, { name, purpose, roleKey: rk, level: lv, engine, command, isolate, shared, model, mode, effort: MODELS.checkEffort(effort) ? '' : effort, tools });
  let t = null;
  if (firstTask && String(firstTask).trim()) {
    ensureProjectFiles(p);
    t = { id: id(), projectId: p.id, title: String(firstTask).trim(), detail: '', agentId: a.id, status: 'doing', top: a.level === 'manager', createdBy: 'You', createdAt: now(), assignedAt: now(), comments: [], approvals: [] };
    state.tasks.push(t); if (t.top) countGoal(t);
    appendNotes(p, a, `Assigned by You: ${t.title} (task ${t.id})`);
    logEvent('task', `You → ${a.name}: ${t.title}`, { projectId: p.id, taskId: t.id, agentId: a.id });
  }
  startAgent(a, { task: t });
  res.json(a);
});

// (Before the generic /:action route below, which would answer "unknown action".)
// Push the agent's branch to a remote, and give the page that opens a pull request for it (GitHub, GitLab, Bitbucket).
app.post('/api/agents/:id/push', async (req, res) => {
  const a = A(req.params.id); if (!a) return res.status(404).end();
  const p = P(a.projectId);
  if (!a.isolate || !p || !p.git) return res.status(409).json({ error: 'This agent works directly in the project folder; there is no branch of its own to push.' });
  const c = await computeChanges(a);
  if (c && c.uncommitted) return res.status(409).json({ error: `${a.name} has ${c.uncommitted} uncommitted change(s). Ask it to commit first; only commits are pushed.` });
  const o = await mergeOptions(p, a); const b = req.body || {};
  if (!o.remotes.length) return res.status(409).json({ error: 'This project has no git remote. Add one (git remote add origin <url>) to push and open pull requests.' });
  const remote = o.remotes.find((r) => r.name === String(b.remote || '')) || (b.remote ? null : o.remotes.find((r) => r.name === 'origin') || o.remotes[0]);
  if (!remote) return res.status(400).json({ error: `There is no remote called ${b.remote}.` });
  const base = b.base ? String(b.base) : o.target;
  if (base && !o.branches.includes(base)) return res.status(400).json({ error: `There is no branch called ${base} in the project.` });
  const tip = await G.tryGitAsync(p.path, ['rev-parse', '--verify', `refs/heads/${o.branch}`]); if (!tip.ok) return res.status(409).json({ error: `${a.name}'s branch ${o.branch} is gone.` });
  const leak = base && await leakIn(p, a, base, tip.out); if (leak) return res.status(409).json({ error: leak.replace(/^Not merged/, 'Not pushed') });
  const r = await pushBranch(p.path, remote.name, o.branch, tip.out); // G23: what was searched is what is pushed
  if (!r.ok) return res.status(409).json({ error: `git push to ${remote.name} failed: ${r.out.slice(-600)}` });
  const prUrl = REMOTES.compareUrl(remote.url, base, o.branch);
  logEvent('merge', `Pushed ${a.name}'s branch ${o.branch} to ${remote.name}${prUrl ? '; its pull request page is ready to open' : ''}`, { agentId: a.id, projectId: a.projectId });
  res.json({ ok: true, remote: remote.name, branch: o.branch, base, prUrl });
});
app.get('/api/agents/:id/chat', (req, res) => {
  const a = A(req.params.id); if (!a) return res.status(404).end();
  res.json({ mode: effectiveMode(a), chatWhy: chatCapable(a.engine) ? chatBlocker(a) : null, events: CHATLOG.get(a.id) });
});
app.post('/api/agents/:id/:action', async (req, res) => {
  const a = A(req.params.id); if (!a) return res.status(404).end();
  const p = P(a.projectId);
  try {
    switch (req.params.action) {
      case 'start': case 'unpause': { const broke = budgetBlock(P(a.projectId)); if (broke) return res.status(409).json({ error: broke }); if (a.paused) unpauseAgent(a, 'You'); else if (req.params.action === 'start') startAgent(a, { resume: true }); break; }
      case 'stop': stopAgent(a); break;
      case 'pause': pauseAgent(a, 'You'); break;
      case 'send': {
        const text = String(req.body.text || '').trim(); if (!text) return res.status(400).json({ error: 'message required' });
        const cap = RISK.captainOf(teamOf(a.projectId));
        // A10: new work given to the Captain in chat goes on the board, like any other top-level task.
        // { track: false } keeps it as chat only.
        const title = cap && cap.id === a.id && req.body.track !== false ? NEWWORK.newWork(text) : null;
        let t = null; let say = text;
        if (title) {
          t = { id: id(), projectId: a.projectId, title, detail: text === title ? '' : text.slice(0, 8000), priority: 'medium', agentId: a.id, top: true, fromChat: true, status: 'doing', createdBy: 'You', createdAt: now(), assignedAt: now(), comments: [], approvals: [] };
          state.tasks.push(t); countGoal(t);
          logEvent('task', `You → ${a.name}: ${title} (from your message)`, { projectId: a.projectId, taskId: t.id, agentId: a.id });
          say = `${text}\n\n[Keelfleet: this is on the board as top-level task ${t.id}. When all of it is approved, close it with crew done --task ${t.id}. If it belongs to a task you already manage, run crew cmd "cancel ${t.id}".]`;
        } else if (cap && cap.id === a.id && DEMO_ASK.test(text)) {
          askForDemo(P(a.projectId), 'You');
          say = `${text}\n\n[Keelfleet: ${demoHow(P(a.projectId))}]`;
        }
        const sent = tell(a, say, true);
        if (!sent && !takesMail(a)) return res.status(409).json({ error: 'agent is not running' });
        logEvent('message', `You → ${a.name}: ${text.slice(0, 160)}${sent ? '' : ' (it reads this when it starts)'}`, { agentId: a.id, projectId: a.projectId });
        pushState();
        return res.json({ ok: true, queued: !sent, task: t ? { id: t.id, title: t.title } : null });
      }
      case 'key': { // raw keys from the dashboard (e.g. answer a prompt by hand)
        const s = sessions.get(a.id); if (!s) return res.status(409).json({ error: 'agent is not running' });
        if (s.chat) { if (String(req.body.keys || '') === '\x1b') { chatInterrupt(a, s); break; } return res.status(409).json({ error: `${a.name} runs in chat mode: keys can't be typed into it.` }); }
        s.term.write(String(req.body.keys || '')); break;
      }
      case 'interrupt': { // stop what it is doing now, keeping the conversation
        const s = sessions.get(a.id); if (!s) return res.status(409).json({ error: 'agent is not running' });
        if (s.chat) chatInterrupt(a, s); else s.term.write('\x1b');
        break;
      }
      case 'mode': { // Chat or Terminal: a live agent restarts and resumes the same conversation
        const want = String((req.body || {}).mode || '');
        if (!['chat', 'terminal'].includes(want)) return res.status(400).json({ error: 'mode must be chat or terminal' });
        if (want === 'chat') {
          if (!chatCapable(a.engine)) return res.status(409).json({ error: `${a.engine === 'custom' ? 'A custom command' : (ENGINES[a.engine] || {}).label || a.engine} has no chat mode Keelfleet supports yet; it stays in the terminal.` });
          const why = chatBlocker(a); if (why) return res.status(409).json({ error: why });
        }
        const s = sessions.get(a.id);
        const was = s ? (s.chat ? 'chat' : 'terminal') : effectiveMode(a);
        a.mode = want; const { ask, ...trouble } = a.chatFallback || {}; a.chatFallback = ask && want === 'terminal' ? trouble : undefined; /* C4: you let it in because its chat didn't work, so another engine gives it Chat again */ a.chatNote = undefined;
        if (was !== want) {
          logEvent('agent', `${a.name} switched to ${want === 'chat' ? 'Chat' : 'Terminal'} by You`, { agentId: a.id, projectId: a.projectId });
          if (s) restartOnExit(a, s, () => startAgent(a, { resume: true }));
          else if (a.queued) { stopAgent(a); startAgent(a, { resume: true }); }
        }
        pushState();
        return res.json({ ok: true, mode: want, restarted: !!s && was !== want });
      }
      case 'checkpoint': if (!checkpoint(a, 'manual')) return res.status(409).json({ error: 'agent is not running' }); break;
      case 'role': {
        const { roleKey, level, purpose, engine } = req.body || {};
        if (roleKey && ROLES[roleKey]) a.roleKey = roleKey;
        if (level && LEVELS[level]) a.level = level;
        if (purpose !== undefined) a.purpose = String(purpose);
        if (engine && !ENGINES[engine]) return res.status(400).json({ error: 'unknown engine' });
        // M3: a new engine is a real switch (stop, hand-off in its notes, restart on the new CLI), never a relabel.
        if (engine && engine !== a.engine) switchEngine(a, engine);
        writeRoleFile(p, a);
        tell(a, `Your role was updated. Re-read your role brief at ${roleFile(p, a)}.`);
        logEvent('agent', `${a.name} is now ${ROLES[a.roleKey].label} (${LEVELS[a.level].label}) on ${(ENGINES[a.engine] || {}).label || a.engine}`, { agentId: a.id, projectId: a.projectId });
        break;
      }
      case 'engine': {
        const e = String((req.body && req.body.engine) || '');
        if (!ENGINES[e]) return res.status(400).json({ error: 'unknown engine' });
        switchEngine(a, e); break;
      }
      case 'merge': { // S06: what no review has seen is named first, and then exactly that is merged
        const b = req.body || {}; const r = await inTurn(p.id, async () => { const { tip, late } = await lateOf(p, a); if (b.tip !== (tip || '')) return { error: b.tip === undefined ? 'The request doesn\'t say which commit you looked at, so nothing was merged. Reload the page and look again.' : `${a.name} made new commits since this page was shown, so nothing was merged. Look at them, then press Merge again.`, stale: true }; const seen = state.tasks.some((t) => t.agentId === a.id && t.status === 'done'); return late && seen && b.confirm !== true ? { error: `${lateText([{ late, branch: branchOf(a) }])}.\n\nMerge anyway?`, needsConfirm: true } : doMerge(p, a, b.into, tip); });
        if (r.error) return res.status(409).json(r); break;
      }
      // AI settings: { engine?, model }. A new engine restarts the agent on it (with a hand-off); a new model on
      // the same engine restarts it with the CLI's resume, so it keeps its conversation where it can.
      case 'model': {
        const b = req.body || {};
        const m = MODELS.cleanModel(b.model); const bad = MODELS.checkModel(m);
        if (bad) return res.status(400).json({ error: bad });
        if (a.engine === 'custom') return res.status(409).json({ error: 'This teammate runs a custom command; put the model in the command.' });
        const e = b.engine ? String(b.engine) : a.engine;
        if (!ENGINES[e]) return res.status(400).json({ error: 'unknown engine' });
        if (m && m !== MODELS.CLI_DEFAULT && !ENGINES[e].modelFlag) return res.status(400).json({ error: `${ENGINES[e].label} doesn't take a model.` });
        if (e !== a.engine) { switchEngine(a, e, 'You', m); break; }
        if (m === (a.model || '')) break;
        const was = a.model || 'the default model'; a.model = m;
        logEvent('agent', `${a.name} now uses ${m || 'the default model'} on ${ENGINES[a.engine].label} (was ${was})`, { agentId: a.id, projectId: a.projectId });
        const s = sessions.get(a.id);
        if (s) restartOnExit(a, s, () => startAgent(a, { resume: true, task: currentTask(a), note: `Your model was changed to ${m || 'the default'}. Carry on with your task.` }));
        break;
      }
      // Rename: the name changes; its notes file, worktree and branch keep their place (the slug stays).
      case 'rename': {
        const nm = String((req.body && req.body.name) || '').trim();
        const bad = EDIT.nameError(nm, teamOf(a.projectId), a.id); if (bad) return res.status(400).json({ error: bad });
        if (nm === a.name) break;
        renameTo(p, a, nm); break;
      }
      // Edit agent: name, role and level in one go, by the human only (this route needs the human's token; no
      // crew command changes names, roles or levels). Promoting to Manager, or demoting the only Manager, needs
      // { confirm: true }: without it the answer is 409 with the question to ask. A new role or level rewrites the
      // role brief, takes effect at once (crew checks the level on every command) and restarts a running agent on
      // its conversation so it reads the new brief. Its tasks, reviews, notes, branch and worktree stay as they are.
      case 'edit': {
        const b = req.body || {};
        const plan = EDIT.planEdit(a, b, teamOf(a.projectId), { roles: ROLES, levels: LEVELS });
        if (plan.error) return res.status(400).json({ error: plan.error });
        const c = plan.changes;
        const engineTo = b.engine && String(b.engine) !== a.engine ? String(b.engine) : null;
        if (plan.confirm && b.confirm !== true) return res.status(409).json({ error: plan.confirm, needsConfirm: true });
        if (c.name) renameTo(p, a, c.name, !!(c.roleKey || c.level || engineTo));
        // A model belongs to an engine, so it is checked against the one it will run on.
        const runs = ['model', 'effort', 'tools'].filter((k) => c[k] !== undefined);
        if (c.model && c.model !== MODELS.CLI_DEFAULT && !(ENGINES[engineTo || a.engine] || {}).modelFlag) return res.status(400).json({ error: `${(ENGINES[engineTo || a.engine] || { label: 'This command' }).label} doesn't take a model.` });
        for (const k of runs) if (!(k === 'model' && engineTo)) a[k] = c[k];
        if (runs.length) { const on = runsOn(a); logEvent('agent', `${a.name} now runs on ${on.model || 'the default model'}${on.effort ? `, ${on.effort} effort` : ''}${a.tools === 'all' ? ', with all tools' : ''}`, { agentId: a.id, projectId: a.projectId }); }
        if (runs.length && !c.roleKey && !c.level && !engineTo) { const s = sessions.get(a.id); if (s) restartOnExit(a, s, () => startAgent(a, { resume: true, task: currentTask(a) })); }
        if (c.roleKey || c.level) {
          const was = `${ROLES[a.roleKey].label} (${LEVELS[a.level].label})`;
          if (c.roleKey) a.roleKey = c.roleKey;
          if (c.level) a.level = c.level;
          const now = `${ROLES[a.roleKey].label} (${LEVELS[a.level].label})`;
          try { writeRoleFile(p, a); } catch { /* rewritten at its next start */ }
          appendNotes(p, a, `Role changed from ${was} to ${now} by You.`);
          logEvent('agent', `${a.name} is now ${now} (was ${was})`, { agentId: a.id, projectId: a.projectId });
          const note = `Your role changed from ${was} to ${now}. Re-read your role brief at ${roleFile(p, a)}: what you may do has changed. Your tasks, notes and branch are unchanged.`;
          const s = sessions.get(a.id);
          if (s && !engineTo) restartOnExit(a, s, () => startAgent(a, { resume: true, task: currentTask(a), note }));
        }
        const live = !!sessions.get(a.id);
        if (engineTo) switchEngine(a, engineTo, 'You', c.model || ''); // restarts it, with the new role brief
        pushState();
        return res.json({ ok: true, changed: [...Object.keys(c), ...(engineTo ? ['engine'] : [])], restarted: !!((c.roleKey || c.level || engineTo || runs.length) && live) });
      }
      // A custom teammate's command. A running one restarts on the new command.
      case 'command': {
        if (a.engine !== 'custom') return res.status(409).json({ error: `${a.name} runs ${(ENGINES[a.engine] || {}).label || a.engine}; change its engine or model in AI settings.` });
        const c = String((req.body && req.body.command) || '').trim();
        const bad = EDIT.commandError(c); if (bad) return res.status(400).json({ error: bad });
        if (c === a.command) break;
        a.command = c;
        logEvent('agent', `${a.name} now runs: ${c.slice(0, 160)}`, { agentId: a.id, projectId: a.projectId });
        const s = sessions.get(a.id);
        if (s) restartOnExit(a, s, () => startAgent(a, { task: currentTask(a) }));
        break;
      }
      case 'share': {
        a.shared = !!(req.body && req.body.shared);
        logEvent('agent', `${a.name} is ${a.shared ? 'now shared: it can move between projects' : 'no longer shared'}`, { agentId: a.id, projectId: a.projectId });
        break;
      }
      case 'move': {
        if (!a.shared) return res.status(409).json({ error: `${a.name} isn't shared. Mark it as shared before moving it to another project.` });
        const to = P(req.body && req.body.projectId);
        if (!to) return res.status(400).json({ error: 'Pick a project to move it to.' });
        const err = moveAgent(a, to, 'You'); if (err) return res.status(409).json({ error: err });
        break;
      }
      case 'remove': {
        stopAgent(a);
        state.agents = state.agents.filter((x) => x !== a); statusTracker.forget(a.id); forgetTreeItem(a.projectId, `a:${a.id}`);
        dropToken(a.id); if (a.cwd) SECRETS.removeIdentity(DATA_DIR, a.cwd);
        state.tasks.forEach((t) => { if (t.agentId === a.id && !['done', 'cancelled'].includes(t.status)) { t.agentId = null; t.status = 'todo'; t.stage = null; t.queuedAt = undefined; } });
        closePrompts(a.id, 'agent removed');
        closeAgentRequests(a, 'agent removed');
        forgetLogs(a.id); changes.delete(a.id); reviewerGone(a.projectId); freed(a.projectId);
        if (p) for (const t of state.tasks.filter((x) => x.projectId === p.id && SLICES.isSlice(x))) slicesReady(p.id, t.parentId);
        // M7: "Also delete its work" removes its worktree and branch too; otherwise they stay for you to merge.
        const dropWork = req.body && req.body.deleteWork === true && a.isolate && a.cwd && p && a.cwd !== p.path;
        if (dropWork) removeWork(a, p);
        logEvent('agent', `${a.name} removed (${dropWork ? 'its worktree and branch deleted; notes kept' : 'notes and branch kept on disk'})`, { projectId: a.projectId });
        break;
      }
      default: return res.status(400).json({ error: 'unknown action' });
    }
  } catch (e) { return res.status(500).json({ error: e.message }); }
  pushState(); res.json({ ok: true });
});

app.get('/api/agents/:id/notes', (req, res) => {
  const a = A(req.params.id); if (!a) return res.status(404).end();
  const p = P(a.projectId);
  const f = ensureNotes(p, a);
  if (!fs.existsSync(roleFile(p, a))) writeRoleFile(p, a);
  res.json({ path: f, text: PLAIN.read(f, p.path), rolePath: roleFile(p, a), role: PLAIN.read(roleFile(p, a), p.path), cwd: a.cwd || p.path });
});
// Where an agent's work can go: local branches to merge into (agent branches left out), and git remotes to push to.
async function mergeOptions(p, a) {
  const current = await G.later(G.branchWork(p.path));
  const branches = (await localBranches(p)).filter((b) => !HK.AGENT_BRANCH.test(b));
  const base = a.baseBranch && a.baseBranch !== 'HEAD' ? a.baseBranch : null;
  const target = base && branches.includes(base) ? base : branches.includes(current) ? current : branches[0] || null;
  const remotes = REMOTES.parseRemotes((await G.tryGitAsync(p.path, ['remote', '-v'])).out);
  return { branch: branchOf(a), base, current, target, branches, remotes };
}
app.get('/api/agents/:id/merge-options', async (req, res) => {
  const a = A(req.params.id); if (!a) return res.status(404).end();
  const p = P(a.projectId);
  if (!a.isolate || !p || !p.git || folderMissing(p)) return res.json({ branches: [], remotes: [], note: 'This agent has no separate branch.' });
  res.json(await mergeOptions(p, a));
});
app.get('/api/agents/:id/changes', async (req, res) => {
  const a = A(req.params.id); if (!a) return res.status(404).end();
  if (!a.isolate || !a.cwd) return res.json({ files: [], diff: '', commits: [], note: 'This agent works directly in the project folder, so there is no separate branch to compare.' });
  const base = a.baseBranch || 'HEAD'; const p = P(a.projectId); const tip = (p && (await lateOf(p, a)).tip) || ''; // asked first: what is newer isn't in what is shown
  const c = await computeChanges(a) || { files: [] };
  const committed = await G.tryGitAsync(a.cwd, ['diff', '--no-color', `${G.refOf(base)}...HEAD`]);
  const working = await G.tryGitAsync(a.cwd, ['diff', '--no-color', 'HEAD', '--', '.', ':(exclude).keelfleet', ':(exclude).claude']);
  const untracked = await G.tryGitAsync(a.cwd, ['ls-files', '--others', '--exclude-standard']);
  const log = await G.tryGitAsync(a.cwd, ['log', '--oneline', '--no-color', `${G.refOf(base)}..HEAD`]);
  let diff = (committed.ok ? committed.out : '') + (working.ok && working.out ? `\n${working.out}` : '');
  if (untracked.ok && untracked.out) diff += `\n# New files not yet committed:\n${untracked.out.split('\n').map((f) => `#   ${f}`).join('\n')}`;
  res.json({ base, tip, branch: branchOf(a), files: c.files, uncommitted: c.uncommitted, diff: diff.slice(0, 400000), commits: log.ok && log.out ? log.out.split('\n') : [] });
});
// ---------- Captain commands (crew cmd; parsing in lib/captain.js) ----------
// Rename a teammate: its notes file, worktree and branch keep their place (the slug stays). quiet: don't tell it now
// (it is about to restart with a note of its own).
function renameTo(p, a, nm, quiet = false) {
  const was = a.name;
  a.formerNames = EDIT.withFormerName(a.formerNames, was, nm); a.name = nm;
  identify(a, p, (sessions.get(a.id) || {}).pid);
  try { writeRoleFile(p, a); } catch { /* rewritten at its next start */ }
  appendNotes(p, a, `Renamed from ${was} to ${nm} by You.`);
  if (!quiet) tellLater(a, `You were renamed from ${was} to ${nm}: use ${nm} from now on. Your notes, branch and working folder are unchanged. Re-read your role brief at ${roleFile(p, a)}.`);
  logEvent('agent', `${was} was renamed to ${nm}`, { agentId: a.id, projectId: a.projectId });
}
