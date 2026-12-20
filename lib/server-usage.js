// Tokens, costs and budgets.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { budgetBlock, budgetOf, usageTurnEnded, recordUsage, stopForBudget, usageTask, checkBudget, projectUsage };
const { ROLES } = require('./roles');
const USAGE = require('./usage');
const COSTS = require('./costs');
const RTK = require('./rtk');
const SKILLS = require('./skills');
const { state, P, now, runUsage, save, id, teamOf } = require('./server-state');
const { app } = require('./server-app');
const { logEvent, pushState } = require('./server-push');
const { skillsOf } = require('./server-skills');
const { effectiveMode } = require('./server-chat');
const { sweepPrompts } = require('./server-requests');
const { currentTask, topOf, pauseAgent } = require('./server-tasks');

// ---------- usage and budgets (lib/usage.js) ----------
function usageTask(a, s) { return state.tasks.find((t) => t.id === s.aboutTask) || state.tasks.find((t) => t.id === s.doneTask) || currentTask(a) || state.tasks.find((t) => t.id === s.lastTask) || null; }
function projectUsage(p) { return USAGE.total((p.usage && p.usage.rows) || []); }
function recordUsage(a, s, u) {
  const p = P(a.projectId); if (!p) return;
  const r = USAGE.since(a.usageBase, u); a.usageBase = r.base;
  p.usage = p.usage || { since: now(), rows: [] };
  const task = usageTask(a, s); if (task) s.lastTask = task.id;
  s.turnUse = s.turnUse || USAGE.zero();
  for (const [model, x] of Object.entries(r.models)) {
    s.usageRow = USAGE.add(p.usage.rows, { agent: a, task }, model, x); USAGE.addTo(s.turnUse, x);
    if (!runUsage.has(p.id)) runUsage.set(p.id, USAGE.zero()); USAGE.addTo(runUsage.get(p.id), x);
  }
  save(); checkBudget(p); // C16: also in the middle of a long turn, for a CLI that reports it there
}
function usageTurnEnded(a, s) {
  const use = s.turnUse; const chars = s.outChars || 0; s.turnUse = null; s.outChars = 0; s.doneTask = null;
  const p = P(a.projectId); if (!use || !s.usageRow || !p) return;
  const small = use.output < 150;
  USAGE.addTo(s.usageRow, { turns: 1, chars, small: small ? 1 : 0, smallW: small ? USAGE.weight(use) : 0 });
  checkBudget(p); checkCosts(p);
}
// H7: is one teammate taking too much of the goal? Said once per teammate and goal, in Needs you.
function checkCosts(p) {
  const top = topOf(p.id); if (!top || !p.goal || p.goal.taskId !== top.id) return;
  const plan = (p.teamPlans || []).filter((x) => x.status === 'accepted' && x.kind !== 'grow' && x.taskId === top.id && x.est).at(-1);
  for (const w of COSTS.warnings({ rows: COSTS.since((p.usage && p.usage.rows) || [], p.goal.base), est: plan && plan.est })) {
    if ((p.costWarnings || []).some((x) => x.taskId === top.id && x.agentId === w.agentId)) continue;
    p.costWarnings = [...(p.costWarnings || []), { id: id(), at: now(), taskId: top.id, status: 'open', ...w }].slice(-30);
    logEvent('budget', `${w.text} ${w.reason}`, { projectId: p.id, agentId: w.agentId }); pushState();
  }
}
function budgetOf(p) { const t = projectUsage(p); return USAGE.budgetState(p.budget, { tokens: USAGE.tokens(t), cost: t.cost }); }
// Why nobody may start: the budget is used up (null when there is room).
function budgetBlock(p) { const b = p && budgetOf(p); return b && b.level === 'over' ? `The budget of "${p.name}" is used up (${USAGE.budgetText(b)}). Raise it or turn it off first.` : null; }
function checkBudget(p) {
  const b = budgetOf(p); if (!b) return;
  if (b.level === 'over') return stopForBudget(p);
  if (p.budget.stopped && teamOf(p.id).some((a) => !a.paused)) p.budget.stopped = undefined; // C3: raised and resumed
  if (b.level === 'warn' && !p.budget.warned) {
    p.budget.warned = true;
    logEvent('budget', `${Math.round(b.share * 100)}% of the budget is used (${USAGE.budgetText(b)}). At 100% Keelfleet pauses the team.`, { projectId: p.id }); pushState();
  }
}
function stopForBudget(p, why = null) {
  if (!p || !p.budget || (p.budget.stopped && teamOf(p.id).every((a) => a.paused))) return;
  const b = budgetOf(p);
  const text = `Everyone is paused: ${why || 'the budget is used up'} (${USAGE.budgetText(b)}). Raise the budget or turn it off, then resume the team.`;
  Object.assign(p.budget, { stopped: { at: now(), text } });
  teamOf(p.id).forEach((a) => pauseAgent(a, 'your budget'));
  logEvent('budget', text, { projectId: p.id }); sweepPrompts(); pushState();
}
// ---------- http ----------
app.get('/api/projects/:id/usage', async (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const terminal = teamOf(p.id).filter((a) => effectiveMode(a) !== 'chat').map((a) => a.name);
  res.json({ ...USAGE.report((p.usage && p.usage.rows) || []), since: p.usage && p.usage.since, session: USAGE.brief(runUsage.get(p.id) || USAGE.zero()), budget: budgetOf(p), terminal, skills: teamOf(p.id).map((a) => { const x = skillsOf(a, p); return { name: a.name, role: ROLES[a.roleKey].label, skills: x.skills.map((s) => s.name), tokens: SKILLS.alwaysOn(x.skills), how: x.how, why: x.why, tool: a.engine === 'claude' && x.how === 'native' && x.skills.length ? SKILL_TOOL_TOKENS : 0 }; }), skillLimit: SKILLS.ALWAYS_ON_LIMIT, rtk: state.rtk && state.rtk.on ? { since: state.rtk.at, saved: RTK.since(await RTK.savings(), state.rtk.from) } : null });
});
// Claude Code's own description of its Skill tool, sent with every request once an agent has a skill (measured).
const SKILL_TOOL_TOKENS = 450;
