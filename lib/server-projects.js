// Routes for projects: add, change, move, clean up, delete.
const fs = require('fs');
const path = require('path');
const os = require('os');
const G = require('./git');
const { ROLES } = require('./roles');
const TREE = require('./tree');
const ONBOARD = require('./onboarding');
const USAGE = require('./usage');
const RTK = require('./rtk');
const { pin, take } = require('./deletion');
const SECRETS = require('./secrets');
const LOOKUP = require('./lookup');
const EDIT = require('./agentedit');
const HK = require('./housekeeping');
const SLICES = require('./slices');
const DEMO = require('./demo');
const PLAIN = require('./plainfile');
const AGENTENV = require('./agentenv');
const SANDBOX = require('./sandbox');
const { id, now, state, slug, PROJECTS_DIR, SK, DATA_DIR, P, teamOf, ENGINES, giveToken, ROOT, dropToken, changes, sessions, LOG_DIR, starting, pendingRestart } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState, usageBrief } = require('./server-push');
const { ensureProjectFiles, memoryFile, folderMissing, keelfleetDir, branchOf } = require('./server-files');
const { shelf, countHeld } = require('./server-skills');
const { forgetLogs } = require('./server-mail');
const { startAgent } = require('./server-start');
const { stopAgent, restartOnExit } = require('./server-chat');
const { envAllow, sandboxMeans, sandboxed } = require('./server-launch');
const { switchEngine } = require('./server-engine');
const { sweepPrompts } = require('./server-requests');
const { projectUsage, budgetOf, stopForBudget, budgetBlock } = require('./server-usage');
const { inTurn } = require('./server-branches');
const { freed, pauseAgent, unpauseAgent, currentTask } = require('./server-tasks');
const { toTrash } = require('./server-backups');
const { moveAgent, removeWork } = require('./server-agents');

// On or off counts for everything that runs: agents start again, and a demo stops. Conversations are kept in another place in the
// sandbox, so each agent starts a new one from its notes.
function setSandbox(p, on) {
  p.policy.sandbox = on || undefined; logEvent('project', on ? 'Sandbox mode is on: agents start again inside the sandbox' : 'Sandbox mode is off', { projectId: p.id }); DEMO.stop(p.id); if (p.demo && ['starting', 'running'].includes(p.demo.status)) p.demo = { ...p.demo, status: 'stopped' };
  for (const a of teamOf(p.id)) {
    const s = sessions.get(a.id); const going = (s && !s.stopRequested) || starting.has(a.id) || a.queued || pendingRestart.has(a.id);
    a.chatSession = undefined; a.talks = undefined; a.lastRunMode = undefined; a.hasRun = false; if (!going) continue;
    const go = () => startAgent(a, { task: currentTask(a), note: `Sandbox mode was turned ${on ? 'on' : 'off'}, so you were started again.` }); if (s) restartOnExit(a, s, go); else { stopAgent(a); go(); }
  }
}

