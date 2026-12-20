// What Keelfleet does when an agent's turn ends (E6). Nobody is woken on a timer: a message to an agent makes its
// model read the whole conversation again, so one is sent only when something happened that needs it:
// - a teammate stopped with its task unfinished, and nothing is open that explains it → the Captain hears it, once
// - a review was waiting for this agent before its turn began, and still is → it is reminded, once
// afterTurn() is plain data in, plain data out. The counts of the team pulse bar are here too.
const { captainOf } = require('./risk');
const { approvalBlock } = require('./verdicts');

// agent: the one whose turn ended. startedAt: when that turn began (null: unknown). said: its last words.
// team, tasks, prompts, questions: its project's. Returns [{ to: 'captain' | 'self', taskId, key, text }].
function afterTurn({ agent, team = [], tasks = [], prompts = [], questions = [], startedAt = null, said = '' }) {
  const out = []; const captain = captainOf(team);
  const open = prompts.some((p) => p.agentId === agent.id && p.status === 'open') || questions.some((q) => q.agentId === agent.id && q.status === 'open');
  const doing = tasks.find((t) => t.agentId === agent.id && t.status === 'doing' && !t.top);
  // A lead that gave parts of its task to others is waiting for them, not stuck.
  const waits = tasks.some((t) => t.assignedById === agent.id && t.agentId !== agent.id && ['todo', 'doing', 'blocked', 'review'].includes(t.status));
  if (doing && !open && !waits && captain && captain.id !== agent.id) {
    const words = String(said || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    out.push({ to: 'captain', taskId: doing.id, key: `stopped:${doing.assignedAt || 0}`, text: `${agent.name} ended its turn without finishing task ${doing.id} "${doing.title}".${words ? ` Its last words: "${words}"` : ''} Answer it with crew cmd "@${agent.name} ..." if it needs something.` });
  }
  if (startedAt != null) {
    for (const t of tasks) {
      if (t.status !== 'review' || t.agentId === agent.id || !(t.stageAt < startedAt)) continue;
      const mine = t.stage === 'reviewer' ? t.reviewerId === agent.id : t.stage === 'manager' && captain && captain.id === agent.id;
      if (mine) out.push({ to: 'self', taskId: t.id, key: `review:${t.stageAt}`, text: `Task ${t.id} "${t.title}" still waits for your review: ${approvalBlock(t) || `crew approve ${t.id}${t.commit ? ` ${t.commit.slice(0, 12)}` : ''} or crew reject ${t.id} "<reason>".`}` });
    }
  }
  return out;
}

// Counts for the team pulse bar, from each agent's status line.
function pulse(agents) {
  const c = { working: 0, blocked: 0, review: 0, idle: 0 };
  for (const a of agents) {
    const s = a.statusLine && a.statusLine.state;
    if (s === 'error') c.blocked++; else if (s in c) c[s]++;
  }
  return c;
}

module.exports = { afterTurn, pulse };
