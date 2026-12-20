// What the dashboard gets: the state, sent when it changes, and the events, one by one.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { logEvent, pushState, wsSend, usageBrief, broadcast, snapshot, hello };
const fs = require('fs');
const { ROLES, LEVELS } = require('./roles');
const SC = require('./screen');
const USAGE = require('./usage');
const SLIM = require('./slim');
const TRASH = require('./trash');
const FLOW = require('./flow');
const SLICES = require('./slices');
const MASK = require('./mask');
const PLAIN = require('./plainfile');
const { blankSaid, id, now, state, save, P, stamp, runUsage, DATA_DIR, PROJECTS_DIR, life, ENGINES, sessions, isWorking, changes, allClients, startQueue } = require('./server-state');
const { app } = require('./server-app');
const { folderMissing, keelfleetDir, logFile, branchOf } = require('./server-files');
const { runsOn } = require('./server-start');
const { CHAT_CONFIG, chatCapable, chatBlocker, effectiveMode } = require('./server-chat');
const { envKept, sandboxMeans } = require('./server-launch');
const { projectUsage, budgetOf } = require('./server-usage');
const { runningOf } = require('./server-procs');
const { pendingChecks, approvalSig } = require('./server-review');
const { clashText } = require('./server-slices');
const { unmergedWork, plainStatus, agentStatusLine } = require('./server-merge');

