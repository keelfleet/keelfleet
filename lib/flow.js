// How work moves through a project: one task at a time per agent (A5), which task `crew done` closes (A6), the
// Captain's own top-level tasks (A7, A18), and when a project is really finished (A19, A21, A22).
// Pure: plain data in, plain data out.

const { isParked } = require('./slices');

const OPEN = ['todo', 'doing', 'blocked', 'review'];
const isOpen = (t) => OPEN.includes(t.status);

// A top-level task is one the human gave the Captain: the Captain manages it by giving the team parts of it.
const isTop = (t) => !!(t && t.top);
// What you give the Captain is the project's goal, unless it is part of something.
const wouldBeTop = (t, to) => !!(to && to.level === 'manager' && t.createdBy === 'You' && !t.parentId);
// What keeps an agent from starting its next task: one in progress or waiting for review. A top-level task is
// managed, not worked on; a blocked task, and a finished slice that waits for the others, let the next one start.
function holding(tasks, agentId, except = null) {
  return tasks.find((t) => t.agentId === agentId && t !== except && !isTop(t) && ['doing', 'review'].includes(t.status) && !isParked(t)) || null;
}
// The next waiting task of an agent: sent-back and unblocked ones first, then in the order they were given.
function nextFor(tasks, agentId) {
  return tasks.filter((t) => t.agentId === agentId && t.status === 'todo' && t.queuedAt)
    .sort((a, b) => (b.front ? 1 : 0) - (a.front ? 1 : 0) || a.queuedAt - b.queuedAt)[0] || null;
}
// Which task `crew done` closes. Returns { task } or { error }.
function taskToClose(tasks, agentId, wanted = null) {
  const mine = tasks.filter((t) => t.agentId === agentId);
  const list = (l) => l.map((t) => `${t.id} "${t.title}"`).join(', ');
  if (wanted) {
    if (wanted.agentId !== agentId) return { error: `Task ${wanted.id} "${wanted.title}" isn't yours.` };
    if (wanted.status === 'todo') return { error: `Task ${wanted.id} "${wanted.title}" hasn't started yet. Finish your current task first.` };
    if (wanted.status !== 'doing' && wanted.status !== 'blocked') return { error: `Task ${wanted.id} "${wanted.title}" is already ${wanted.status === 'review' ? 'in review' : wanted.status}.` };
    return { task: wanted };
  }
  const doing = mine.filter((t) => t.status === 'doing');
  if (doing.length > 1) return { error: `You have ${doing.length} tasks in progress: ${list(doing)}. Say which one is finished: crew done --task <id> "<summary>".` };
  return { task: doing[0] || null };
}

// What is left before a project is finished. tasks: the project's; unmerged: [{ agent, branch, commits }] work
// that isn't in the main branch yet; merges: open merge requests.
// state: 'empty' | 'active' | 'waiting' (for the human) | 'unmerged' | 'completed'
function projectProgress({ tasks = [], unmerged = [], merges = [] }) {
  const live = tasks.filter((t) => t.status !== 'cancelled');
  const open = live.filter(isOpen);
  const you = open.filter((t) => t.status === 'review' && !t.held && (t.stage === 'human' || t.stage === 'merge'));
  const done = live.filter((t) => t.status === 'done');
  const out = { open: open.length, waiting: you.length + merges.length, done: done.length, unmerged: unmerged.length };
  if (!live.length) return { ...out, state: 'empty' };
  if (you.length || merges.length) return { ...out, state: 'waiting' };
  if (open.length) return { ...out, state: 'active' };
  if (unmerged.length) return { ...out, state: 'unmerged' };
  return { ...out, state: 'completed' };
}

// H9: the report was written before the merge, so what it says about the merge is out of date once it is done: those
// sentences go, and where the work stood then (a teammate's branch and commit). The message says where it is now.
const MAIN = String.raw`\b(?:main|master)(?: (?:branch|folder))?\b(?!\s+(?!yet|until|but|so|because|still|and|now|is|has|doesn|does)[a-z])`; // the branch, not "the main page"
const MERGE_TALK = new RegExp([String.raw`\b(?:not|never|nothing|isn't)\b[^.]{0,60}\b(?:in|on|into)\b[^.]{0,15}${MAIN}`, String.raw`${MAIN}[^.]{0,30}\b(?:is still at|is unchanged|doesn't have|does not have)\b`,
  String.raw`\b(?:needs?|waits?|waiting|ready|still|left|remains?|approval)\b[^.]{0,50}\b(?:to (?:be )?merged?|the merge)\b(?!\s+(?:result|helper|tool|command|button|function|conflict))`, String.raw`\bmerge (?:into ${MAIN} )?(?:is )?(?:pending|outstanding|still open)\b`, String.raw`\bmerge (?:it )?(?:in)?to ${MAIN}`, String.raw`\b(?:not yet |un)merged\b`].join('|'), 'i');
function afterMerge(text) {
  const parts = String(text || '').split(/(?<=[.!?;])\s+/).filter((s) => !MERGE_TALK.test(s));
  return parts.join(' ').replace(/,?\s*\b(?:on|in) (?:branch )?keelfleet\/[\w.-]+(?: (?:at|@) [0-9a-f]{7,40})?/gi, '').replace(/\s+([.,;])/g, '$1').trim();
}
// The Captain's finish message (A21), from its own `crew done` report. at: the main branch's commit now.
function finishMessage({ title, report: said = {}, project, target, merged = [], open = [], running = [], at = '' }) {
  const report = Object.fromEntries(Object.entries(said).map(([k, v]) => [k, afterMerge(v) || (k === 'built' ? v : '')]));
  const line = (k, v) => `**${k}:** ${String(v || '').trim() || 'not reported'}`;
  return [
    `**Destination reached: ${title}**`, '',
    line('What was built', report.built), line('Test results', report.tests), line('How to run it', report.run),
    line('Left open', [report.open, ...open].filter((x) => x && !/^(none|nothing|n\/?a|-)\.?$/i.test(String(x).trim())).join('; ') || 'nothing'),
    ...(running.length ? [`**Still running:** ${running.join('; ')}. Stop it from the project bar when you are done with it.`] : []),
    `${merged.length ? `Merged into ${target}: ${merged.join(', ')}.` : `Everything is in ${target || project}.`}${at ? ` ${target} is now at ${at}.` : ''}`,
  ].join('\n\n').replace('\n\n\n\n', '\n\n');
}
module.exports = { isOpen, isTop, wouldBeTop, holding, nextFor, taskToClose, projectProgress, afterMerge, finishMessage };
