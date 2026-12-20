// PASS and FAIL findings on a task (A9). A teammate's comment is a verdict when it starts with PASS or FAIL (the
// briefs ask reviewers and QA to write it that way). A FAIL stays open until the same teammate posts a PASS, or
// the human settles it; while one is open nobody on the team can approve the task.

function verdictOf(text) {
  const first = String(text || '').trim().replace(/^[\s*_#>`\-–•]+/, '').replace(/^(?:verdict|result|qa|review|status)\s*[:–-]\s*[*_`]*/i, '');
  const m = /^(PASS(?:ED|ES)?|FAIL(?:ED|S|URE)?|Pass(?:ed)?|Fail(?:ed)?)\b(?!\s*\/)/.exec(first);
  if (!m) return null;
  return /^f/i.test(m[1]) ? 'fail' : 'pass';
}
// The FAIL findings nobody has settled: [{ by, byId, text, at }], oldest first.
function openFails(task) {
  const open = new Map();
  for (const c of (task && task.comments) || []) {
    if (c.settles) { open.clear(); continue; } // the human looked at them and went ahead
    const v = c.verdict || null; if (!v) continue;
    const who = c.byId || c.by;
    if (v === 'fail') open.set(who, { by: c.by, byId: c.byId || null, text: c.text, at: c.at });
    else open.delete(who);
  }
  return [...open.values()].sort((a, b) => (a.at || 0) - (b.at || 0));
}
// Why a teammate can't approve this task now, or null.
function approvalBlock(task) {
  const f = openFails(task); if (!f.length) return null;
  const short = (s) => { const t = String(s).replace(/\s+/g, ' '); return t.length > 160 ? `${t.slice(0, 159)}…` : t; };
  return `Not approved: ${f.map((x) => `${x.by} posted "${short(x.text)}"`).join('; ')}. Send it back with crew reject ${task.id} "<reason>", or ask ${f.map((x) => x.by).join(' and ')} to check again and post PASS.`;
}
module.exports = { verdictOf, openFails, approvalBlock };
