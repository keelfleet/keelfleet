// Keeping state small (M6, M7): what each browser tab is sent, and what state.json keeps.
// Pure functions, unit-tested in test/slim.test.js.

const MAX_COMMENTS = 20;       // comments per task in each snapshot; the task dialog loads the rest
const MAX_TEXT = 2000;         // characters of one comment, summary or review note in a snapshot
const MAX_EVENTS = 1000;       // events kept in state.json
const KEEP_CLOSED_MS = 864e5;  // closed permission prompts kept for a day...
const MAX_CLOSED_PROMPTS = 200; // ...and at most this many

const clip = (s) => (typeof s === 'string' && s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '…' : s);

// A task as the browser sees it on every state push: long texts clipped, only the latest comments.
// commentCount says how many there are in all, so the dialog knows to load the rest.
function slimTask(t) {
  const list = t.comments || [];
  const out = { ...t, brief: undefined, summary: clip(t.summary), reviewNote: clip(t.reviewNote), commentCount: list.length };
  out.comments = list.slice(-MAX_COMMENTS).map((c) => (c.text && c.text.length > MAX_TEXT ? { ...c, text: clip(c.text) } : c));
  return out;
}

// Drop what nobody needs any more; returns how many items were removed. Open prompts are always kept.
function pruneState(state, now) {
  const before = state.events.length + state.prompts.length;
  if (state.events.length > MAX_EVENTS) state.events = state.events.slice(-MAX_EVENTS);
  const closed = state.prompts.filter((p) => p.status !== 'open' && now - (p.closedAt || p.at || 0) < KEEP_CLOSED_MS).slice(-MAX_CLOSED_PROMPTS);
  const keep = new Set(closed);
  state.prompts = state.prompts.filter((p) => p.status === 'open' || keep.has(p));
  return before - state.events.length - state.prompts.length;
}

module.exports = { slimTask, pruneState, MAX_COMMENTS, MAX_TEXT, MAX_EVENTS, MAX_CLOSED_PROMPTS, KEEP_CLOSED_MS };