// ---------- http ----------
const expandHome = (d) => path.resolve(String(d || '').replace(/^~(?=$|\/)/, os.homedir()));
function addProject(abs, name, extra = {}) {
  // N21: agents work on branches of the whole repository, so a part of one can't be a project.
  const top = G.isRepo(abs) && G.tryGit(abs, ['rev-parse', '--show-toplevel']); if (top && top.ok && !LOOKUP.sameFolder(top.out, abs)) throw new Error(`it is a part of the git repository ${top.out}. Add that folder instead.`);
  const p = { id: id(), name: name || path.basename(abs), path: abs, createdAt: now(), git: G.isRepo(abs), policy: { route: 'captain' }, tree: TREE.emptyLayout(), ...extra };
  ensureProjectFiles(p); state.projects.push(p); // a folder that can't be used isn't added
  logEvent('project', `Project "${p.name}" added`, { projectId: p.id });
  pushState();
  return p;
}
// A new folder with a git repo and a first commit, so agents can branch from it at once.
function createRepo(dir, files = {}) {
  if (fs.existsSync(dir) && (!fs.statSync(dir).isDirectory() || fs.readdirSync(dir).length)) throw new Error(`${dir} already exists and is not empty. Pick another name.`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
  G.git(dir, ['init', '-q']); G.tryGit(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  // Use the user's git identity; only when none is set, commit as Keelfleet so the first commit can't fail.
  const who = G.tryGit(dir, ['config', 'user.email']).ok ? [] : ['-c', 'user.name=Keelfleet', '-c', 'user.email=keelfleet@localhost'];
  G.git(dir, [...who, 'add', '-A']);
  G.git(dir, [...who, 'commit', '-q', '--allow-empty', '-m', 'Start project with Keelfleet']);
}
const folderName = (name) => { const s = slug(name); return s === 'agent' && !/agent/i.test(name) ? 'project' : s; };
const projectNameError = (n) => (!n ? 'A project name is required.' : n.length > 80 ? 'Keep the project name under 80 characters.' : null);

// Add a project: an existing folder ({ path, name }), or a new blank one ({ create: true, name, path? = parent folder }).
app.post('/api/projects', (req, res) => {
  const { name, path: dir, create } = req.body || {};
  if (create) {
    const nm = String(name || '').trim();
    const bad = projectNameError(nm); if (bad) return res.status(400).json({ error: bad });
    const abs = path.join(dir ? expandHome(dir) : PROJECTS_DIR, folderName(nm));
    if (state.projects.some((x) => LOOKUP.sameFolder(x.path, abs))) return res.status(400).json({ error: 'That folder is already a project' });
    try { createRepo(abs, { 'README.md': `# ${nm}\n\nCreated with Keelfleet.\n` }); } catch (e) { return res.status(400).json({ error: e.message }); }
    return res.json(addProject(abs, nm));
  }
  const abs = expandHome(dir);
  if (!dir || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return res.status(400).json({ error: 'Folder not found: ' + abs });
  const dup = state.projects.find((x) => LOOKUP.sameFolder(x.path, abs)); // L4: also through a symlink or another spelling
  if (dup) return res.status(400).json({ error: `That folder is already the project "${dup.name}"` });
  try { res.json(addProject(abs, name ? String(name).trim().slice(0, 80) : undefined)); } catch (e) { res.status(400).json({ error: `Keelfleet can't use this folder: ${e.message}` }); }
});
require('./skillroutes').skillRoutes(app, { SK, dataDir: DATA_DIR, project: P, shelf, roles: () => ROLES, id, expandHome: (d) => expandHome(d), agentsOf: (p) => (p ? teamOf(p.id) : state.agents), usedCount: (n) => (state.skillUse || {})[n] || 0,
  lessons: (p) => state.lessons.filter((l) => l.status === 'approved' && (!p || l.projectId === p.id)).slice(-50).map((l) => ({ id: l.id, text: l.text, agentName: l.agentName, roleKey: l.scope === 'role' ? l.roleKey : undefined })),
  changed: () => { countHeld(); pushState(); }, log: (text, p) => logEvent('skill', text, p ? { projectId: p.id } : {}) });
// ---------- RTK (lib/rtk.js): optional, installed by you, never by Keelfleet (E13) ----------
app.get('/api/rtk', async (req, res) => res.json({ ...(await RTK.detect()), on: !!(state.rtk && state.rtk.on), engines: Object.keys(RTK.SETUP).filter((e) => RTK.ready(DATA_DIR, e)), errors: (state.rtk && state.rtk.errors) || {} }));
app.post('/api/rtk', async (req, res) => {
  if (!(req.body && req.body.on)) { if (state.rtk) state.rtk.on = false; logEvent('project', 'RTK is off. Teammates run without it from their next start.'); pushState(); return res.json({ on: false }); }
  const d = await RTK.detect(); if (!d.installed) return res.status(409).json({ error: `RTK is not installed${d.other ? ' (the rtk on your PATH is another program)' : ''}. Install it yourself with: ${d.install}`, ...d });
  const errors = {}; const used = [...new Set(['claude', ...state.agents.map((a) => a.engine)])].filter((e) => RTK.SETUP[e] && ENGINES[e]);
  for (const e of used) { const bad = await RTK.setUp(DATA_DIR, e); if (bad) errors[e] = bad; }
  const ok = used.filter((e) => !errors[e]); if (!ok.length) return res.status(409).json({ error: Object.values(errors)[0] });
  state.rtk = { on: true, at: now(), from: await RTK.savings(), errors };
  logEvent('project', `RTK is on for ${ok.map((e) => ENGINES[e].label).join(', ')}. Teammates use it from their next start.`);
  pushState(); res.json({ on: true, engines: ok, errors });
});
// ---------- a project's settings ----------
app.patch('/api/projects/:id', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  if (req.body && req.body.budget !== undefined) {
    const b = USAGE.checkBudget(req.body.budget); if (b.error) return res.status(400).json({ error: b.error });
    const t = projectUsage(p); const same = b.budget && p.budget && p.budget.unit === b.budget.unit && !req.body.budget.restart;
    // Raising it keeps counting from when it was set; another unit, or restart, counts from now.
    p.budget = b.budget ? { ...b.budget, from: same ? p.budget.from : { tokens: USAGE.tokens(t), cost: t.cost } } : undefined;
    const st = budgetOf(p); if (st && st.level === 'warn') p.budget.warned = true;
    logEvent('budget', st ? `Budget set: ${USAGE.budgetText(st)} used` : 'Budget turned off', { projectId: p.id });
    if (st && st.level === 'over') stopForBudget(p);
  }
  const pol = (req.body && req.body.policy) || {};
  if (req.body && req.body.name !== undefined) {
    // Only the display name: the folder, its path, .keelfleet and every agent's branch stay as they are.
    const nm = String(req.body.name).trim(); const bad = EDIT.projectNameError(nm, state.projects, p.id);
    if (bad) return res.status(400).json({ error: bad });
    if (nm !== p.name) { const was = p.name; p.name = nm; logEvent('project', `Project "${was}" renamed to "${nm}"`, { projectId: p.id }); }
  }
  if (pol.builders !== undefined) {
    const n = Number(pol.builders); if (!Number.isInteger(n) || n < 1 || n > 8) return res.status(400).json({ error: 'Choose how many may build at once, from 1 to 8.' });
    if (n !== SLICES.limitOf(p.policy)) { p.policy.builders = n; logEvent('project', `At most ${n} teammate${n === 1 ? '' : 's'} build${n === 1 ? 's' : ''} at once`, { projectId: p.id }); freed(p.id); }
  }
  if (pol.envAllow !== undefined) { // K2
    const r = AGENTENV.parseAllow(pol.envAllow); if (r.error) return res.status(400).json({ error: r.error });
    if (r.names.join() !== envAllow(p).join()) { p.policy.envAllow = r.names.length ? r.names : undefined; p.envTold = undefined; logEvent('project', r.names.length ? `Agents here may see these variables of yours: ${r.names.join(', ')}. Restart a running agent to give it them` : 'Agents here get none of your secret variables', { projectId: p.id }); }
  }
  if (pol.sandboxHosts !== undefined) { // S03
    const r = SANDBOX.parseHosts(pol.sandboxHosts); if (r.error) return res.status(400).json({ error: r.error });
    if (r.list.join() !== (p.policy.sandboxHosts || []).join()) { p.policy.sandboxHosts = r.list.length ? r.list : undefined; logEvent('project', r.list.length ? `Sandboxed agents here may also reach: ${r.list.join(', ')}. Restart a running agent to give it them` : 'Sandboxed agents here reach only their AI provider', { projectId: p.id }); }
  }
  if (pol.sandbox !== undefined) {
    if (typeof pol.sandbox !== 'boolean') return res.status(400).json({ error: 'sandbox is true or false.' });
    const why = pol.sandbox && sandboxMeans().why; if (why) return res.status(409).json({ error: `Sandbox mode isn't available here: ${why}.` });
    if (pol.sandbox !== sandboxed(p)) setSandbox(p, pol.sandbox);
  }
  if (['captain', 'human'].includes(pol.route) && pol.route !== p.policy.route) {
    p.policy.route = pol.route;
    logEvent('project', `Permission requests now go to ${p.policy.route === 'captain' ? 'the Captain (manager)' : 'you'}`, { projectId: p.id });
  }
  pushState(); res.json({ ...p, usage: usageBrief(p) });
});
// Pause or resume the whole team (admin button in the Simple view).
app.post('/api/projects/:id/pause', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const pause = !!(req.body && req.body.paused);
  const broke = !pause && budgetBlock(p); if (broke) return res.status(409).json({ error: broke });
  const changed = teamOf(p.id).filter((a) => (pause ? pauseAgent(a, 'You') : unpauseAgent(a, 'You'))).map((a) => a.name);
  logEvent('project', `${pause ? 'Paused' : 'Resumed'} the whole team${changed.length ? ` (${changed.join(', ')})` : ''}`, { projectId: p.id });
  if (pause) sweepPrompts();
  pushState(); res.json({ paused: pause, changed });
});
app.post('/api/projects/:id/engine', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const e = String((req.body && req.body.engine) || '');
  if (!ENGINES[e]) return res.status(400).json({ error: 'unknown engine' });
  const from = req.body && req.body.from;
  let n = 0;
  for (const a of teamOf(p.id)) if (a.engine !== 'custom' && (!from || a.engine === from)) { try { if (switchEngine(a, e)) n++; } catch { /* ignore */ } }
  logEvent('project', `Switched ${n} agent(s) to ${ENGINES[e].label}`, { projectId: p.id });
  pushState(); res.json({ ok: true, switched: n });
});
// The sample project (lib/onboarding.js): a small working repo with a team and tasks. Agents are added
// stopped, so nothing runs until the user presses Resume. { engine? } picks their AI engine.
app.post('/api/projects/sample', (req, res) => {
  const X = ONBOARD.SAMPLE;
  const engine = String((req.body && req.body.engine) || 'claude');
  if (!ENGINES[engine] || engine === 'shell') return res.status(400).json({ error: `unknown engine ${engine}` });
  let dir = path.join(PROJECTS_DIR, X.folder); let n = 1;
  while (fs.existsSync(dir) || state.projects.some((x) => x.path === dir)) dir = path.join(PROJECTS_DIR, `${X.folder}-${++n}`);
  try { createRepo(dir, X.files); } catch (e) { return res.status(400).json({ error: e.message }); }
  const p = addProject(dir, n > 1 ? `${X.name} (${n})` : X.name, { sample: true });
  try { PLAIN.append(memoryFile(p), `\n${X.memory}`, p.path); } catch { /* ignore */ }
  const agentIds = {};
  for (const d of X.agents) {
    const a = { id: id(), projectId: p.id, name: d.name, slug: slug(d.name), roleKey: d.roleKey, level: ROLES[d.roleKey].level, purpose: d.purpose || '', engine, command: '',
      isolate: p.git, shared: !!d.shared, status: 'stopped', createdAt: now(), hasRun: false };
    state.agents.push(a); giveToken(a); agentIds[d.key] = a.id;
  }
  const folderIds = {};
  for (const f of X.folders) { const r = TREE.apply(p.tree, { op: 'folder.add', group: f.group, name: f.name }, () => id()); p.tree = r.layout; folderIds[f.key] = r.folderId; }
  for (const d of X.tasks) {
    const t = { id: id(), projectId: p.id, title: d.title, detail: d.detail || '', priority: d.priority || 'medium', agentId: d.agent ? agentIds[d.agent] : null,
      status: d.status || 'todo', createdBy: 'Keelfleet sample', createdAt: now(), comments: [], approvals: [] };
    if (t.status === 'done') Object.assign(t, { doneAt: now(), approvedBy: 'Keelfleet sample', summary: 'Project, CLI and first tests in place.' });
    state.tasks.push(t);
    if (d.folder) p.tree = TREE.apply(p.tree, { op: 'move', item: `t:${t.id}`, to: `f:${folderIds[d.folder]}` }).layout;
  }
  logEvent('project', `Sample project loaded with ${X.agents.length} teammates and ${X.tasks.length} tasks. Press Resume on a teammate to start it.`, { projectId: p.id });
  pushState(); res.json(p);
});

