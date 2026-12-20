// L5: how much text an agent may send in one crew command. Without limits a single command could put up to
// 2 MB into state.json, every browser push and other agents' terminals. Human comments are capped at 4,000 too.
const LIMITS = {
  text: { comment: 4000, ask: 4000, learn: 4000, done: 4000, reject: 4000, approve: 4000, merge: 4000, cmd: 2000, note: 8000, remember: 8000 },
  // The finish message's parts, and a demo's command and notes.
  fields: { tests: 2000, run: 2000, open: 2000, command: 2000, examples: 4000, notes: 4000 },
  title: 200,
  detail: 4000,
};
// Returns an error message, or null when the command is within its limits.
function tooLong(cmd, body) {
  const b = body || {};
  const n = (v) => (v === undefined || v === null ? 0 : String(v).trim().length);
  const max = LIMITS.text[cmd] || 8000;
  if (n(b.text) > max) return `That is ${n(b.text)} characters; crew ${cmd} takes at most ${max}. Put long output in a file in your branch and refer to it.`;
  for (const [k, m] of Object.entries(LIMITS.fields)) if (n(b[k]) > m) return `--${k} takes at most ${m} characters (that is ${n(b[k])}).`;
  if (n(b.title) > LIMITS.title) return `Task titles are at most ${LIMITS.title} characters; put the rest in the detail.`;
  if (n(b.detail) > LIMITS.detail) return `Task details are at most ${LIMITS.detail} characters.`;
  return null;
}
module.exports = { LIMITS, tooLong };
