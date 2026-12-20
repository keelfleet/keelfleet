// The handoff note an agent gets when it moves to another engine: what it was doing, what is done, what is left,
// its recent commits, uncommitted files, open questions and saved notes. Built only from the project and from
// Keelfleet's own records; anything that looks like a token or key is blanked. Nothing engine-specific goes in
// (no settings, sessions or credentials), so nothing is carried from one engine to the other.
// Pure, unit-tested in test/switch-engine.test.js.

const { PATTERNS, mask } = require('./mask');
const SECRET = [
  ...PATTERNS.filter((p) => !p.keep).map((p) => p.re), /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g,
];
function redact(text) {
  let t = String(text || '');
  for (const re of SECRET) t = t.replace(re, '[removed]');
  t = t.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[removed]').replace(/(:\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[removed]@');
  return mask(t).replace(/\b([A-Za-z0-9_]*(?:token|secret|password|passwd|api_?key|access_?key|credential)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?)(?!\[removed\])[^\s"',;]{6,}/gi, '$1[removed]');
}
const cut = (s, n) => { const t = String(s || '').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const list = (items, none) => (items && items.length ? items.map((x) => `- ${x}`).join('\n') : none);

// d: { name, from, to, by, at, task, queued, branch, commits, uncommitted, questions, said, notes, remembered }
function handoffNote(d) {
  const t = d.task;
  const parts = [
    `# Handoff: ${d.name}, from ${d.from} to ${d.to}`, `_${d.at}, by ${d.by}. Same name, role, tasks, branch and folder; only the engine changed._`,
    '## Current task', t ? `${t.id}: ${t.title} (${t.status}${t.stage ? `, ${t.stage}` : ''})${t.detail ? `\n\n${cut(t.detail, 1500)}` : ''}` : 'No task in progress.',
    '## What is done', [d.said ? `Last report: ${cut(d.said, 1200)}` : '', d.commits.length ? `${d.commits.length} recent commit${d.commits.length === 1 ? '' : 's'} (below).` : 'No commits on the branch yet.'].filter(Boolean).join('\n\n'),
    '## What is left', [t && t.reviewNote ? `Sent back with: ${cut(t.reviewNote, 600)}` : '', t && t.blockedReason ? `Blocked: ${cut(t.blockedReason, 400)}` : '', t ? `Finish ${t.id}: compare the task with the commits and files below, test, commit, then run crew done.` : 'Nothing is in progress: wait for a task.', d.queued && d.queued.length ? `Next in line:\n${list(d.queued.map((x) => `${x.id}: ${x.title}`))}` : ''].filter(Boolean).join('\n\n'),
    `## Recent commits on ${d.branch || 'the project folder'}`, list(d.commits, 'None.'),
    '## Uncommitted changes', d.uncommitted.length ? `These files are still in your folder, not committed:\n${list(d.uncommitted)}` : 'None.',
    '## Open questions', list(d.questions, 'None.'),
    '## Saved notes', [d.remembered && d.remembered.length ? `Saved to the shared memory:\n${list(d.remembered)}` : '', d.notes ? `Last entries in your notes:\n${cut(d.notes, 2500)}` : ''].filter(Boolean).join('\n\n') || 'None.',
  ];
  return `${redact(parts.join('\n\n'))}\n`;
}
const fileName = (slug, at) => `${slug}-${new Date(at).toISOString().replace(/[:.]/g, '-')}.md`;
module.exports = { handoffNote, redact, fileName };
// A new task starts in a new conversation (E5): what the agent needs from the last one, kept short.
// d: { last: { title, summary } | null, files, notes, decisions, reviewNote }
function taskHandoff(d) {
  const parts = ['This is a new, empty conversation: your last task is closed, and your branch and folder are as you left them. What carries over:'];
  if (d.reviewNote) parts.push(`This task was sent back before: ${cut(d.reviewNote, 600)}`);
  if (d.last) parts.push(`Last task: ${d.last.title}${d.last.summary ? `. ${cut(d.last.summary, 500)}` : ''}`);
  if (d.files && d.files.length) parts.push(`Files changed on your branch so far: ${d.files.slice(0, 20).join(', ')}${d.files.length > 20 ? ` and ${d.files.length - 20} more` : ''}`);
  if (d.decisions && d.decisions.length) parts.push(`Decisions in the shared memory:\n${list(d.decisions.slice(-8).map((x) => cut(x, 240)))}`);
  if (d.notes && d.notes.length) parts.push(`Your last notes:\n${list(d.notes.slice(-6).map((x) => cut(x, 240)))}`);
  return redact(parts.join('\n\n'));
}
module.exports.taskHandoff = taskHandoff;
// H3: the Captain's routine steps run in a short conversation of their own on a cheaper model. What each of the two needs
// to know of the other. d: { step, model, other, goal, plan, team, tasks: [line], said, first }
function stepNote(d) {
  const parts = [d.step === 'routine' ? `This is your conversation for routine steps${d.model ? ` (on ${d.model})` : ''}: news, handing out planned tasks, questions from the team, reading a diff, integrating, finishing. Planning and slicing have their own${d.other ? ` on ${d.other}` : ''}; if a step needs that, run crew think "<why>" and end your turn.`
    : `This is your conversation for planning and slicing${d.model ? ` (on ${d.model})` : ''}. Routine steps ran in another one${d.other ? ` on ${d.other}` : ''} meanwhile; this is where things stand.`];
  if (d.goal) parts.push(`Goal: ${d.goal.id} "${d.goal.title}"${d.first && d.goal.detail ? `. ${cut(d.goal.detail, 1200)}` : ''}`);
  if (d.first && d.plan) parts.push(`Your accepted plan: ${cut(d.plan, 1200)}`);
  if (d.first && d.team && d.team.length) parts.push(`Team: ${d.team.join(', ')}`);
  if (d.tasks && d.tasks.length) parts.push(`Tasks now:\n${list(d.tasks.slice(-20))}`);
  if (d.said) parts.push(`Your last words there: ${cut(d.said, 400)}`);
  return redact(parts.join('\n\n'));
}
module.exports.stepNote = stepNote;
