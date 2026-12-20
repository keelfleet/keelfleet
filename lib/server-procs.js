// Programs that agents leave running, and checkpoints.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { endProcs, lookAtProcs, endLeftovers, runningOf, checkpoint };
const PROCS = require('./procs');
const { tracker, sessions, A, isWorking, now, state, teamOf, P } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState } = require('./server-push');
const { tell } = require('./server-mail');
const { turnOver } = require('./server-review');

// ---------- what agents leave running (F8, lib/procs.js) ----------
// H11: a test run or script that outlived its command ends with the turn it was started in; a server stays until the task
// is over. Only for Chat, where Keelfleet knows for certain that the turn has ended.
const leftovers = (a) => { const all = tracker.of(a.id); const keep = new Set(PROCS.servers(all)); return all.filter((x) => !keep.has(x)); };
const ending = new Set();
async function endLeftovers(a) {
  const idle = () => { const s = sessions.get(a.id); return A(a.id) && s && s.chat && !isWorking(s, now(), a); }; if (ending.has(a.id) || !idle()) return;
  ending.add(a.id);
  try {
    await tracker.scan(agentRoots); if (!idle()) return; const list = leftovers(a); if (!list.length) return;
    const names = PROCS.shown(await tracker.stop(list)).map((x) => x.command.replace(/\s+/g, ' ').slice(0, 100)); if (names.length) logEvent('agent', `Stopped what ${a.name}'s commands left running when its turn ended: ${names.slice(0, 5).join('; ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}`, { agentId: a.id, projectId: a.projectId });
  } finally { ending.delete(a.id); }
}
const agentRoots = () => [...sessions].map(([aid, s]) => ({ id: aid, pid: s.pid })).filter((r) => r.pid);
let lookTimer = null;
function lookAtProcs() { if (!lookTimer) lookTimer = setTimeout(() => { lookTimer = null; tracker.scan(agentRoots); }, 300); }
setInterval(() => { if (sessions.size) tracker.scan(agentRoots).then(() => { for (const a of state.agents) if (sessions.has(a.id) && leftovers(a).length) endLeftovers(a); }); }, 5000).unref();
// What runs although its agent's turn is over, or that answers on a port: not a test run in progress.
function runningOf(pid) {
  return teamOf(pid).flatMap((a) => { const busy = isWorking(sessions.get(a.id), now(), a);
    const all = tracker.of(a.id); const keep = new Set(PROCS.servers(all)); // what isn't a server is stopped with the turn: shown only when that didn't work
    return PROCS.shown(all).filter((x) => (keep.has(x) ? !busy || x.port : !busy && now() - x.at > 30000)).map((x) => ({ pid: x.pid, agentId: a.id, agent: a.name, command: x.command.replace(/\s+/g, ' ').slice(0, 160), port: x.port || undefined, at: x.at })); });
}
// The agent's task is over: stop what it started before now and left running, once its turn has ended (it may be
// closing things itself). soon: don't wait for that.
async function endProcs(a, why, soon = false) {
  const since = now(); const s = sessions.get(a.id);
  if (!soon) await turnOver(a, s, 60000);
  await tracker.scan(agentRoots); const list = tracker.of(a.id).filter((x) => !(Date.parse(x.start) > since)); if (!list.length) return;
  const names = PROCS.shown(await tracker.stop(list)).map((x) => `${x.command.slice(0, 100)}${x.port ? ` (port ${x.port})` : ''}`);
  if (names.length && P(a.projectId)) { logEvent('agent', `Stopped what ${a.name} left running, as ${why}: ${names.join('; ')}`, { agentId: a.id, projectId: a.projectId }); pushState(); }
}
// ---------- checkpoints ----------
function checkpoint(a, reason) {
  const s = sessions.get(a.id); const p = P(a.projectId);
  if (!s || !p) return false;
  tell(a, `Checkpoint (${reason}): record your current task, progress, decisions and next steps with crew note, add durable team facts with crew remember, and propose reusable lessons with crew learn. Keep it concise, then carry on.`, false, { step: 'same' });
  s.outputSinceCheckpoint = false; s.lastCheckpointAt = now();
  logEvent('memory', `Checkpoint requested from ${a.name} (${reason})`, { agentId: a.id, projectId: a.projectId });
  return true;
}
// ---------- http ----------
app.post('/api/projects/:id/running/:pid/stop', async (req, res) => {
  const x = tracker.find(Number(req.params.pid)); const a = x && A(x.agentId);
  if (!P(req.params.id) || !a || a.projectId !== req.params.id) return res.status(404).json({ error: 'That is not running any more.' });
  // The program and the shells around it.
  const all = tracker.of(a.id); const tree = new Set([x.pid]); for (let i = 0; i < 10; i++) for (const y of all) if (tree.has(y.ppid)) tree.add(y.pid);
  let up = x; while ((up = all.find((y) => y.pid === up.ppid))) tree.add(up.pid);
  const gone = await tracker.stop(all.filter((y) => tree.has(y.pid)));
  logEvent('agent', `You stopped ${x.command.slice(0, 120)}${x.port ? ` (port ${x.port})` : ''}, started by ${a.name}`, { agentId: a.id, projectId: a.projectId }); pushState();
  res.json({ ok: true, stopped: gone.length });
});
