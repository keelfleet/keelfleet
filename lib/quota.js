// How much an agent may put into Keelfleet (KF-F10): how often it may call crew, and how many open or kept things it may leave behind.
// An agent in a loop then gets a clear refusal, and neither your lists, the saved state nor its teammates suffer from it.
// Pure: plain data and the time in, the reason for a refusal out.

const DAY = 864e5;
// [at once, and then per day], per agent and for the whole project. One agent alone stays far below what its project has.
const RATES = {
  write: { agent: [[120, 60 * 1440], [3000, 3000]], project: [[600, 300 * 1440], [15000, 15000]] },
  read: { agent: [[240, 120 * 1440]], project: [[1200, 600 * 1440]] },
};
const READS = new Set(['team', 'tasks', 'comments', 'request']);
const MAX = {
  questions: { agent: 10, project: 50 }, lessons: { agent: 20, project: 100 }, flagged: 50,
  comments: { agent: 100, task: 300, verdicts: 100, chars: 400e3 }, // verdicts: how many more there may be, so others' comments never keep a PASS or FAIL out
  tasks: 200, notes: 1e6, memory: 256e3,
};
const END = 'End your turn instead of trying again.';

function createQuota(rates = RATES) {
  const buckets = new Map(); // key -> [left, at] per limit
  const look = (key, limits, t) => { const b = buckets.get(key) || limits.map(([size]) => [size, t]); return b.map(([left, at], i) => [Math.min(limits[i][0], left + Math.max(0, t - at) * limits[i][1] / DAY), t]); };
  return {
    // One call: null, or { error, wait } with the seconds until the next one is taken. A refused call costs nothing of the project's.
    take(agentId, projectId, cmd, t) {
      const kind = READS.has(cmd) ? 'read' : 'write'; const r = rates[kind]; const mine = `${kind}:${agentId}`; const ours = `${kind}:p:${projectId}`;
      for (const [key, limits, who] of [[mine, r.agent, 'You call'], [ours, r.project, 'Your team calls']]) {
        const b = look(key, limits, t); buckets.set(key, b); const i = b.findIndex(([left]) => left < 1); if (i < 0) continue;
        const wait = Math.ceil((1 - b[i][0]) * DAY / limits[i][1] / 1000); return { wait, error: `${who} crew too often: ${Math.round(limits[i][0])} at once${i ? ' a day' : ''} is the limit. Nothing was saved; the next call is taken in ${wait} second${wait === 1 ? '' : 's'}. ${END} Say several things in one message.` };
      }
      for (const key of [mine, ours]) for (const x of buckets.get(key)) x[0]--; return null;
    },
    drop(agentId) { for (const k of Object.keys(rates)) buckets.delete(`${k}:${agentId}`); },
  };
}

// What is open already. list: the questions (or lessons) of the project that wait for the human.
function askError(list, agentId, text) {
  if (list.some((q) => q.agentId === agentId && q.text === text)) return 'You asked exactly this already, and the answer isn\'t there yet. Go on with what doesn\'t depend on it, or end your turn.';
  const mine = list.filter((q) => q.agentId === agentId).length; if (mine >= MAX.questions.agent) return `${mine} questions of yours wait for an answer already; more aren't taken. ${END}`;
  return list.length >= MAX.questions.project ? `${list.length} questions of this team wait for the human already; more aren't taken. ${END}` : null;
}
function learnError(list, agentId) {
  const mine = list.filter((l) => l.agentId === agentId).length; if (mine >= MAX.lessons.agent) return `${mine} lessons of yours wait for the human already; more aren't taken. ${END}`;
  return list.length >= MAX.lessons.project ? `${list.length} lessons of this team wait for the human already; more aren't taken. ${END}` : null;
}
function commentError(task, agentId, text, verdict) {
  const l = task.comments || []; const m = MAX.comments; const chars = l.reduce((n, c) => n + String(c.text || '').length, 0) + text.length; const room = verdict ? 1.5 : 1;
  if (!verdict && l.filter((c) => c.byId === agentId && !c.verdict).length >= m.agent) return `You have ${m.agent} comments on this task already; more aren't taken. ${END}`;
  if (verdict && l.filter((c) => c.byId === agentId && c.verdict).length >= m.verdicts / 2) return `You gave ${m.verdicts / 2} verdicts on this task already; more aren't taken. Tell the human with crew ask.`;
  if (l.length >= m.task + (verdict ? m.verdicts : 0) || chars > m.chars * room) return `This task has ${l.length} comments (${Math.round(chars / 1000)} KB) already; more aren't taken. ${END}`;
  return null;
}
// open: the project's tasks that agents made and nobody finished.
const taskError = (open) => (open.length >= MAX.tasks ? `${open.length} tasks that agents made are open already; more aren't taken. Finish or cancel some first.` : null);
const fileError = (size, more, max, what) => (size + more > max ? `${what} is full (${Math.round(max / 1000)} KB). Nothing was added: shorten it first, keep what still matters.` : null);
module.exports = { createQuota, RATES, MAX, askError, learnError, commentError, taskError, fileError };
