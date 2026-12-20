// What happens to a finished task: its risk, who checks it, and the verdicts.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { routeFinishedTask, turnOver, stageText, canCheck, askReviewer, reviewsOf, isChecker, names, checkNames, reviewBrief, pendingChecks, plainly, rejectTask, reviewedTo, releaseReviews, reviewerGone, approveTask, reopenTask, routed, reviewTwice, watchContracts, toHuman, approvalSig, verdictError, passText, visitText };
const fs = require('fs');
const path = require('path');
const G = require('./git');
const RISK = require('./risk');
const REVIEWS = require('./reviews');
const CONTRACTS = require('./contracts');
const FLOW = require('./flow');
const SLICES = require('./slices');
const UNTESTED = require('./untested');
const { state, teamOf, A, managerOf, now, life, P, DESIGN_LINES, sessions, starting, pendingRestart, startQueue, startedHere, BOOTED, isWorking, CHECK_QUIET_MS } = require('./server-state');
const { logEvent, pushState } = require('./server-push');
const { branchOf, appendNotes } = require('./server-files');
const { skillText, reviewKinds } = require('./server-skills');
const { tell, tellLater } = require('./server-mail');
const { neverRan, reach, checkersOf, runsOn, startAgent } = require('./server-start');
const { restartOnExit } = require('./server-chat');
const { wakeCaptain } = require('./server-captain');
const { endProcs } = require('./server-procs');
const { inTurn, baseOf } = require('./server-branches');
const { currentTask, topOf, compactStep, startNext, resumeOrQueue } = require('./server-tasks');
const { parkSlice, slicesReady, criteriaOf, closeSlices } = require('./server-slices');
const { raiseMerge, finishTop, checkFinished } = require('./server-merge');
const { addComment } = require('./server-cards');

// ---------- what a reviewer may run (I1, I2, I3) ----------
// The Critic and QA work on what Keelfleet's review routing or a task gives them. Without either, only reading and messages
// go through, and the Captain hears it once. A design is only read. Probe scripts are counted, and stop at the limit.
function reviewsOf(a) { return REVIEWS.reviewing(state.tasks, a.id); }
function isChecker(a) { return ['reviewer', 'qa'].includes(a.roleKey) && a.level !== 'manager'; }
const leadsOf = (pid, exceptId) => teamOf(pid).filter((x) => x.id !== exceptId && x.level === 'lead' && x.roleKey !== 'reviewer');
// What a task in review is waiting for, in words. 'lead' is the old two-stage chain, kept for saved tasks.
function stageText(t) {
  if (!t) return 'review';
  const first = t.held ? pendingChecks(t) : []; if (first.length) return `${checkNames(first)}'s review`; // F6: they come before the approval
  if (t.stage === 'checks') return 'the risk check';
  if (t.stage === 'integrate') return 'the other slices'; if (t.stage === 'integrated') return 'the review of all slices together';
  if (t.stage === 'reviewer') { const r = A(t.reviewerId); return r ? `review by ${r.name}` : 'one reviewer'; }
  return { lead: 'tech lead review', manager: 'Captain approval', human: 'your approval', merge: 'your OK to merge into the main branch' }[t.stage] || 'review';
}