// ---------- events ----------
function logEvent(kind, text, extra = {}) {
  text = MASK.mask(text); // K3
  const ev = { id: id(), at: now(), kind, text, ...extra };
  state.events.push(ev);
  if (state.events.length > 2000) state.events = state.events.slice(-2000);
  save();
  broadcast({ type: 'event', event: ev });
  const p = extra.projectId && P(extra.projectId);
  if (p && !folderMissing(p)) { try { fs.mkdirSync(keelfleetDir(p), { recursive: true }); const f = logFile(p); PLAIN.append(f, `- ${stamp(ev.at)} · ${text}\n`, p.path);
    if (fs.statSync(f).size > 2e6) { const t = PLAIN.tail(f, 1e6, p.path); PLAIN.write(f, t.slice(t.indexOf('\n') + 1), p.path); } /* R5: the newer half stays */ } catch { /* ignore */ } }
}
// ---------- http ----------
// Where a project stands (lib/flow.js), from the cached branch counts: 'completed' only once everything is in.
function projectState(p) {
  return FLOW.projectProgress({ tasks: state.tasks.filter((t) => t.projectId === p.id), merges: state.merges.filter((m) => m.projectId === p.id && m.status === 'open'), unmerged: unmergedWork(p) });
}
// What the header and the cards show; the Usage view asks for the rest.
function usageBrief(p) { return { ...USAGE.brief(projectUsage(p)), session: USAGE.brief(runUsage.get(p.id) || USAGE.zero()), budget: budgetOf(p) }; }
function agentUsage(a) { const p = P(a.projectId); return USAGE.brief(USAGE.total(((p && p.usage && p.usage.rows) || []).filter((r) => r.a === a.id))); }
function snapshot({ events = true } = {}) {
  const t = now(); blankSaid();
  return {
    dataDir: DATA_DIR,
    projectsDir: PROJECTS_DIR,
    serverNow: t,
    projects: state.projects.map((p) => ({ ...p, goal: undefined, usage: usageBrief(p), running: runningOf(p.id), envKept: envKept(p), skillsHeld: life.heldNow.filter((x) => !x || x === p.id).length, ...(folderMissing(p) ? { missing: true } : {}), progress: projectState(p) })),
    engines: Object.fromEntries(Object.entries(ENGINES).map(([k, v]) => [k, { label: v.label, models: !!v.modelFlag, chat: !!v.chat }])),
    chat: CHAT_CONFIG(),
    sandbox: (({ kind, why }) => ({ ok: !!kind, why }))(sandboxMeans()),
    rtk: { on: !!(state.rtk && state.rtk.on) },
    roles: Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [k, { label: v.label, level: v.level }])),
    levels: LEVELS,
    tasks: state.tasks.map((x) => { const c = x.status === 'review' && x.held ? pendingChecks(x) : []; return { ...SLIM.slimTask(x), sig: x.status === 'review' ? approvalSig(x) : undefined, checks: c.length ? c.map((y) => y.id) : undefined, clashes: SLICES.isSlice(x) ? clashText(x) : undefined }; }),
    lessons: state.lessons.filter((l) => l.status === 'pending' || t - (l.decidedAt || l.at) < 7 * 864e5),
    questions: state.questions.filter((q) => q.status === 'open' || t - q.at < 864e5),
    prompts: state.prompts.filter((p) => p.status === 'open'),
    merges: state.merges.filter((m) => m.status === 'open' || t - m.at < 864e5),
    trash: state.trash.map(TRASH.summary),
    events: events ? state.events.slice(-300) : undefined, // pushes leave them out: they are streamed one by one (M6)
    agents: state.agents.map((a) => {
      const s = sessions.get(a.id);
      const chatWhy = chatCapable(a.engine) ? chatBlocker(a) : null;
      return { ...a, handoffNote: undefined, usageBase: undefined, talks: undefined, usage: agentUsage(a), runs: runsOn(a), mailbox: (a.mailbox || []).length, live: !!s, working: isWorking(s, t, a), modeNow: s ? (s.chat ? 'chat' : 'terminal') : effectiveMode(a), chatCapable: chatCapable(a.engine) && !chatWhy, chatWhy, lastOutputAt: s ? s.lastOutputAt : a.lastOutputAt,
        tail: s ? SC.lastLines(SC.screenText(s.screen), 3) : '', changes: changes.get(a.id) || null, plain: plainStatus(a), statusLine: agentStatusLine(a, t),
        branch: a.isolate ? branchOf(a) : null, roleLabel: ROLES[a.roleKey].label, levelLabel: LEVELS[a.level].label, engineLabel: a.engine === 'custom' ? a.command : (ENGINES[a.engine] || {}).label };
    }),
  };
}
app.get('/api/state', (req, res) => res.json(snapshot()));
// ---------- websocket ----------
// P2: a tab that stopped reading (asleep, or stuck) must not fill this server's memory: it misses state pushes until it
// has caught up, and one that is hopelessly behind is cut off. It connects again and gets everything anew.
const BEHIND = 4e6, HOPELESS = 32e6;
function wsSend(ws, text) { if (ws.readyState !== 1) return; if (ws.bufferedAmount > HOPELESS) ws.terminate(); else ws.send(text); }
function broadcast(msg) { if (!allClients.size) return; const s = JSON.stringify(msg); for (const ws of allClients) wsSend(ws, s); }
let pushTimer = null;
// At most one push every 60 ms, however often state changes. It must not wait for a quiet moment: a busy agent
// changes state many times a second, which used to hold back answered requests for seconds (A15).
function pushState() { save(); if (!pushTimer) pushTimer = setTimeout(() => { pushTimer = null; broadcastState(false); }, 60); }
// While agents run the state is sent every 2 s, but only when something in it changed (M6).
let lastStateKey = '';
function broadcastState(periodic) {
  if (!allClients.size) return;
  const snap = snapshot({ events: false });
  const tasks = JSON.stringify(snap.tasks); delete snap.tasks;
  const key = stateKey(snap, tasks); const same = key === lastStateKey; lastStateKey = key;
  const rest = JSON.stringify(snap);
  for (const ws of allClients) {
    if (ws.bufferedAmount > BEHIND) { ws.behind = true; continue; }
    if (periodic && same && !ws.behind) continue;
    if (ws.behind) { hello(ws); continue; }
    // P1: the tasks are nearly all of it and rarely change: a client gets them when they differ from its own.
    wsSend(ws, `{"type":"state","state":${ws.tasksSent === tasks ? rest : `${rest.slice(0, -1)},"tasks":${tasks}}`}}`); ws.tasksSent = tasks;
  }
}
// P5: without the clocks, which the browser runs itself.
const stateKey = (snap, tasks) => JSON.stringify(snap, (k, v) => (k === 'serverNow' ? undefined : k === 'statusLine' && v ? { ...v, text: undefined } : v)) + tasks;
// Everything, for a client that is new or was away: what it shows may be from long ago (F1).
function hello(ws) { const snap = snapshot(); ws.behind = false; ws.tasksSent = JSON.stringify(snap.tasks); wsSend(ws, JSON.stringify({ type: 'state', state: snap })); }
setInterval(() => { if (sessions.size || startQueue.length || [...allClients].some((ws) => ws.behind)) broadcastState(true); }, 2000);
setInterval(() => { for (const ws of allClients) { if (ws.quiet) { ws.terminate(); continue; } ws.quiet = true; ws.ping(); } }, 30000).unref();
