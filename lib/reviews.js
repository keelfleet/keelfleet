// What a review reads, how deep it goes and when it stops (docs/cost.md, H1, H4, H5, I1, I2). A reviewer reads a change once;
// after a fix it reads only what changed since its own last verdict. Pure: plain data in, plain data out.
const { openFails } = require('./verdicts');

const MAX_ROUNDS = 2; // FAIL, fix, look again: at most this often before the human decides
const cut = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

// The commit a reviewer gave its last verdict on, per reviewer: task.looks = { <agent id>: { commit, at, verdict } }.
const lastLook = (t, id) => ((t && t.looks) || {})[id] || null;
function look(t, id, verdict, at) { if (t.commit) t.looks = { ...(t.looks || {}), [id]: { commit: t.commit, at, verdict } }; }
// Has this task failed since the reviewer last passed it? Then the next look is a second look.
function secondLook(t, id) {
  const fails = ((t && t.comments) || []).filter((c) => c.verdict === 'fail'); const failed = Math.max(0, t.failed ? t.failedAt || 1 : 0, ...fails.map((c) => c.at || 1));
  const passed = Math.max(0, ...((t && t.comments) || []).filter((c) => c.verdict === 'pass' && c.byId === id).map((c) => c.at || 0));
  return failed > passed;
}
// Does this reviewer need the top model (H2)? Only for risky content in what it is going to read, or a second look.
// A design is read, not attacked: never (I1).
const isHard = (t, id) => { if (t.design) return false; const l = lastLook(t, id); return !!(l && l.since ? l.since.hard : t.risk && t.risk.hard) || secondLook(t, id); };

// H5, I2: which checks this review is worth. areas: risky code in what is read (lib/risk.js) that nobody probed yet;
// covered: areas somebody did; found: an earlier round, or an earlier task, had a bug in the same files; page: there is a
// page to open. limit: how many probe scripts it may run: one per new area, the one that shows the bug, one for the page.
function depth({ areas = [], covered = [], found = null, whole = false, page = false } = {}) {
  const limit = areas.length + (found ? 1 : 0) + (page ? 1 : 0); const base = { limit, areas: areas.map((x) => x.area), page, found: !!found };
  if (areas.length) return { ...base, deep: true, why: `the change is high-risk by its content: ${areas.map((x) => `${x.area}${x.files.length ? ` in ${x.files.slice(0, 3).join(', ')}` : ''}`).join('; ')}` };
  if (found) return { ...base, deep: true, why: `a bug was found here before (${cut(found, 100)})` };
  return { ...base, deep: false, why: covered.length ? `its risky parts were probed already (${covered.map((x) => `${x.area} by ${x.by}`).join(', ')})` : whole ? 'every slice was tested already' : 'nothing in it needs probing, and no bug was found here before' };
}
function depthText(d) {
  const may = [...(d.areas.length ? [`one per risky area (${d.areas.join(', ')})`] : []), ...(d.found ? ['the one that shows the bug'] : []), ...(d.page ? ['one that opens the page in a browser'] : [])];
  const scripts = d.limit ? `At most ${d.limit} probe script${d.limit === 1 ? '' : 's'}: ${may.join(', ')}. Write each once, run them at most twice and one final time; to change one, write the whole file again. Keelfleet stops any more. First the project's own test command.` : 'No probe scripts.';
  return `Checks: a ${d.deep ? 'deep' : 'normal'} review, because ${d.why}. ${scripts} ${d.deep ? 'Mutation tests only in those.' : 'No mutation tests.'} Start the verdict with PASS or FAIL, say in it which checks you ran and why, and end it with "Probes: <number of scripts>".`;
}
// I2: once per area: risky code somebody probed for this goal isn't probed again. probed: [{ area, file, by }].
function newAreas(areas, probed) {
  const fresh = []; const covered = [];
  for (const x of areas || []) {
    const files = x.files.filter((f) => !probed.some((p) => p.area === x.area && p.file === f));
    if (files.length || !x.files.length) fresh.push({ area: x.area, files }); else covered.push({ area: x.area, by: probed.find((p) => p.area === x.area && x.files.includes(p.file)).by });
  }
  return { fresh, covered };
}
// I1: the whole job of a design review.
const DESIGN_TEXT = 'This is a design review: it is the only one, and it stays small. Read the contract and who owns which files, and nothing else. Can every slice be built from it at the same time? Is something missing, contradictory or owned by two? Don\'t install, run or probe anything, and don\'t review the stubs line by line: the built code is tested and reviewed once, later.';
// Asked for, and not answered yet: the tasks this agent is reviewing now (I3).
const reviewing = (tasks, id) => tasks.filter((t) => t.status === 'review' && ((t.checkers || []).some((c) => c.id === id && !c.done) || (t.stage === 'reviewer' && t.reviewerId === id && !t.held)));
// Was this task ever given to this agent to review?
const wasAsked = (t, id) => t.reviewerId === id || (t.checkers || []).some((c) => c.id === id) || !!((t && t.asked) || {})[id];

// How to read the change. r: { range, paths, files, lines, since, same }: since: the commit of the reader's last verdict.
function readText(r) {
  const size = r.files == null ? 'start with --stat' : `${r.files} file${r.files === 1 ? '' : 's'}, ${r.lines} lines`;
  const few = r.paths && r.paths.length && r.paths.length <= 15 ? ` -- ${r.paths.join(' ')}` : '';
  const many = r.paths && r.paths.length > 15 ? ` The task's own files: ${r.paths.slice(0, 40).join(', ')}${r.paths.length > 40 ? ` and ${r.paths.length - 40} more` : ''}; the rest came in from teammates and is reviewed with their tasks.` : '';
  if (r.since && r.same) return `You gave your verdict on this very commit (${r.since.slice(0, 10)}): no code changed since. Judge only what is new in the findings and the summary.`;
  if (r.since) return `You reviewed this up to ${r.since.slice(0, 10)}. Read only what changed since then, with git diff ${r.range}${few} (${size}), and the task note. Don't read the rest again.${many}`;
  return `Read the change with git diff ${r.range}${few} (${size}), and other files only where you need them to judge it.${many}`;
}

// H4: is the next send-back one too many?
const overRounds = (t) => (t.rounds || 0) >= MAX_ROUNDS;
// What is still disputed, for the human.
function disputeText(t, by, reason) {
  const open = openFails(t).map((f) => `${f.by}: ${cut(String(f.text).replace(/^\W*fail\w*\s*[:–-]?\s*/i, ''), 400)}`);
  const now = open.length ? open : [`${by}: ${cut(reason, 400) || 'no reason given'}`]; const before = (t.sentBack || []).slice(-MAX_ROUNDS).map((x, i) => `${i + 1}. ${x.by}: ${cut(x.reason, 160) || 'no reason given'}`);
  return `Still disputed after ${t.rounds} rounds of fixes. ${now.join(' ')}${before.length ? ` Sent back before for: ${before.join(' ')}` : ''}`;
}
// Does a new task only ask for a review Keelfleet asks for by itself?
const asksForReview = (title) => /^\s*(re-?\s?)?(review|check|approve|sign off|look over)\b/i.test(String(title || ''));

module.exports = { MAX_ROUNDS, lastLook, look, secondLook, isHard, depth, depthText, newAreas, DESIGN_TEXT, reviewing, wasAsked, readText, overRounds, disputeText, asksForReview };