// Old order for tasks saved before risk routing: members → lead → manager; leads → manager; manager → human.
function legacyRoute(t, author) {
  const order = [];
  if (author.level === 'member' || author.level === 'junior') { if (leadsOf(t.projectId, author.id).length) order.push('lead'); }
  if (author.level !== 'manager' && managerOf(t.projectId, author.id)) order.push('manager');
  if (!order.length) order.push('human');
  return order;
}
// Next stage after `from` (null = first), or null when the route is finished.
function nextStage(t, author, from) {
  const order = t.route || (author ? legacyRoute(t, author) : ['human']);
  const i = from ? order.indexOf(from) : -1;
  return order[i + 1] || null;
}
function requestReview(t, stage) {
  const author = A(t.agentId); const pid = t.projectId;
  t.status = 'review'; t.stage = stage; t.stageAt = now();
  // The checks come first: the reviewer is asked once, with every finding there (releaseReviews).
  const wait = stage === 'human' && !t.integration ? [] : pendingChecks(t);
  if (wait.length) { t.held = false; const then = stageText(t); t.held = true; logEvent('task', `"${t.title}" is being checked by ${checkNames(wait)} before ${then}`, { projectId: pid, taskId: t.id }); return; }
  t.held = false;
  const branch = author && author.isolate ? branchOf(author) : 'the project folder';
  const risk = t.risk && !t.design ? ` Risk: ${RISK.levelText(t.risk.level)} (${t.risk.reasons.join('; ')}).` : '';
  const reader = stage === 'reviewer' ? A(t.reviewerId) : stage === 'manager' ? RISK.captainOf(teamOf(pid).filter((x) => x.id !== t.agentId)) : null;
  const after = stage === 'lead' ? ' Your approval is first-level; the manager gives the final approval.' : stage === 'manager' && t.route && t.route.includes('human') ? ' After your approval it goes to the human for the final say.' : '';
  const msg = `Review request (${stageText(t)}): ${author ? author.name : 'An agent'} finished task ${t.id} "${t.title}".${risk} Summary and tests: ${t.summary || 'none'}. Branch: ${branch}. ${reviewBrief(t, reader)} ${(t.comments || []).length || RISK.needsFullPass(t, t.risk && t.risk.level) ? `Read the findings so far with crew comments ${t.id}. ` : ''}Then run crew approve ${t.id}${t.commit ? ` ${short(t.commit)}` : ''} or crew reject ${t.id} "<reason>".${after}`;
  const ref = { task: t.id, stage, step: 'routine' }; // J5: reading a diff is a routine step; one that needs more goes to the strong model with crew think
  if (stage === 'lead') for (const l of leadsOf(pid, t.agentId)) tell(l, msg, false, ref);
  if (stage === 'reviewer') { const r = A(t.reviewerId); if (r) { if (neverRan(r)) reach(r, t, msg, ref); else askReviewer(r, t, msg, ref); } }
  if (stage === 'manager') { const m = RISK.captainOf(teamOf(pid).filter((x) => x.id !== t.agentId)); if (m) tell(m, msg, false, ref); }
  logEvent('task', `"${t.title}" is waiting for ${stageText(t)}`, { projectId: pid, taskId: t.id });
}
// ---------- risk-based routing (see lib/risk.js) ----------
// A task was finished: work out its risk from what changed, then route it. Keelfleet never runs the
// agent's code (its tests included) to decide: test changes are reviewed instead (H5).
// C10: whoever had to review these has left the project: somebody else is asked, or you.
function reviewerGone(pid) {
  for (const t of state.tasks) {
    if (t.projectId !== pid || t.status !== 'review') continue; const author = A(t.agentId); if (!author) continue;
    const left = t.stage === 'reviewer' ? !A(t.reviewerId) || A(t.reviewerId).projectId !== pid : t.stage === 'manager' ? !RISK.captainOf(teamOf(pid).filter((x) => x.id !== t.agentId)) : t.stage === 'lead' ? !leadsOf(pid, t.agentId).length : false;
    if (!left) continue;
    const r = t.design ? RISK.designRoute(author, teamOf(pid), (x) => canCheck(x) || neverRan(x)) : t.risk ? RISK.routeFor(t.risk.level, author, teamOf(pid), t.builtBy) : { stages: ['human'], reviewerId: null };
    const stages = r.stages.length ? r.stages : ['human']; t.route = stages; t.reviewerId = r.reviewerId; requestReview(t, stages.includes(t.stage) ? t.stage : stages[0]);
  }
}
// P8: first git is asked everything, while the server goes on; then all is decided in one go, if the task is still as it was.
const routing = new Map(); // taskId -> { done }: its newest finish, while that is looked at
function routeFinishedTask(t) {
  const run = {}; routing.set(t.id, run); const current = () => routing.get(t.id) === run && state.tasks.includes(t) && t.status === 'review' && t.stage === 'checks';
  run.done = inTurn(t.projectId, () => routeNow(t, current)).catch((e) => {
    if (life.closing || !current()) return; // closing: it is looked at again at the next start
    logEvent('task', `Risk check failed for "${t.title}": ${e.message}; sent to you`, { projectId: t.projectId, taskId: t.id }); t.route = ['human']; requestReview(t, 'human'); pushState();
  }).finally(() => { if (routing.get(t.id) === run) routing.delete(t.id); });
  return run.done;
}
// Waits until a finished task is on its way, so the answer can say where to; not for ever, in a very large repository.
const ROUTE_WAIT_MS = Number(process.env.KEELFLEET_ROUTE_WAIT_MS || 15000);
async function routed(t) { const run = routing.get(t.id); if (!run) return; let timer; await Promise.race([run.done, new Promise((r) => { timer = setTimeout(r, ROUTE_WAIT_MS); })]); clearTimeout(timer); }
async function routeNow(t, current) {
  const author = A(t.agentId); if (!author || !current()) return;
  const seen = await lookAt(t, author); if (!current() || A(t.agentId) !== author) return;
  const risk = readChange(t, author, seen); if (parkSlice(t, author, seen)) return;
  // A18: the human approves a top-level task, whatever its risk and whoever is on the team.
  // I1: a design is read once, by one reviewer, whatever its risk: what is built from it is checked later.
  const route = t.top ? { stages: ['human'], reviewerId: null } : t.design ? RISK.designRoute(author, teamOf(t.projectId), (x) => canCheck(x) || neverRan(x)) : RISK.routeFor(risk.level, author, teamOf(t.projectId), t.builtBy);
  t.route = route.stages; t.reviewerId = route.reviewerId;
  logEvent('task', `"${t.title}" is ${risk.level === 'large' ? 'a large change' : `${risk.level} risk`}: ${risk.reasons.join('; ')}`, { projectId: t.projectId, taskId: t.id });
  if (!route.stages.length) approveTask(t, 'Keelfleet (low risk)', false);
  else {
    t.checkers = t.top ? [] : checkersOf(RISK.extraReviewers(t, risk.level, teamOf(t.projectId))).map((x) => ({ id: x.id, name: x.name, at: now() }));
    requestReview(t, route.stages[0]); if (!t.top) notifyParallelReviewers(t, risk.level);
  }
  pushState();
}
// What this task changed on its author's branch: not what came in from teammates or was approved already. since: only
// what came after that commit. The whole of a goal and the integrated slices are the Captain's to answer for in full.
const workDir = (a) => (a && a.isolate && a.cwd && fs.existsSync(a.cwd) ? a.cwd : null);
async function taskChange(t, author, since = null) {
  const dir = workDir(author); const p = P(author.projectId); if (!dir || !p) return null; const base = await G.later(baseOf(p, author)); if (t.top) return { change: await G.branchChangesAsync(dir, base) };
  const mates = teamOf(author.projectId); const only = await G.ownChangeAsync(dir, { base, branch: branchOf(author), since, approved: mates.flatMap((x) => [x.reviewedTo, t.integration ? null : x.designTo]).filter(Boolean), others: t.integration ? [] : mates.filter((x) => x.id !== author.id && x.isolate).map(branchOf) });
  if (!only) return since ? null : { change: await G.branchChangesAsync(dir, base) };
  return { ...only, change: await G.branchChangesAsync(dir, base, only) };
}
function names(c) { return ((c && c.files) || []).map((f) => f.path); }
// Everything git has to say about a finished task, for one commit: an agent that goes on committing meanwhile is looked at again.
// One that doesn't stop is rated as a change nobody could see.
async function lookAt(t, author) {
  const dir = workDir(author); if (!dir) return { looks: new Map() }; const stamp = (f) => { try { return fs.statSync(path.resolve(dir, f)).ctimeMs; } catch { return 0; } };
  // The commit, and when git last wrote HEAD, its log, the branch that is checked out and the agent's own: another commit put there for a
  // moment, and back, shows in that.
  const headOf = async () => { const on = await G.tryGitAsync(dir, ['rev-parse', '--symbolic-full-name', 'HEAD']); const r = await G.tryGitAsync(dir, ['rev-parse', 'HEAD', ...['HEAD', 'logs/HEAD', 'packed-refs', `refs/heads/${branchOf(author)}`, ...(on.ok ? [on.out] : [])].flatMap((f) => ['--git-path', f])]); const [commit, ...files] = r.ok ? r.out.split('\n') : []; return { commit, at: String([commit, ...files.map(stamp)]) }; };
  for (let k = 0; ; k++) {
    const head = await headOf(); const { commit } = head; const x = await taskChange(t, author); const looks = new Map();
    for (const c of new Set(Object.values(t.looks || {}).map((l) => l.commit))) looks.set(c, await taskChange(t, author, c));
    const slice = SLICES.isSlice(t) && t.startedFrom ? await taskChange(t, author, t.startedFrom) : null;
    if ((await headOf()).at === head.at) return { commit, x, looks, slice, brief: await briefFacts(t, author, dir, x) };
    if (k === 2) return { commit, x: null, looks: new Map(), slice: null };
  }
}
// What a review request says about it, asked once: how others name its branches, whether all of the branch is new, and which files have no test.
async function briefFacts(t, author, dir, x) {
  const p = P(author.projectId); const branch = await plainly(p, branchOf(author)); const base = await plainly(p, author.baseBranch || 'main'); const files = names(x && x.change).slice(0, 300);
  const mb = await G.tryGitAsync(dir, ['merge-base', base, branch]); const fork = mb.ok && /^[0-9a-f]{40,64}$/.test(mb.out) ? mb.out : undefined; const whole = !!(x && x.from && !x.paths) && mb.out === x.from; if (t.design) return { branch, base, fork, whole, untested: [] };
  const l = await G.tryGitAsync(dir, ['ls-files']); const all = new Set(l.ok ? l.out.split('\n') : []); const mine = files.filter((f) => all.has(f));
  return { branch, base, fork, whole, untested: mine.length ? await UNTESTED.untestedIn(dir, mine, [...all]) : [] };
}
// Rates a finished task by its own changes, and works out for everyone who gave a verdict before what is new since then.
function readChange(t, author, { commit, x, looks, brief }) {
  const opts = { junior: author.level === 'junior' }; const risk = RISK.assess(x && x.change, opts);
  t.commit = commit; t.files = names(x && x.change).slice(0, 300); t.disputed = undefined; t.brief = brief;
  t.read = x && x.from ? { from: x.from, paths: x.paths ? names(x.change).slice(0, 100) : null } : undefined;
  t.risk = { level: risk.level, hard: risk.hard, areas: risk.areas, reasons: risk.reasons, lines: risk.lines, files: risk.files, at: now() };
  for (const l of Object.values(t.looks || {})) { const n = looks.get(l.commit); const k = n && RISK.assess(n.change, opts); l.since = k ? { files: k.files, lines: k.lines, hard: !!k.hard, areas: k.areas, same: l.commit === t.commit && !k.files, paths: n.paths ? names(n.change).slice(0, 100) : null } : undefined; }
  if (t.design && risk.lines > DESIGN_LINES) {
    const own = ((x && x.change && x.change.files) || []).filter((f) => !/lock/.test(f.path)); const lines = own.reduce((n, f) => n + f.added + f.deleted, 0);
    if (lines > DESIGN_LINES) addComment(t, 'Keelfleet', 'Design', `This skeleton has ${lines} lines in ${own.length} files; a contract, file ownership and stubs usually fit in ${DESIGN_LINES}. What only one slice needs is built by that slice.`);
  }
  return risk;
}
// H6: the design was reviewed twice: once by Keelfleet's own request, once as a task of its own.
function reviewTwice(target, title) {
  if (target.roleKey !== 'reviewer' || !REVIEWS.asksForReview(title) || !state.tasks.some((x) => x.projectId === target.projectId && !x.top && x.agentId !== target.id && FLOW.isOpen(x))) return null;
  return `Keelfleet asks ${target.name} to review each piece of work by itself when it is finished, so a task for it would pay for the same review twice. End your turn. (Something else you want from ${target.name}? Name it without "review".)`;
}
// ---------- contract watcher (lib/contracts.js) ----------
// When a task is finished, look for interface changes on the author's branch (removed, renamed or re-signatured
// functions, changed routes) and tell teammates whose branches use them, before anything is merged. The files
// the author changed are left out: that is where the definition lives. Runs without blocking the server.
async function watchContracts(t, author) {
  if (!author || !author.isolate || !author.cwd || !fs.existsSync(author.cwd)) return;
  const mb = await G.tryGitAsync(author.cwd, ['merge-base', G.refOf(author.baseBranch) || 'HEAD', 'HEAD']);
  if (!mb.ok || !mb.out) return;
  const { changes, files } = await CONTRACTS.interfaceChangesAsync(author.cwd, mb.out, 'HEAD');
  if (!changes.length) return;
  const theirs = new Set(files);
  const usage = [];
  for (const x of teamOf(author.projectId)) {
    if (x.id === author.id || !x.cwd || !fs.existsSync(x.cwd)) continue;
    const hits = [];
    for (const c of changes.slice(0, 20)) {
      const used = (await CONTRACTS.usagesAsync(x.cwd, c.name)).filter((f) => !theirs.has(f));
      if (used.length) hits.push({ change: c, files: used });
    }
    usage.push({ agent: x, hits });
  }
  const { notes, comment } = CONTRACTS.contractNotes({ author, task: t, usage });
  if (!comment || !state.tasks.includes(t)) return;
  for (const n of notes) { const x = A(n.agentId); if (!x) continue; appendNotes(P(x.projectId), x, n.text); tell(x, n.text); }
  addComment(t, 'Keelfleet', 'Contract check', comment);
  logEvent('task', `Contract check on "${t.title}": told ${notes.map((n) => (A(n.agentId) || {}).name).filter(Boolean).join(', ')} about changes their branches use`, { projectId: t.projectId, taskId: t.id });
  pushState();
}
// Reviewers read the change and what the author tested, not the whole repository (E10).
// H1: who looked at it before reads only what changed since; H5: the Critic and QA are told how deep to go, and why.
// J3: the changed code files no automated test names, as QA and the finish message hear it.
const untestedFiles = (t) => (t.brief && t.brief.untested) || [];
function testsText(t, who) {
  if (!who || t.design || !['qa', 'reviewer', 'manager', 'lead'].includes(who.roleKey)) return ''; const l = untestedFiles(t); t.untested = l.length ? l.slice(0, 40) : undefined;
  const names = `${l.slice(0, 12).join(', ')}${l.length > 12 ? ` and ${l.length - 12} more` : ''}`;
  if (who.roleKey !== 'qa') return l.length ? ` No automated test names these files: ${names}. Logic without a test goes back.` : '';
  return ` Say in the verdict which files have no automated tests ("No tests: …", or "No tests: none").${l.length ? ` No test names these: ${names}. Covered through another file? Say so. A probe or a browser run of yours is not an automated test: logic without one is a FAIL.` : ''}`;
}
// A branch as somebody else's git command names it: in full when a tag has the same name, which git would take instead (C2).
async function plainly(p, b) { return (await G.tryGitAsync(p.path, ['show-ref', '--verify', '--quiet', `refs/tags/${b}`])).ok ? `refs/heads/${b}` : b; }
// KF-F03: a review is about one commit, named in full, and so is the verdict: a branch can move while somebody reads or tests it.
const short = (c) => c.slice(0, 12);
// How somebody who runs or opens the work gets exactly that commit in front of them.
function visitText(t, who) {
  if (!t.commit || !who) return ''; const own = who.isolate && ['qa', 'reviewer'].includes(who.roleKey);
  return own ? `To run or open it, put exactly that commit in your folder with git checkout --detach ${t.commit}, not its branch, and go back with git switch ${branchOf(who)} when you are done. ` : `Files as they are in it: git show ${short(t.commit)}:<path>. `;
}
// How the two verdicts are posted.
function passText(t, pass = '<what you checked, and why those checks>', fail = '<what must change>') { return `Post crew comment ${t.id} "PASS${t.commit ? ` ${short(t.commit)}` : ''}: ${pass}" or "FAIL: ${fail}"${t.commit ? '. A PASS counts only with the commit you checked in it' : ''}`; }
// What you see when you approve: this very stage, and this very commit (KF-F11).
function approvalSig(t) { return `${t.stageAt || 0}.${t.commit || ''}`; }
// Why a PASS or an approval can't count: { status, error }, or null. named: the text with the commit it is about. The author's folder is looked
// at once more; work that moved on goes through the routing again, so the newest commit gets its own review.
async function verdictError(t, named) {
  if (!t.commit || t.status !== 'review' || t.stage === 'merge') return null; const commit = t.commit; const at = t.stageAt;
  if (t.stage === 'checks') return { status: 409, error: `Nothing was recorded: Keelfleet is reading the newest commit of "${t.title}". You get a request that names it. End your turn.` };
  const said = String(named || '').match(/\b[0-9a-f]{12,64}\b/gi) || [];
  if (!said.some((x) => commit.startsWith(x.toLowerCase()))) return said.length ? { status: 409, error: `Nothing was recorded: you name ${said[0].slice(0, 12)}, and the commit under review is ${short(commit)}. Look at that one, then post again.` } : { status: 400, error: `Nothing was recorded: name the commit you checked. Under review is ${short(commit)}: crew comment ${t.id} "PASS ${short(commit)}: <what you checked>", or crew approve ${t.id} ${short(commit)}.` };
  const author = A(t.agentId); const dir = workDir(author); if (!dir) return null;
  // A finished slice waits while its builder goes on with the next one, so there it is enough that its commit is still in the branch.
  const head = await G.tryGitAsync(dir, ['rev-parse', '--verify', 'HEAD^{commit}']); const there = head.ok && (head.out === commit || (SLICES.isParked(t) && (await G.tryGitAsync(dir, ['merge-base', '--is-ancestor', commit, head.out])).ok));
  if (!state.tasks.includes(t) || t.status !== 'review' || t.commit !== commit || t.stageAt !== at) return { status: 409, error: `Nothing was recorded: "${t.title}" changed meanwhile. Run crew tasks.` };
  if (there) return null; if (!head.ok) return { status: 409, error: `Nothing was recorded: git can't say which commit ${author.name}'s folder is at. Try again in a moment.` };
  Object.assign(t, { stage: 'checks', stageAt: now(), checks: null, risk: null, approvals: [], held: false }); routeFinishedTask(t);
  addComment(t, 'Keelfleet', 'Checks', `The work moved from ${short(commit)} to ${short(head.out)} while it was reviewed, so the review starts again with the new commit.`);
  logEvent('task', `"${t.title}" changed while it was reviewed (${short(commit)} to ${short(head.out)}): it is reviewed again`, { projectId: t.projectId, taskId: t.id }); pushState();
  return { status: 409, stale: true, error: `Nothing was recorded: ${author.name} made new commits. You checked ${short(commit)}, and the folder is at ${short(head.out)} now. Keelfleet asks again for that one. End your turn.` };
}
function reviewBrief(t, who = null) {
  const author = A(t.agentId); const depth = t.design ? ` ${REVIEWS.DESIGN_TEXT}` : who && ['reviewer', 'qa'].includes(who.roleKey) ? ` ${REVIEWS.depthText(checksFor(t, who))}` : '';
  if (!author || !author.isolate) return `The work is in the project folder.${depth}`;
  const facts = t.brief || {}; const tip = t.commit ? short(t.commit) : facts.branch || branchOf(author); const l = who && REVIEWS.lastLook(t, who.id); const risk = t.risk || {}; const from = t.read && t.read.from; const base = facts.fork || from;
  const whole = !from || !!facts.whole;
  const read = l && l.since ? { ...l.since, range: `${short(l.commit)}..${tip}`, since: l.commit } : { range: whole && !base ? `${facts.base || author.baseBranch || 'main'}...${tip}` : `${short(whole ? base : from)}..${tip}`, paths: t.read && t.read.paths, files: risk.files, lines: risk.lines };
  const qaWhole = t.integration && who && who.roleKey === 'qa' && !read.since ? ' You tested the slices already: this is one short pass over the whole app. Run all tests once and try what goes across slices, nothing else again.' : '';
  return `${t.commit ? `Commit under review: ${t.commit}${base ? ` (its base: ${base})` : ''}. ` : ''}${visitText(t, who)}${REVIEWS.readText(read)}${qaWhole}${testsText(t, who)}${depth}`;
}
// Was a bug found in these files before: in an earlier round of this task, or in another task of the project?
function foundBefore(t) {
  const failed = (x) => (x.comments || []).find((c) => c.verdict === 'fail'); const own = failed(t); if (own) return `${own.by} on this task`; if (t.integration) return null;
  const mine = new Set(t.files || []); const x = state.tasks.find((y) => y !== t && y.projectId === t.projectId && !y.integration && !y.top && !y.design && failed(y) && (y.files || []).some((f) => mine.has(f) && RISK.kindOf(f) === 'code')); return x ? `${failed(x).by} on "${x.title}"` : null;
}
function checksFor(t, who) {
  const was = (t.asked || {})[who.id]; if (was && was.commit === t.commit && was.depth) return was.depth;
  const p = P(t.projectId); const l = REVIEWS.lastLook(t, who.id); const goal = t.parentId || null; p.probed = (p.probed || []).filter((x) => x.goal === goal || state.tasks.some((y) => y.id === x.goal && FLOW.isOpen(y)));
  const { fresh, covered } = REVIEWS.newAreas(l && l.since ? l.since.areas : t.risk && t.risk.areas, p.probed.filter((x) => x.goal === goal));
  const page = who.roleKey === 'qa' && (t.files || []).some((f) => /\.(html?|css|scss|jsx|tsx|vue|svelte)$|^(public|web|client|frontend)\//i.test(f));
  const d = REVIEWS.depth({ areas: fresh, covered, found: foundBefore(t), whole: t.integration, page });
  for (const x of fresh) for (const f of x.files) p.probed.push({ goal, area: x.area, file: f, by: who.name, task: t.id });
  t.asked = { ...(t.asked || {}), [who.id]: { at: now(), commit: t.commit, limit: d.limit, ran: [], depth: d } };
  const c = (t.checkers || []).find((x) => x.id === who.id); if (c) Object.assign(c, { deep: d.deep, why: d.why }); return d;
}
function reviewedTo(a, t) { if (t.commit) a.reviewedTo = t.commit; } // approved up to here: never read or rated again
// The Critic and QA who were asked to check a task and have not posted PASS or FAIL yet. Nobody on the team can approve
// it before they do. One who is stopped, paused or out of plan isn't waited for.
// N06: one who is closing only to start again (on another model, say) is still there.
function canCheck(x) { return !!x && !x.paused && !x.limitHit && ((sessions.has(x.id) && !sessions.get(x.id).stopRequested) || starting.has(x.id) || pendingRestart.has(x.id) || startQueue.some((q) => q.a.id === x.id)) || !!(x && (x.switching || x.freshFor)); }
const notBackYet = (x) => { if (!x || x.paused || x.limitHit || startedHere.has(x.id)) return false; const first = Math.min(...teamOf(x.projectId).map((y) => startedHere.get(y.id) || Infinity)); return now() - first < BACK_MS; };
const BACK_MS = Number(process.env.KEELFLEET_BACK_MS || 60000);
function pendingChecks(t) { return t.status === 'review' ? (t.checkers || []).filter((c) => !c.done && (canCheck(A(c.id)) || (c.at < BOOTED && notBackYet(A(c.id))))) : []; }
function checkNames(list) { return list.map((c) => c.name).join(' and '); }
// Asks the reviewer once the checks are in. A checker that ended its turn without a verdict is reminded once, then not
// waited for any more, so a task can't be stuck on it.
function releaseReviews() {
  for (const t of state.tasks) {
    if (t.status !== 'review' || !(t.held || (t.checkers || []).some((c) => !c.done))) continue;
    for (const c of pendingChecks(t)) {
      const x = A(c.id); const s = sessions.get(c.id);
      const busy = !s || s.stopRequested || x.freshFor || isWorking(s, now(), x) || s.outbox.length || s.block || (s.chat && s.chat.adapter.queued) || state.prompts.some((p) => p.agentId === x.id && p.status === 'open') || state.questions.some((q) => q.agentId === x.id && q.status === 'open');
      if (busy) { c.quietAt = null; continue; }
      c.quietAt = c.quietAt || now(); if (now() - c.quietAt < CHECK_QUIET_MS) continue;
      c.quietAt = null;
      if (!c.reminded) { c.reminded = true; tell(x, `Task ${t.id} "${t.title}" waits for your check. ${passText(t, '<what you checked>')}.`, false, { task: t.id, stage: t.stage }); } else c.done = 'silent';
    }
    if (pendingChecks(t).length) continue;
    for (const c of t.checkers) if (!c.done) c.done = 'away';
    const missing = t.checkers.filter((c) => c.done !== 'posted'); const p = P(t.projectId);
    if (p && p.probed) p.probed = p.probed.filter((x) => x.task !== t.id || !missing.some((c) => c.name === x.by)); // nobody probed those after all
    if (missing.length) addComment(t, 'Keelfleet', 'Checks', `No verdict from ${checkNames(missing)}.`);
    if (t.held) requestReview(t, t.stage);
    if (SLICES.isParked(t)) slicesReady(t.projectId, t.parentId);
    pushState();
  }
}
// F3: a review that needs another model than the reviewer runs on: it changes over when its turn ends. A task it has
// looked at before goes on in the same conversation; a new one starts in a fresh, short one, which costs less.
function askReviewer(a, t, text, ref) {
  const s = sessions.get(a.id); const want = runsOn(a).model; text += skillText(a, t, reviewKinds(a, t));
  if (!s || !s.on || !s.automated || s.stopRequested || s.on.modelFrom !== 'role' || s.on.model === want) { if (s && s.retune) s.retune.push({ t, text, ref }); else tell(a, text, false, ref); return; }
  if (s.retune) { s.retune.push({ t, text, ref }); return; }
  s.retune = [{ t, text, ref }]; a.freshFor = t.id;
  turnOver(a, s, 10 * 60000).then(() => {
    a.freshFor = undefined; const jobs = s.retune; s.retune = null;
    if (!A(a.id)) return;
    if (sessions.get(a.id) !== s || s.stopRequested) { for (const j of jobs) tell(a, j.text, false, j.ref); return; }
    const on = runsOn(a); const seen = jobs.some((j) => (j.t.comments || []).some((c) => c.byId === a.id)); const note = jobs.map((j) => j.text).join('\n\n');
    logEvent('agent', `${a.name} reviews "${jobs[0].t.title}" on ${on.model}${seen ? '' : ', in a new conversation'}`, { agentId: a.id, projectId: a.projectId });
    restartOnExit(a, s, () => startAgent(a, seen ? { resume: true, note } : { task: currentTask(a), note }));
  });
}
// Resolves when the agent's turn has ended, its session is gone, or ms have passed.
async function turnOver(a, s, ms) {
  const since = now(); while (s && sessions.get(a.id) === s && !s.stopRequested && isWorking(s, now(), a) && now() - since < ms) await new Promise((r) => setTimeout(r, 200));
}
function notifyParallelReviewers(t, level) {
  const author = A(t.agentId); const who = author ? author.name : '?';
  for (const x of RISK.extraReviewers(t, level, teamOf(t.projectId)).sort((m, n) => (n.roleKey === 'qa') - (m.roleKey === 'qa'))) { // QA runs things, so the probes are its (I2)
    if (neverRan(x) && !(t.checkers || []).some((c) => c.id === x.id)) continue;
    const about = `task ${t.id} "${t.title}" by ${who}. ${reviewBrief(t, x)} What ${who} says it did and tested: ${t.summary || 'nothing'}.`;
    const ref = { task: t.id, stage: t.stage };
    if (x.roleKey === 'reviewer') reach(x, t, `Please review ${about} ${passText(t)}. A FAIL blocks approval until you post PASS. Do not approve; the assigned reviewers decide.`, ref);
    else reach(x, t, `Please test ${about} ${criteriaOf(t)}Run its tests and check it against what the task asked for. ${passText(t, '<commands and result>', '<commands and result>')}. A FAIL blocks approval until you post PASS.`, ref);
  }
}
// Returns 'next' (another reviewer), 'merge' (approved; the merge into the main branch is left) or 'done'.
// end: for a top-level task, what lastLeft() says is still to merge.
function approveTask(t, by, byAgent, end = null) {
  if (t.top && !end) throw new Error('nobody looked at what is still to merge');
  t.approvals = t.approvals || []; t.approvals.push({ by, stage: t.stage, at: now() });
  const author = A(t.agentId);
  if (t.disputed && SLICES.isSlice(t) && !t.integrationId && t.stage === 'human') { // H4: you settled it: the slice goes in with the others
    Object.assign(t, { disputed: undefined, stage: 'integrate', stageAt: now() }); logEvent('task', `${by} settled "${t.title}": it goes in as it is`, { projectId: t.projectId, taskId: t.id });
    slicesReady(t.projectId, t.parentId); return 'next';
  }
  t.disputed = undefined;
  const next = byAgent && t.stage !== 'human' && t.stage !== 'checks' ? nextStage(t, author, t.stage) : null;
  if (next) { requestReview(t, next); return 'next'; }
  if (t.top) { // A19: a finished top-level task ends with the merge into the main branch
    const { left } = end;
    if (left.length) {
      Object.assign(t, { status: 'review', stage: 'merge', stageAt: now(), approvedBy: by });
      raiseMerge(P(t.projectId), left, t);
      logEvent('task', `Approved by ${by}: ${t.title}. One step left: merge ${left.map((x) => x.agent).join(', ')} into ${left[0].target}`, { projectId: t.projectId, taskId: t.id });
      return 'merge';
    }
    finishTop(t, by, end); return 'done';
  }
  t.status = 'done'; t.stage = null; t.doneAt = now(); t.approvedBy = by;
  if (author) { if (t.design && t.commit) author.designTo = t.commit; else reviewedTo(author, t); appendNotes(P(author.projectId), author, `Approved by ${by}: ${t.title}`); } // a design was only read: the review of the whole still sees it
  logEvent('task', `Approved by ${by}: ${t.title}`, { projectId: t.projectId, taskId: t.id });
  if (t.integration) closeSlices(t, by);
  const cap = RISK.captainOf(teamOf(t.projectId));
  const last = !state.tasks.some((x) => x.projectId === t.projectId && !x.top && FLOW.isOpen(x)); // nothing left to wait for: the final decision
  wakeCaptain(t.projectId, `${author ? author.name : 'A teammate'}'s task ${t.id} "${t.title}" was approved by ${by} and is done.${last && topOf(t.projectId) ? ' Nothing else is open: if the goal is reached, finish it with crew done (don\'t write whether it is merged: Keelfleet does that). Write it from the summaries and verdicts you have; don\'t read the code again. List what is left open, with the files that have no tests. Is something still missing that needs a plan? crew think.' : ''}`, byAgent && cap && by === cap.name ? cap.id : author && !t.integration && author.id, 'routine');
  if (author) endProcs(author, `"${t.title}" is done`);
  compactStep(t.projectId); startNext(author);
  setImmediate(() => checkFinished(P(t.projectId)));
  return 'done';
}
// H4: the third time, no new round: it comes to the human, with what is still disputed.
function toHuman(t, by, reason) {
  t.disputed = { at: now(), rounds: t.rounds, text: REVIEWS.disputeText(t, by, reason) }; for (const c of t.checkers || []) if (!c.done) c.done = 'away';
  Object.assign(t, { status: 'review', stage: 'human', stageAt: now(), route: ['human'], reviewerId: null, held: false });
  logEvent('task', `"${t.title}" comes to you after ${t.rounds} rounds of fixes: ${t.disputed.text}`, { projectId: t.projectId, taskId: t.id });
  const cap = RISK.captainOf(teamOf(t.projectId)); if (cap) tellLater(cap, `Task ${t.id} "${t.title}" failed again after ${t.rounds} rounds of fixes, so the human decides on it. Nothing for you to do.`);
  pushState(); return 'human';
}
function rejectTask(t, by, reason, { conflict = false } = {}) {
  const part = SLICES.isSlice(t) && state.tasks.find((x) => x.id === t.integrationId && x.status === 'review'); const round = part || t;
  if (by === 'You') Object.assign(round, { rounds: 0, sentBack: [], disputed: undefined }); // you gave the direction: it starts counting again
  else if (!conflict) {
    if (REVIEWS.overRounds(round)) return toHuman(round, by, reason);
    round.rounds = (round.rounds || 0) + 1; round.sentBack = [...(round.sentBack || []), { by, reason: String(reason || '').slice(0, 600), at: now() }].slice(-5);
  }
  for (const m of state.merges) if (m.taskId === t.id && m.status === 'open') Object.assign(m, { status: 'closed', closedWhy: 'sent back', decidedAt: now() });
  if (SLICES.isSlice(t)) for (const x of state.tasks) if (x.id === t.parentId || (x.projectId === t.projectId && x.parentId === t.parentId)) x.slicesTold = undefined; // C12: told again once it is back, changed or not
  Object.assign(t, { stage: null, reviewNote: reason, disputed: undefined, ...(conflict ? {} : { failed: true, failedAt: now() }), approvals: [], risk: null, route: null, reviewerId: null, checks: null });
  const a = A(t.agentId); const whole = part;
  if (whole) Object.assign(whole, { status: 'doing', stage: null, held: false, checkers: [], risk: null, route: null, reviewerId: null }); // it is put together again afterwards
  const where = resumeOrQueue(t, a);
  if (a && t.integration) tell(a, `The integrated work "${t.title}" was sent back by ${by}: ${reason || 'no reason given'}. Read crew comments ${t.id}. Send the slice it concerns back to its owner (crew reject <slice id> "<what to fix>"; slices: ${SLICES.taskList(state.tasks.filter((x) => x.integrationId === t.id && x.status === 'review'))}), then end your turn; run crew integrate again when it is finished.`);
  else if (a) { tell(a, `Your task "${t.title}" was sent back by ${by}: ${reason || 'no reason given'}. Read crew comments ${t.id}, fix it, commit, then run crew done again.${where === 'queued' ? ' It is first in line.' : ''}`); appendNotes(P(a.projectId), a, `Sent back by ${by}: ${reason}`); }
  logEvent('task', `Sent back by ${by}: ${t.title}${reason ? ` (${reason})` : ''}`, { projectId: t.projectId, taskId: t.id });
}
// A9: a Done task that turns out not to be. Returns an error message, or null.
function reopenTask(t, by, reason) {
  if (t.status !== 'done') return `Task ${t.id} "${t.title}" is ${t.status}, not done.`;
  const a = A(t.agentId);
  for (const m of state.merges) if (m.status === 'open' && (m.taskId === t.id || m.kind === 'final')) Object.assign(m, { status: 'closed', closedWhy: 'a task was reopened', decidedAt: now() });
  Object.assign(t, { stage: null, route: null, reviewerId: null, risk: null, approvals: [], doneAt: undefined, approvedBy: undefined, reviewNote: reason || undefined, reopenedBy: by, reopenedAt: now() });
  if (!a) Object.assign(t, { status: 'todo' });
  else {
    const where = a.paused ? (Object.assign(t, { status: 'todo', queuedAt: now(), front: true }), 'queued') : resumeOrQueue(t, a);
    const text = `Task ${t.id} "${t.title}" was reopened by ${by}${reason ? `: ${reason}` : ''}. Read crew comments ${t.id}, fix it, commit, then run crew done again.${where === 'queued' ? ' It is first in line after your current task.' : ''}`;
    if (where === 'doing' && !sessions.has(a.id) && !a.paused) startAgent(a, { resume: true, task: t, note: text }); else tell(a, text);
    appendNotes(P(a.projectId), a, `Reopened by ${by}: ${t.title}${reason ? ` (${reason})` : ''}`);
  }
  addComment(t, by, 'Keelfleet', `Reopened${reason ? `: ${reason}` : ''}`);
  logEvent('task', `${by} reopened "${t.title}"${reason ? ` (${reason})` : ''}`, { projectId: t.projectId, taskId: t.id });
  return null;
}
