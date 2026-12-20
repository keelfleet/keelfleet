// Who answers an agent's permission request (A2, A4, A13), and whether an agent may answer one.
//   high risk, sensitive, sign-ins, or the project's "ask me" setting → the human
//   low risk from a member or junior → its lead: the one who gave it its task, else a tech lead, else a code
//     reviewer; with no lead running, the Captain
//   low risk from a lead → the Captain. From the Captain → the human.
// Pure: plain data in, plain data out.

const { captainOf } = require('./risk');

// agent: who asks. team: the project's agents. live(id): is it running (and not paused)? task: its current task.
// skip: ids that already had their chance (a stuck request moves on).
// cost(id): how dear its model is to ask (lib/models.js costRank); of several who may answer, the cheapest does (F2).
// Returns { to: 'human' | 'lead' | 'captain', id, name, why }.
function approverFor({ agent, team, live, risk = 'low', sensitive = false, kind = 'prompt', route = 'captain', task = null, skip = [], cost = null }) {
  const human = (why) => ({ to: 'human', id: null, name: 'you', why });
  if (kind !== 'prompt') return human('a sign-in');
  if (sensitive) return human("it touches Keelfleet's private data");
  if (risk === 'high') return human('it is risky');
  if (route !== 'captain') return human('this project sends every request to you');
  if (agent.level === 'manager') return human('the Captain asks you');
  const ok = (x) => x && x.id !== agent.id && live(x.id) && !skip.includes(x.id);
  if (agent.level !== 'lead') {
    const leads = team.filter((x) => x.level === 'lead' && ok(x));
    const gave = task && task.assignedById && leads.find((x) => x.id === task.assignedById);
    const lead = gave || leads.find((x) => x.roleKey !== 'reviewer') || leads[0];
    const cap0 = captainOf(team.filter(ok));
    const cheap = lead && cost && [lead, ...leads.filter((x) => x !== lead), ...(cap0 ? [cap0] : [])].reduce((best, x) => (cost(x.id) < cost(best.id) ? x : best));
    if (cheap && cheap !== lead) return cheap === cap0 ? { to: 'captain', id: cheap.id, name: cheap.name, why: 'the cheapest to ask' } : { to: 'lead', id: cheap.id, name: cheap.name, why: 'the cheapest to ask' };
    if (lead) return { to: 'lead', id: lead.id, name: lead.name, why: 'its lead' };
  }
  const cap = captainOf(team.filter(ok));
  if (cap) return { to: 'captain', id: cap.id, name: cap.name, why: 'the Captain' };
  return human('nobody else can answer it right now');
}

// May this agent allow, deny or escalate this request? null when it may, or why not.
function mayAnswer(prompt, by) {
  if (!prompt || prompt.status !== 'open') return 'That request is no longer open (it may have been answered already).';
  if (!by || !['manager', 'lead'].includes(by.level)) return 'Only the Captain and leads answer permission requests.';
  if (prompt.projectId !== by.projectId) return 'That request belongs to another project.';
  if (prompt.agentId === by.id) return 'This is your own request; someone else has to answer it.';
  if (prompt.sensitive) return 'This request touches Keelfleet\'s own files or tokens; only the human can answer it.';
  if (prompt.risk === 'high') return `This request is risky (${(prompt.reasons || []).join('; ') || 'see its card'}), so only the human can answer it.`;
  if (prompt.routedTo === 'human') return 'This request is waiting for the human.';
  if (by.level === 'lead' && prompt.approverId !== by.id) return 'This request is waiting for someone else. Leads answer requests from their own reports.';
  return null;
}

// What to do with an open request that nobody has answered (A13): null (wait), 'retry' (tell the approver
// again), 'reroute' (the approver is gone) or 'stuck' (asked twice, no answer: it goes to the human).
const RETRY_MS = 60 * 1000;
const STUCK_MS = 4 * 60 * 1000;
function nextStep(prompt, { now, approverLive, retryMs = RETRY_MS, stuckMs = STUCK_MS }) {
  if (prompt.status !== 'open' || prompt.routedTo === 'human') return null;
  if (prompt.asking) return null; // being answered right now, with its own time limit
  if (!approverLive) return 'reroute';
  if (now - prompt.at >= stuckMs) return 'stuck';
  if ((prompt.tries || 1) < 2 && now - (prompt.toldAt || prompt.at) >= retryMs) return 'retry';
  return null;
}

module.exports = { approverFor, mayAnswer, nextStep, RETRY_MS, STUCK_MS };