// Removes the project from Keelfleet. Shared teammates move to another project instead.
// By default its files stay on disk. With { deleteFiles: true, confirmName: <the project's name> } the
// project folder (with its .keelfleet folder and agent worktrees) and its agents' logs are deleted too,
// unless the folder is one that must never be deleted (see lib/deletion.js).
app.delete('/api/projects/:id', (req, res) => inTurn(req.params.id, async () => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const b = req.body || {};
  const deleteFiles = b.deleteFiles === true;
  let rest = state.projects.filter((x) => x !== p); let found = null;
  if (deleteFiles) {
    if (b.confirmName !== p.name) return res.status(400).json({ error: `Type the project name "${p.name}" to confirm.` });
    found = pin(p.path, { home: os.homedir(), protect: [DATA_DIR, ROOT], others: rest.map((x) => x.path) }); if (found.why) return res.status(400).json({ error: found.why });
  }
  // L7: shared teammates go to the project you chose (moveSharedTo), else the first other one, and stay stopped
  // there until you start them: they never start working in a project you didn't pick.
  const dest = b.moveSharedTo ? rest.find((x) => x.id === b.moveSharedTo) : rest[0];
  if (b.moveSharedTo && !dest) return res.status(400).json({ error: 'Pick another of your projects for the shared teammates.' });
  DEMO.stop(p.id);
  let aside = null;
  if (deleteFiles) { // S10: first the folder, then what Keelfleet knows about it: when the folder can't go, the project stays
    const staff = teamOf(p.id); for (const a of staff) stopAgent(a); const end = now() + 8000; while (staff.some((a) => sessions.has(a.id)) && now() < end) await new Promise((r) => setTimeout(r, 100)); // a running agent could still write into it
    const still = staff.filter((a) => sessions.has(a.id)).map((a) => a.name); const r = still.length ? { why: `${still.join(', ')} didn't stop, so nothing was deleted. Try again in a moment.` } : take({ ...found, opts: { ...found.opts, others: state.projects.filter((x) => x !== p).map((x) => x.path) } });
    if (r.why) { logEvent('error', `Project "${p.name}" wasn't deleted: ${r.why}`, { projectId: p.id }); pushState(); return res.status(409).json({ error: r.why }); } aside = r.aside; rest = state.projects.filter((x) => x !== p);
  }
  const kept = [], gone = [];
  const dropWork = !deleteFiles && b.removeWork === true && !folderMissing(p);
  for (const a of teamOf(p.id)) {
    if (a.shared && dest && !moveAgent(a, dest, 'Keelfleet', { start: false })) kept.push(a.name);
    else { stopAgent(a); gone.push(a.id); if (dropWork && a.isolate && a.cwd && a.cwd !== p.path) removeWork({ ...a }, p); }
  }
  for (const x of state.agents) if (gone.includes(x.id)) { dropToken(x.id); if (x.cwd) SECRETS.removeIdentity(DATA_DIR, x.cwd); }
  for (const aid of gone) { forgetLogs(aid); changes.delete(aid); } // M7: terminal logs go with the agents, files kept or not
  // A project removed with its folder kept can be brought back (its agents stopped); a deleted folder can't.
  const own = (k) => state[k].filter((x) => x.projectId === p.id);
  const undo = deleteFiles ? null : toTrash('project', p.name, p.id, { project: p, agents: own('agents'), tasks: own('tasks'), lessons: own('lessons'), questions: own('questions'), merges: own('merges') });
  for (const k of ['agents', 'tasks', 'lessons', 'questions', 'prompts', 'merges']) state[k] = state[k].filter((x) => x.projectId !== p.id);
  state.projects = rest;
  let failed = null;
  if (deleteFiles) {
    pushState();
    if (aside) try { await fs.promises.rm(aside, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { failed = `${e.message}. What is left is in ${aside}`; }
  }
  const what = !deleteFiles ? `removed from Keelfleet (files kept${dropWork ? '; its agents\' worktrees and branches deleted' : ''})` : failed ? `removed from Keelfleet; deleting ${p.path} failed: ${failed}` : `deleted, with its folder ${p.path}`;
  logEvent('project', `Project "${p.name}" ${what}${kept.length ? `; ${kept.join(', ')} moved to "${dest.name}" (stopped: start ${kept.length > 1 ? 'them' : 'it'} there when you want)` : ''}`);
  pushState(); res.json({ ok: true, moved: kept, deleted: deleteFiles && !failed, error: failed || undefined, undo });
}));
// ---------- relocate: the project's folder moved ----------
// Points the project at its new folder, moves its agents' working folders with it, and repairs git's links
// between the main folder and the agents' worktrees (both moved together). Running agents restart there.
app.post('/api/projects/:id/relocate', (req, res) => inTurn(req.params.id, () => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const raw = String((req.body && req.body.path) || '').trim();
  const abs = raw ? expandHome(raw) : '';
  let st = null; try { st = fs.statSync(abs); } catch { /* not there */ }
  const other = abs ? state.projects.find((x) => x !== p && LOOKUP.sameFolder(x.path, abs)) : null;
  const bad = HK.relocateError(abs, { exists: !!st, isDir: !!st && st.isDirectory(), otherProject: other ? other.name : null, same: !!st && LOOKUP.sameFolder(p.path, abs) });
  if (bad) return res.status(400).json({ error: bad });
  const from = p.path; const team = teamOf(p.id);
  const live = team.filter((a) => sessions.has(a.id) || a.queued);
  const were = team.filter((a) => a.cwd && a.isolate).map((a) => a.cwd);
  for (const a of team) if (a.cwd) { SECRETS.removeIdentity(DATA_DIR, a.cwd); a.cwd = HK.movePath(a.cwd, from, abs); }
  p.path = abs; p.git = G.isRepo(abs);
  if (p.git) {
    const wtRoot = path.join(keelfleetDir(p), 'worktrees');
    let wts = []; try { wts = fs.readdirSync(wtRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(wtRoot, d.name)); } catch { /* none */ }
    if (wts.length) G.tryGit(abs, ['worktree', 'repair', ...wts]);
    for (const old of were) G.forgetMoved(abs, old); // C7
  }
  try { ensureProjectFiles(p); } catch { /* shown when an agent starts */ }
  logEvent('project', `Project "${p.name}" moved from ${from} to ${abs}`, { projectId: p.id });
  for (const a of live) {
    const go = () => startAgent(a, { resume: true, task: currentTask(a), note: `Your project's folder moved to ${abs}. Your working folder is now ${a.cwd || abs}. Check git status, then continue.` });
    const s = sessions.get(a.id);
    if (s) restartOnExit(a, s, go); else { stopAgent(a); go(); }
  }
  pushState(); res.json(p);
}));
// ---------- clean up: what removed agents left behind ----------
// Worktrees in <project>/.keelfleet/worktrees and agent branches (keelfleet/*, helm/*) no current agent uses, and
// terminal logs of agents that no longer exist (logs are kept per agent, not per project).
function projectLeftovers(p) {
  const wtRoot = path.join(keelfleetDir(p), 'worktrees');
  let dirs = []; try { dirs = fs.readdirSync(wtRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(wtRoot, d.name)); } catch { /* none */ }
  const team = teamOf(p.id);
  const cwds = [...team.map((a) => a.cwd), ...team.filter((a) => a.isolate).map((a) => path.join(wtRoot, a.slug))].filter(Boolean);
  let branches = []; let current = '';
  if (p.git && !folderMissing(p)) {
    current = G.currentBranch(p.path);
    const all = G.tryGit(p.path, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/keelfleet/', 'refs/heads/helm/']);
    const merged = G.tryGit(p.path, ['branch', '--format=%(refname:lstrip=2)', '--merged', 'HEAD']);
    const inHead = new Set(merged.ok ? merged.out.split('\n') : []);
    branches = all.ok ? all.out.split('\n').filter(Boolean).map((name) => ({ name, merged: inHead.has(name) })) : [];
  }
  return HK.leftovers({ worktreeDirs: dirs, branches, inUse: { cwds, branches: team.filter((a) => a.isolate).map(branchOf) }, current });
}
const knownAgentIds = () => state.agents.map((a) => a.id);
function orphanLogFiles() { let files = []; try { files = fs.readdirSync(LOG_DIR); } catch { /* none */ } return HK.orphanLogs(files, knownAgentIds()); }
app.get('/api/projects/:id/leftovers', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const left = projectLeftovers(p);
  const worktrees = left.worktrees.map((wt) => {
    const br = G.currentBranch(wt); const st = G.tryGit(wt, ['status', '--porcelain']);
    return { path: wt, branch: br, uncommitted: st.ok ? st.out.split('\n').filter((l) => l && !/^.. (\.keelfleet|\.claude)\//.test(l)).length : null }; // N16: null: git can't tell
  });
  const logs = orphanLogFiles();
  let bytes = 0; for (const f of logs) { try { bytes += fs.statSync(path.join(LOG_DIR, f)).size; } catch { /* gone */ } }
  res.json({ worktrees, branches: left.branches, logs: { files: logs.length, bytes } });
});
// { worktrees: [paths], branches: [names], logs: true }: deletes only what is still a leftover.
app.post('/api/projects/:id/cleanup', (req, res) => inTurn(req.params.id, () => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const b = req.body || {}; const left = projectLeftovers(p);
  const out = { worktrees: [], branches: [], logs: 0, errors: [] };
  for (const wt of HK.pick(b.worktrees, left.worktrees)) {
    { try { G.dropWorktree(p.path, wt); } catch (e) { out.errors.push(`${wt}: ${e.message}`); continue; } }
    SECRETS.removeIdentity(DATA_DIR, wt); out.worktrees.push(wt);
  }
  for (const br of HK.pick(b.branches, left.branches.map((x) => x.name))) {
    const r = G.tryGit(p.path, ['branch', '-D', br]);
    if (r.ok) out.branches.push(br); else out.errors.push(`${br}: ${r.out.slice(0, 200)}`);
  }
  if (b.logs === true) for (const f of orphanLogFiles()) { try { fs.rmSync(path.join(LOG_DIR, f), { force: true }); out.logs++; } catch (e) { out.errors.push(`${f}: ${e.message}`); } }
  const parts = [out.worktrees.length && `${out.worktrees.length} worktree(s)`, out.branches.length && `${out.branches.length} branch(es)`, out.logs && `${out.logs} old log file(s)`].filter(Boolean);
  if (parts.length) logEvent('project', `Cleaned up ${parts.join(', ')}`, { projectId: p.id });
  pushState(); res.json(out);
}));
