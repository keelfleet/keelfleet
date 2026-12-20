// Watching what agents run, and what a reviewer may run.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { flagPolling, reviewStop, watchCommand, commandRan };
const path = require('path');
const CMDRISK = require('./cmdrisk');
const PROBES = require('./probes');
const MASK = require('./mask');
const DENY = require('./denylist');
const { now, sessions, save, P } = require('./server-state');
const { logEvent } = require('./server-push');
const { scratchDir } = require('./server-files');
const { tell } = require('./server-mail');
const { riskContext, denied } = require('./server-requests');
const { wakeCaptain } = require('./server-captain');
const { currentTask } = require('./server-tasks');
const { isChecker, reviewsOf } = require('./server-review');

// ---------- watching what agents run (A3, A11) ----------
// Commands an agent runs without asking (its CLI allows them) are still looked at: a sleep loop, or a file
// written outside the project, is flagged in the log and on its card, and the agent is told.
function flagAgent(a, kind, what, message) {
  const key = `${kind}:${what}`;
  a.flag = { kind, text: kind === 'polling' ? 'waiting in a sleep loop' : kind === 'secrets' ? 'touched a place that is off limits' : 'wrote outside the project', at: now() };
  const s = sessions.get(a.id); if (!s) return;
  s.flagged = s.flagged || new Set(); if (s.flagged.has(key)) return; s.flagged.add(key);
  logEvent('flag', message, { agentId: a.id, projectId: a.projectId });
  return true;
}
function flagPolling(a, command) {
  if (flagAgent(a, 'polling', 'loop', `${a.name} is waiting in a sleep loop, which spends tokens for nothing: ${String(command).replace(/\s+/g, ' ').slice(0, 120)}`)) tell(a, 'Stop polling: never wait with sleep or a loop. End your turn instead; Keelfleet wakes you when a task is done, a comment or question arrives, or a request needs you.', false, { step: 'same' });
}
// ---------- what a reviewer may run (I1, I2, I3) ----------
function reviewStop(a, s, p, { command, tool, input, verdict, ran = false }) {
  if (!isChecker(a) || s.fromYou || currentTask(a) || verdict.reads) return null; // you asked for it, or it has a task of its own
  const jobs = reviewsOf(a);
  if (!jobs.length) {
    if (s.verdict) return null; // it just gave its verdict, and is clearing up
    if (!command && ['Read', 'Grep', 'Glob'].includes(tool)) return null;
    if (!s.strayTold) { s.strayTold = true; logEvent('flag', `${a.name} works without a review or task${ran ? '' : ', so it was stopped'}: ${String(command || tool).replace(/\s+/g, ' ').slice(0, 120)}`, { agentId: a.id, projectId: a.projectId }); wakeCaptain(a.projectId, `${a.name} started checking something nobody asked it to check${ran ? '' : ', and was stopped'}. Keelfleet asks for reviews by itself; to have something else looked at, give it a task.`, a.id); } else if (ran) return null;
    return { by: 'no review or task', why: 'it was not asked to review anything', tell: ran, text: 'You have no review and no task now, so there is nothing to check. End your turn: Keelfleet asks you when something is ready. (The Captain was told.)' };
  }
  if (jobs.every((t) => t.design)) return ran && !s.strayTold ? (s.strayTold = true, { tell: true, by: 'a design review only reads', text: 'A design review only reads the contract and who owns which files: run nothing. Post your verdict.' }) : ran ? null
    : { by: 'a design review only reads', why: 'a design review runs and installs nothing', text: 'This is a design review: read the contract and who owns which files, then post your verdict. Nothing is installed, run or probed for it.' };
  // J4: a probe is written again as a whole, not patched line by line: each patch was a request and a turn.
  const edits = command && !ran ? PROBES.patches(command, riskContext(a, p, input && input.cwd)) : null;
  if (edits) { const r = jobs.map((t) => (t.asked || {})[a.id]).find((x) => x && x.said === command); if (r) PROBES.uncount(r); return { by: 'write a probe once', why: 'it edits a probe script piece by piece', text: `Don't patch ${path.basename(edits)} with sed: write the whole file again with everything you want to change, in one go, and run it once.` }; }
  const scripts = command ? PROBES.probesIn(command, { ...riskContext(a, p, input && input.cwd) }) : []; if (!scripts.length) return null;
  const ask = jobs.map((t) => (t.asked || {})[a.id]).filter(Boolean).sort((x, y) => y.limit - x.limit)[0]; if (!ask) return null;
  const over = PROBES.count(ask, scripts); const runs = PROBES.countRun(ask, command, ran); save();
  if (!ran && !over.length && runs > PROBES.MAX_RUNS) {
    PROBES.uncount(ask, command); save(); logEvent('flag', `${a.name} wanted to run probe scripts more than ${PROBES.MAX_RUNS} times for this review`, { agentId: a.id, projectId: a.projectId });
    return { by: 'the limit on probe runs', why: `at most ${PROBES.MAX_RUNS} runs of probe scripts in this review`, text: `You ran probe scripts ${PROBES.MAX_RUNS} times for this review, which is the limit (two, and one final run). Post your verdict now with what you know, and say in it what you could not check.` };
  }
  if (!over.length || ran) return null; PROBES.uncount(ask, command);
  ask.ran = ask.ran.filter((f) => !over.includes(f)); logEvent('flag', `${a.name} wanted a probe script over the limit of ${ask.limit} for this review: ${path.basename(over[0])}`, { agentId: a.id, projectId: a.projectId });
  return { by: 'the limit on probe scripts', why: `${ask.limit ? `at most ${ask.limit} probe script${ask.limit === 1 ? '' : 's'}` : 'no probe scripts'} in this review`, text: `${ask.limit ? `This review has at most ${ask.limit} probe script${ask.limit === 1 ? '' : 's'}, and you ran ${ask.ran.map((f) => path.basename(f)).join(', ')}` : 'This review has no probe scripts'}: use the project's own tests and what you read, and post your verdict. Something you could not check? Say so in it.` };
}
function watchCommand(a, s, p, toolId, command) {
  const off = denied(a, p, { command }); if (off) { (s.offLimits = s.offLimits || new Map()).set(toolId, off); if (s.offLimits.size > 50) s.offLimits.delete(s.offLimits.keys().next().value); } // K1: seen too late to stop it, if the CLI ran it by itself
  const v = CMDRISK.assess({ tool: 'command', command }, riskContext(a, p));
  if (v.polls) flagPolling(a, command);
  const stop = reviewStop(a, s, p, { command, tool: 'command', verdict: v, ran: true }); if (stop && stop.tell) tell(a, stop.text, false, { step: 'same' });
  if (v.kinds.includes('outside-write')) { (s.outside = s.outside || new Map()).set(toolId, { command, why: v.reasons.find((r) => /outside/.test(r)) || v.reasons[0] }); if (s.outside.size > 50) s.outside.delete(s.outside.keys().next().value); }
}
function commandRan(a, s, e) {
  const off = s.offLimits && s.offLimits.get(e.toolId);
  if (off) { s.offLimits.delete(e.toolId); if (e.ok && flagAgent(a, 'secrets', off, `${a.name} ran a command that touches ${off}, and its CLI let it through without asking. Check what it did, and change those keys if in doubt.`)) tell(a, DENY.message(off), false, { step: 'same' }); }
  const o = s.outside && s.outside.get(e.toolId); if (!o) return;
  s.outside.delete(e.toolId);
  if (!e.ok || (s.youAllowed && s.youAllowed.has(MASK.mask(o.command)))) return;
  const p = P(a.projectId);
  if (flagAgent(a, 'outside', o.why, `${a.name} ${o.why}: ${o.command.replace(/\s+/g, ' ').slice(0, 120)}`)) tell(a, `That command ${o.why}. Keep temporary files in your scratch folder ${scratchDir(p, a)} and clean up what you left outside.`, false, { step: 'same' });
}
