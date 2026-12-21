// Finishing a project: merging the branches into the main one, and pushing.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { sigOf, lateOf, dropHalfMerges, tipNow, lateText, checkCard, checkFinished, raiseMerge, finishTop, unmergedWork, plainStatus, agentStatusLine, leakIn, pushBranch, doMerge, localBranches, lastLeft, runFinalMerge, approveLesson, leftText, mainBranch, teamStage };
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { scrub } = require('./agentenv');
const G = require('./git');
const { ROLES } = require('./roles');
const SC = require('./screen');
const ST = require('./status');
const RISK = require('./risk');
const REVIEW = require('./review');
const REMOTES = require('./remotes');
const FLOW = require('./flow');
const PLAIN = require('./plainfile');
const SECRETSCAN = require('./secretscan');
const { falseObject } = require('./trueobjects');
const { inTheWay } = require('./mergepaths');
const { make, taken, checkedOutAt, forward, move } = require('./mergemade');
const { teamOf, changes, state, id, now, A, P, life, stamp, sessions, isWorking, statusTracker } = require('./server-state');
const { logEvent, pushState } = require('./server-push');
const { folderMissing, branchOf, appendNotes, lessonsFile, ensurePlaybook, writeRoleFile, keelfleetDir } = require('./server-files');
const { post } = require('./server-mail');
const { chatEmit } = require('./server-chat');
const { wakeCaptain } = require('./server-captain');
const { endProcs, runningOf } = require('./server-procs');
const { isBranch, computeChanges, inTurn, folderHead } = require('./server-branches');
const { compactCaptain, compactStep } = require('./server-tasks');
const { stageText, pendingChecks, checkNames } = require('./server-review');
const { uncommitted } = require('./server-slices');

// Work on agents' branches that the branch they started from doesn't have yet: as last seen (that is refreshed every few
// seconds), and unmergedNow: what git says now.
function* mainBranch(p, a) { return a && (yield* isBranch(p, a.baseBranch)) ? a.baseBranch : (yield* G.branchWork(p.path)) || 'HEAD'; }
const withWork = (p) => (!p || !p.git || folderMissing(p) ? [] : teamOf(p.id).filter((a) => a.isolate && a.cwd && (a.hasRun || changes.has(a.id))));
const leftOf = (a, c, target) => (c && (c.commits || c.commits === null || (c.uncommitted && state.tasks.some((t) => t.agentId === a.id && t.status === 'done' && (t.doneAt || 0) > 0 && !t.top))) ? [{ agentId: a.id, agent: a.name, branch: branchOf(a), commits: c.commits, uncommitted: c.uncommitted, target }] : []);
function unmergedWork(p) { return withWork(p).flatMap((a) => leftOf(a, changes.get(a.id), a.baseBranch)); }
// S06: each with its tip, the very commit you are asked about, and late: how many commits no review has seen.
// seen: commits you are approving right now.
async function unmergedNow(p, seen = []) {
  const out = []; for (const a of withWork(p)) { const c = await computeChanges(a); out.push(...leftOf(a, c, await G.later(mainBranch(p, a)))); }
  for (const x of out) { x.tip = await tipOf(p, x.branch) || undefined; if (x.tip) x.late = await lateOn(p, x.tip, x.target, seen) || undefined; }
  return out;
}
// What you approved, or a review did, is seen; a task that still waits for one isn't.
const reviewed = (p) => [...new Set(state.tasks.filter((t) => t.projectId === p.id && (t.status === 'done' || (t.top && t.status === 'review' && t.stage === 'merge')) && /^[0-9a-f]{40,64}$/.test(t.commit || '')).map((t) => t.commit))];
// 'unknown' when git can't count them: that is asked about too, never taken for none.
const lateOn = (p, tip, target, seen = []) => unseen(p.path, tip, [G.refOf(target), ...reviewed(p), ...seen]).catch(() => 'unknown');
// The same for one agent's branch, before it goes to the branch it came from: { tip, late }.
async function lateOf(p, a) { const tip = await tipOf(p, branchOf(a)); return { tip, late: tip ? await lateOn(p, tip, await G.later(mainBranch(p, a))) || undefined : undefined }; }
// How many commits up to tip no review has seen. A merge counts when it has something that neither side had: that is in no other commit.
async function unseen(dir, tip, known) {
  const range = ['--ignore-missing', tip, '--not', ...known, '--']; const n = async (...a) => { const r = await G.tryGitAsync(dir, ['rev-list', '--count', ...a, ...range]); if (!r.ok) throw new Error(r.out); return Number(r.out) || 0; };
  const plain = await n('--no-merges'); const merges = await n('--merges'); if (!merges) return plain;
  const r = await G.tryGitRawAsync(dir, ['log', '--max-parents=2', '--merges', '--remerge-diff', '--name-only', '-z', '--format=%x01%H', ...range], { maxBuffer: 256 * 1024 * 1024 }); if (!r.ok) return plain + merges; // an older git can't tell
  return plain + r.out.split('\x01').slice(1).filter((x) => x.slice(40).replace(/^[0-9a-f]{24}/, '').replace(/[\0\n]/g, '')).length + await n('--min-parents=3');
}
function tipNow(p, a) { const r = G.tryGit(p.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${branchOf(a)}`]); return r.ok ? r.out : undefined; }
async function tipOf(p, branch) { const r = await G.tryGitAsync(p.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]); return r.ok ? r.out : null; }
function sigOf(left) { return left.map((x) => `${x.branch}:${x.commits}:${x.tip || ''}`).sort().join('|'); }
const lateOne = (n, branch) => (n === 'unknown' ? `Git can't tell which commits on ${branch} came after the last review` : `${n} commit${n === 1 ? '' : 's'} on ${branch} came after the last review`);
function lateText(left) { return left.filter((x) => x.late).map((x) => lateOne(x.late, x.branch)).join('; '); }
// An open request shows what would be merged now: new commits make it a new question.
function checkCard(p) {
  const open = () => state.merges.find((m) => m.projectId === p.id && m.kind === 'final' && m.status === 'open'); if (!open() || folderMissing(p) || checking.has(`card ${p.id}`)) return; checking.add(`card ${p.id}`);
  inTurn(p.id, async () => { const m = open(); if (!m) return; for (const b of m.branches) if (b.tip !== (await tipOf(p, b.branch) || undefined)) { const left = await unmergedNow(p); if (left.length && open() === m) { renew(m, left); pushState(); } return; } })
    .catch((e) => { if (!life.closing) console.error('looking at a merge request:', e.message); }).finally(() => checking.delete(`card ${p.id}`));
}
function renew(m, left) { m.branches = left.map((x) => ({ ...x, error: ((m.branches.find((b) => b.agentId === x.agentId && b.tip === x.tip)) || {}).error })); m.sig = sigOf(left); if (!m.branches.some((b) => b.error)) m.error = undefined; }
// Where the project stands at its end: what is left to merge, the branch it goes to, and the commit that is at.
async function lastLeft(p, target = null, approving = null) {
  const left = await unmergedNow(p, approving && /^[0-9a-f]{40,64}$/.test(approving.commit || '') ? [approving.commit] : []); if (!p.git) return { left, target: target || 'the project folder', at: '' }; const into = target || await G.later(G.branchWork(p.path));
  return { left, target: into, at: (await G.tryGitAsync(p.path, ['rev-parse', '--short', G.refOf(into) || 'HEAD'])).out };
}
function leftText(x) { return `${x.agent} (${x.branch}: ${x.commits === null ? 'git can\'t tell how many commits' : `${x.commits} commit${x.commits === 1 ? '' : 's'}`}${x.uncommitted ? `, ${x.uncommitted} uncommitted change${x.uncommitted === 1 ? '' : 's'}` : ''}${x.late ? `, ${x.late === 'unknown' ? 'perhaps some' : x.late} after the last review` : ''})`; }
// One request for you: merge everything that is ready. t: the top-level task it finishes, when there is one.
function raiseMerge(p, left, t = null) {
  const sig = sigOf(left);
  const open = state.merges.find((m) => m.projectId === p.id && m.kind === 'final' && m.status === 'open');
  if (open) { Object.assign(open, { branches: left, sig, taskId: t ? t.id : open.taskId, title: t ? t.title : open.title }); return open; }
  if (!t && p.mergeDeclined === sig) return null; // you said no to exactly this; ask again when there is something new
  const cap = RISK.captainOf(teamOf(p.id));
  const m = { id: id(), kind: 'final', projectId: p.id, taskId: t ? t.id : null, title: t ? t.title : 'Finished work', branches: left, sig, agentId: left[0].agentId, agentName: left.map((x) => x.agent).join(', '), requestedBy: 'Keelfleet', requestedById: cap ? cap.id : null, note: '', status: 'open', at: now() };
  state.merges.push(m);
  logEvent('merge', `Waiting for you: merge ${left.map(leftText).join(', ')} into ${left[0].target}`, { projectId: p.id, taskId: m.taskId || undefined });
  return m;
}
// Every branch of a final merge, one after the other. What can't be merged stays, with the reason.
async function runFinalMerge(p, m, into, by = 'You') {
  const left = await unmergedNow(p); // only what the request showed, commit for commit
  const news = left.filter((x) => !m.branches.some((b) => b.agentId === x.agentId && b.tip === x.tip)); if (news.length) { renew(m, left); return { error: `${news.map((x) => x.agent).join(' and ')} made new commits after this request, so nothing was merged. It now shows them${lateText(left) ? `: ${lateText(left)}` : ''}. Look at them, then press Merge again.`, stale: true }; }
  const merged = []; const failed = []; let target = into || (left[0] && left[0].target) || await G.later(G.branchWork(p.path));
  for (const x of left) {
    const a = A(x.agentId); if (!a) continue;
    const r = await doMerge(p, a, into || x.target, x.tip);
    if (r.error) failed.push({ ...x, error: r.error }); else { merged.push(x.agent); target = r.target; settleAgentMerges(a, 'merged'); }
  }
  const end = failed.length ? null : await lastLeft(p, target); m.merged = [...new Set([...(m.merged || []), ...merged])]; m.target = target;
  if (failed.length) {
    m.branches = failed; m.sig = sigOf(failed); m.error = failed.map((f) => `${f.agent}: ${f.error}`).join(' ');
    logEvent('merge', `${merged.length ? `Merged ${merged.join(', ')} into ${target}. ` : ''}Not merged yet: ${failed.map((f) => `${f.agent} (${f.error.slice(0, 160)})`).join('; ')}`, { projectId: p.id, taskId: m.taskId || undefined });
    wakeCaptain(p.id, `The merge into ${target} isn't finished. ${failed.map((f) => `${f.agent} (${f.branch}): ${f.error.slice(0, 300)}`).join(' ')} Have each one merge ${target} into its own branch, fix the conflict, commit and test; the human then presses Merge again.`);
    return { error: m.error, merged, left: failed.map((f) => ({ agent: f.agent, branch: f.branch, error: f.error })) };
  }
  Object.assign(m, { status: 'merged', decidedAt: now(), error: undefined });
  const t = m.taskId && state.tasks.find((x) => x.id === m.taskId);
  if (t && t.top && t.status === 'review') finishTop(t, by, { ...end, merged: m.merged }); else logEvent('merge', `Everything that was finished is now in ${target}`, { projectId: p.id });
  return { ok: true, merged, target };
}
// An agent's branch is in: its own open merge requests are settled with it.
function settleAgentMerges(a, status) { for (const m of state.merges) if (m.status === 'open' && m.kind !== 'final' && m.agentId === a.id) Object.assign(m, { status, decidedAt: now() }); }
function finishTop(t, by, { merged = [], target, at }) {
  const p = P(t.projectId); const cap = A(t.agentId);
  Object.assign(t, { status: 'done', stage: null, doneAt: now(), approvedBy: by });
  for (const m of state.merges) if (m.taskId === t.id && m.status === 'open') Object.assign(m, { status: 'merged', decidedAt: now() });
  const open = state.tasks.filter((x) => x.projectId === p.id && FLOW.isOpen(x)).map((x) => `"${x.title}" is still ${x.status === 'todo' ? 'to do' : x.status === 'doing' ? 'in progress' : x.status}`);
  const text = FLOW.finishMessage({ title: t.title, report: t.report || { built: t.summary }, project: p.name, target, merged, open, running: p.demo && p.demo.status === 'running' ? [`the demo at ${p.demo.url}`] : [], at });
  if (t.summary) t.summary = FLOW.afterMerge(t.summary) || t.summary; // H9: written before the merge
  for (const w of p.costWarnings || []) if (w.status === 'open') w.status = 'closed';
  p.finished = { at: now(), taskId: t.id, title: t.title, text };
  logEvent('task', `Approved by ${by}: ${t.title}`, { projectId: p.id, taskId: t.id });
  logEvent('finish', `Destination reached: ${t.title}${merged.length ? `. Merged into ${target}: ${merged.join(', ')}` : ''}${open.length ? `. Still open: ${open.join('; ')}` : ''}`, { projectId: p.id, taskId: t.id, agentId: cap ? cap.id : undefined });
  // F8: the goal is reached: nothing the team started for it keeps running. What can't be stopped is named, with a button.
  Promise.all(teamOf(p.id).filter((x) => !FLOW.holding(state.tasks, x.id)).map((x) => endProcs(x, 'the goal is finished', true))).then(() => {
    const left = runningOf(p.id); if (left.length && cap && A(cap.id)) chatEmit(cap, { type: 'message', role: 'agent', text: `**Still running:** ${left.map((x) => `${x.command}${x.port ? ` on port ${x.port}` : ''} (${x.agent})`).join('; ')}. Stop it from the project bar.` });
    pushState();
  });
  if (cap) {
    chatEmit(cap, { type: 'message', role: 'agent', text }); compactCaptain(cap);
    appendNotes(p, cap, `Destination reached: ${t.title} (approved by ${by}${merged.length ? `, merged into ${target}` : ''}).`);
    post(cap, `The human approved your top-level task ${t.id} "${t.title}"${merged.length ? ` and merged it into ${target}` : ''}. It is finished; nothing to do.`); // read at its next start, without waking it
  }
}
// When nothing is open any more, make sure finished work can't sit unmerged without anyone saying so (A22).
const checking = new Set();
function checkFinished(p) {
  if (!p || checking.has(p.id)) return; checking.add(p.id);
  inTurn(p.id, () => finishedNow(p)).catch((e) => { if (!life.closing) console.error('looking for finished work:', e.message); }).finally(() => checking.delete(p.id));
}
async function finishedNow(p) {
  const look = () => { // what there may be to say, or null
    if (!P(p.id) || folderMissing(p)) return null; const mine = state.tasks.filter((t) => t.projectId === p.id); const at = mine.find((t) => t.top && t.status === 'review' && t.stage === 'merge');
    return !at && (mine.some((t) => FLOW.isOpen(t)) || !mine.some((t) => t.status === 'done')) ? null : { mine, at };
  };
  const first = look(); if (!first) return; const cached = unmergedWork(p); if (first.at && cached.length) return;
  const end = cached.length || first.at ? await lastLeft(p) : { left: [] }; const { left } = end;
  const then = look(); if (!then || then.at !== first.at) return; const { mine, at } = then; // changed meanwhile: the next round looks again
  if (at && !left.length) { finishTop(at, at.approvedBy || 'You', end); pushState(); return; } // merged by hand meanwhile
  const stale = state.merges.find((m) => m.projectId === p.id && m.kind === 'final' && m.status === 'open');
  if (stale && !left.length) { Object.assign(stale, { status: 'merged', decidedAt: now() }); pushState(); return; }
  // Only branches of teammates whose work was approved.
  const ready = left.filter((x) => (x.commits || x.commits === null) && mine.some((t) => t.agentId === x.agentId && t.status === 'done'));
  if (ready.length && !state.merges.some((m) => m.projectId === p.id && m.status === 'open') && raiseMerge(p, ready)) pushState();
}

function approveLesson(l) {
  l.status = 'approved'; l.decidedAt = now(); l.approvedBy = 'You'; // only the human's route calls this (A20)
  const line = `- ${l.text}  _(from ${l.agentName}, ${stamp(l.at).slice(0, 10)})_\n`;
  const p = P(l.projectId);
  if (l.scope === 'project' && p) PLAIN.append(lessonsFile(p), line, p.path);
  else { fs.appendFileSync(ensurePlaybook(l.roleKey), line); for (const x of state.agents) if (x.roleKey === l.roleKey && P(x.projectId)) { try { writeRoleFile(P(x.projectId), x); } catch { /* ignore */ } } }
  logEvent('learning', `Lesson approved for ${l.scope === 'project' ? 'this project' : `all ${ROLES[l.roleKey].label} agents`}: ${l.text}`, { projectId: l.projectId });
}
async function localBranches(p) { const r = await G.tryGitAsync(p.path, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/']); return r.ok ? r.out.split('\n').filter(Boolean) : []; }
// Merge an agent's branch into `into` (or, with no choice, its start branch when that is checked out: lib/review.js).
// The checked-out branch is merged in the main folder; any other branch in a temporary worktree, so the folder
// you work in is never switched or touched.
// K4: what blocks a branch from going anywhere: something in it that looks like a key. The author is told once.
async function leakIn(p, a, target, tip, from = G.refOf(target)) {
  const r = await SECRETSCAN.scanAsync(p.path, from, tip); if (!r.error && !r.found.length) return null;
  const text = SECRETSCAN.text(r, { name: a.name, target }); const sig = `${target}:${tip}`;
  if (a.leakTold !== sig) { a.leakTold = sig; logEvent('flag', text, { agentId: a.id, projectId: a.projectId }); if (r.found.length) post(a, `${text} Take it out of your files now and commit that. Rewriting the branch's history needs the human: ask with crew ask.`); }
  return text;
}
// In the project's turn only. What is searched for secrets is what is merged, commit for commit: of the branch, and of its target.
// expect: the commit you were asked about. Any other one isn't merged.
async function doMerge(p, a, into, expect = null) {
  if (P(p.id) !== p || A(a.id) !== a || a.projectId !== p.id) return { error: `${a.name} is no longer in this project, so nothing was merged.` }; // it may have waited in line
  if (life.closing) return { error: 'Keelfleet is closing, so nothing was merged. Press Merge again after its next start.' };
  if (!a.isolate) return { error: 'this agent works directly in the project folder; nothing to merge' }; const git = (...args) => G.tryGitAsync(p.path, args);
  const c = await computeChanges(a);
  if (c && c.uncommitted) return { error: `${a.name} has ${c.uncommitted} uncommitted change(s). Ask it to commit first.` };
  if (c && c.uncommitted === null && fs.existsSync(a.cwd)) return { error: `Keelfleet can't tell whether ${a.name} has uncommitted changes. ${(await uncommitted(a.cwd))[0] || 'Try again.'}` }; // not the same as none
  if (c && c.away) return { error: `${a.name} finished work that isn't on its own branch ${branchOf(a)}: it is in the ${c.away}. Ask it to merge that into ${branchOf(a)} first. If that conflicts because its changes are there already, it keeps its own version of those files.` }; // C2
  const where = REVIEW.mergeTarget({ base: await G.later(mainBranch(p, a)), current: await G.later(G.branchWork(p.path)), into: into ? String(into) : '', name: a.name, branches: await localBranches(p), own: branchOf(a) });
  if (where.error) return where;
  const target = where.target; const msg = `Merge ${branchOf(a)} (${a.name})`; const onto = await git('rev-parse', '--verify', `${G.refOf(target)}^{commit}`); if (!onto.ok) return { error: `The branch ${target} can't be read: ${onto.out.slice(0, 200)}` };
  const at = await G.later(folderHead(p, a)); const tip = await git('rev-parse', '--verify', `refs/heads/${branchOf(a)}`); if (!tip.ok) return { error: `${a.name}'s branch ${branchOf(a)} is gone. Start ${a.name} to make it again, or remove ${a.name} from the team.` };
  if (expect && tip.out !== expect) return { error: `${a.name} made new commits on ${branchOf(a)} after this request, so nothing was merged. Look at them, then press Merge again.`, stale: true, tip: tip.out };
  // A teammate's commit, checked out to test it, is that teammate's to bring in.
  const its = async () => { const r = await git('for-each-ref', '--format=%(refname)', '--contains', at, 'refs/heads'); const ours = [target, ...teamOf(p.id).filter((x) => x.isolate).map(branchOf)].map(G.refOf); return r.ok && r.out.split('\n').some((b) => ours.includes(b)); };
  if (at && !(await git('merge-base', '--is-ancestor', at, tip.out)).ok && !(await its())) return { error: `${a.name}'s folder has commits that aren't on its branch ${branchOf(a)} (it is at ${at.slice(0, 12)}). Ask it to merge them into ${branchOf(a)} first.` }; // C2
  if (c && c.commits === null) return { error: `git can't tell whether all of ${a.name}'s finished work is on its branch ${branchOf(a)}. Nothing was merged; try again in a moment.` }; // C2
  const leak = await leakIn(p, a, target, tip.out, onto.out); if (leak) return { error: leak, secrets: true }; // G23
  const moved = { error: `${target} changed while Keelfleet looked at ${a.name}'s branch, so nothing was merged. Press Merge again.` };
  const had = (await git('merge-base', '--is-ancestor', tip.out, onto.out)).ok; const said = async (r) => (r === moved && !had && (await git('merge-base', '--is-ancestor', tip.out, G.refOf(target))).ok ? { error: `${a.name}'s branch is in ${target} now, but something else changed there at the same time. Look at git log ${target}.` } : r);
  const no = await taken(p.path, target); if (no) return { error: `Nothing was merged: ${no}` };
  // With your own programs on, git runs your hooks, so it has to do the merge itself, and so does a git that can't make one beforehand (itself).
  // Then `made` is only what it should become.
  let made = null; let itself = G.PROGRAMS; if (!had) { const m = await make(p.path, onto.out, tip.out, msg, !G.PROGRAMS); if (m.conflict) return { error: `Merge conflict: nothing was changed. Details: ${m.conflict.slice(0, 10).join(', ').slice(0, 400)}` }; if (m.error) return { error: `Git couldn't merge it: nothing was changed. Details: ${m.error}` }; made = m.made || null; itself = itself || !made; }
  const untrue = had ? null : await falseObject(p.path, onto.out, tip.out, made); if (untrue) return { error: `Nothing was merged: ${untrue}.` }; // content that was changed under the name that was reviewed
  if (where.checkedOut) {
    const dirty = await G.tryGitRawAsync(p.path, ['status', '--porcelain', '-z']); if (!dirty.ok) return { error: `Keelfleet can't tell whether the main project folder has uncommitted changes: ${dirty.out.slice(0, 300)}` };
    if (G.statusRows(dirty.out).length) return { error: 'The main project folder has uncommitted changes. Commit or stash them first.' };
    if (await G.later(G.branchWork(p.path)) !== target || (await git('rev-parse', 'HEAD')).out !== onto.out) return moved;
    const half = await git('rev-parse', '--verify', '--quiet', 'MERGE_HEAD'); if (half.ok && (await git('merge-base', '--is-ancestor', half.out, onto.out)).ok) await git('merge', '--quit'); // a merge that was complete when its git was killed
    const mine = await inTheWay(p.path, onto.out, [made || tip.out]).catch((e) => `Keelfleet can't tell what is in the way: ${e.message}`); if (mine) return { error: `Nothing was merged: ${mine}.` }; // a merge never replaces a file of yours that git doesn't keep
    const before = await changesIn(p.path); if (before === null) return { error: `Keelfleet can't tell what is in the main project folder right now, so nothing was merged. Try again.` };
    if (!had && !itself) {
      const staged = await git('diff', '--cached', '--quiet'); if (!staged.ok) return { error: 'Git couldn\'t merge it: nothing was changed. Details: the main project folder has staged changes. Commit or unstage them first.' };
      const f = await forward(p.path, target, onto.out, made); if (f.moved) return said(moved); if (f.stays) return { error: `${target} changed while Keelfleet merged, and the merge couldn't be taken back. Look at git log in ${p.path}.` }; if (f.failed) return notMerged(p.path, f.failed, before, made);
    } else if (!had) {
      const r = await git('merge', '--no-ff', '--no-edit', '-m', msg, tip.out);
      if (!r.ok) return notMerged(p.path, r, before, tip.out); const odd = await undoIfNotAsAsked(p.path, p, target, onto.out, tip.out, moved, made); if (odd) return said(odd);
    }
  } else if (!had && !itself) {
    const busy = await checkedOutAt(p.path, target); if (busy) return { error: `${target} is checked out in ${busy}. Merge it there, or pick another branch.` };
    if (!await move(p.path, target, onto.out, made, msg)) return said(moved);
  } else if (!had) {
    const r = await mergeElsewhere(p, target, tip.out, msg, onto.out, moved, made);
    if (r.error) return said(r);
  }
  logEvent('merge', `Merged ${a.name}'s branch into ${target}`, { agentId: a.id, projectId: a.projectId }); compactStep(p.id);
  await computeChanges(a);
  return { ok: true, target };
}
// git merges into whatever is checked out when it starts. So afterwards: is it on the target, and made of exactly the two commits
// that were looked at? Then null. If not (you committed or switched in that moment), it is taken back, and this says so.
async function undoIfNotAsAsked(dir, p, target, onto, tip, moved, want) {
  const tell = async (at, ...args) => { const r = await G.tryGitAsync(at, args); return r.ok ? r.out : null; };
  const made = await tell(dir, 'rev-parse', 'HEAD'); if (made === onto) return (await tell(p.path, 'merge-base', '--is-ancestor', tip, G.refOf(target))) === null ? moved : null; // it was in already
  const [, first, second] = ((await tell(dir, 'rev-list', '--parents', '-n', '1', 'HEAD')) || '').split(' ');
  if (first === onto && second === tip && await tell(p.path, 'rev-parse', '--verify', G.refOf(target)) === made) {
    // The content that was checked before, or else (git merged in another way, or couldn't make it beforehand) it is checked now
    const tree = (x) => tell(dir, 'rev-parse', '--verify', `${x}^{tree}`); if (want && await tree(want) === await tree(made)) return null; const untrue = await falseObject(dir, onto, tip, made); if (!untrue) return null;
    return { error: await tell(dir, 'reset', '--keep', onto) === null ? `${target} has a merge that can't be trusted (${untrue}), and it couldn't be taken back. Look at git log in ${dir}.` : `Nothing was merged: ${untrue}.` };
  }
  const last = await tell(dir, 'reflog', '-1', '--format=%gs', 'HEAD'); if (last && !last.startsWith(`merge ${tip}:`)) return moved; // an older merge of yours: git had nothing to do
  if (last && first && second === tip && await tell(dir, 'rev-parse', 'HEAD') === made && await tell(dir, 'reset', '--keep', first) !== null) return moved;
  return { error: `${target} changed while Keelfleet merged, and the merge couldn't be taken back. Look at git log in ${dir}.` };
}
// Changes to tracked files, or null when git can't tell. A merge starts with none, except under .claude and .keelfleet.
async function changesIn(dir, how = 'no') { const all = await G.tryGitAsync(dir, ['status', '--porcelain', `--untracked-files=${how}`]); return all.ok ? all.out : null; }
async function notMerged(dir, r, before, tip) { // C21: a conflict, or git itself refused (no name set, a hook)
  const git = (...args) => G.tryGitAsync(dir, args); const clash = await git('diff', '--name-only', '--diff-filter=U'); const mid = await git('rev-parse', '--verify', '--quiet', 'MERGE_HEAD'); const ours = mid.ok && mid.out === tip; // another one is yours
  const left = async () => { const x = await changesIn(dir); return x === null || before === null || x !== before; };
  // It is taken back when it was a conflict, or when what is staged is exactly what the merge brings: anything else is yours, staged while a
  // hook ran, say. A merge that was stopped before it was one can't be aborted, but has put files in place.
  if (ours && clash.ok && clash.out) await git('merge', '--abort');
  else if (ours || (r.stopped && !mid.ok && await left())) {
    const brings = await git('merge-tree', '--write-tree', 'HEAD', tip); const staged = await git('write-tree');
    if (brings.ok ? staged.ok && brings.out.split('\n')[0] === staged.out : ours) await git(...(ours ? ['merge', '--abort'] : ['reset', '--merge', 'HEAD'])); // a git before 2.38 can't compare
  }
  const dirty = await left() || (r.stopped && await halfWritten(dir, tip));
  return { error: `${clash.ok && clash.out ? 'Merge conflict' : 'Git couldn\'t merge it'}: ${dirty ? `it left changes in ${dir}. Look at git status there${r.stopped ? ', and delete .git/index.lock if it is still there and no git is running' : ''}` : 'nothing was changed'}. Details: ${r.out.slice(0, 400)}` };
}
// git was stopped while it wrote files: those that are new stay, unknown to git, and so may its lock.
async function halfWritten(dir, tip) {
  const brings = await G.tryGitRawAsync(dir, ['diff', '--name-only', '--diff-filter=A', '-z', `HEAD...${tip}`]); const l = brings.ok ? brings.out.split('\0').filter(Boolean) : []; const known = await G.tryGitRawAsync(dir, ['ls-files', '-z']);
  const lock = await G.tryGitAsync(dir, ['rev-parse', '--git-path', 'index.lock']); const at = new Set(known.ok ? known.out.split('\0') : []); return l.some((f) => !at.has(f) && fs.existsSync(path.join(dir, f))) || (lock.ok && fs.existsSync(path.resolve(dir, lock.out)));
}
// What a merge into another branch leaves when Keelfleet ends in the middle of it: the branch would count as in use for ever.
function dropHalfMerges(p) {
  let l = []; try { l = fs.readdirSync(keelfleetDir(p)).filter((n) => /^merge-[0-9a-f]+$/.test(n)); } catch { /* no such folder */ }
  for (const n of l) { const at = path.join(keelfleetDir(p), n); if (fs.lstatSync(at).isDirectory() && fs.existsSync(path.join(at, '.git'))) G.dropWorktree(p.path, at); }
}
async function mergeElsewhere(p, target, branch, msg, onto, moved, made) {
  const tmp = path.join(keelfleetDir(p), `merge-${id()}`);
  const add = await G.tryGitAsync(p.path, ['worktree', 'add', '--quiet', tmp, target]);
  if (!add.ok) {
    fs.rmSync(tmp, { recursive: true, force: true });
    const busy = /already (checked out|used by worktree) at '([^']+)'/.exec(add.out);
    return { error: busy ? `${target} is checked out in ${busy[2]}. Merge it there, or pick another branch.` : `Couldn't prepare ${target} for the merge: ${add.out.slice(0, 300)}` };
  }
  try {
    if ((await G.tryGitAsync(tmp, ['rev-parse', 'HEAD'])).out !== onto) return moved;
    const before = await changesIn(tmp); const r = await G.tryGitAsync(tmp, ['merge', '--no-ff', '--no-edit', '-m', msg, branch]);
    if (!r.ok) return await notMerged(tmp, r, before, branch); // before the folder goes
    return await undoIfNotAsAsked(tmp, p, target, onto, branch, moved, made) || { ok: true };
  } finally {
    await G.dropWorktreeAsync(p.path, tmp);
  }
}
// Push a branch without ever waiting for a password or passphrase prompt nobody can see.
// S15: what a push gets to sign in with. Your other secrets stay here, unless the project's own hooks run, which may need them.
const SIGN_IN = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GITLAB_TOKEN'];
// A remote that is a folder on this computer: git starts its other half there, with that repository's settings and hooks. bin/receive-push
// is that half. An address is a folder when git says so: file://, or no colon before the first slash.
const isFolder = (url) => /^file:\/\//i.test(url) || !/^[^/]*:/.test(url);
const RECEIVE = [process.execPath, path.join(__dirname, '..', 'bin', 'receive-push')].map((x) => `'${x.replace(/'/g, "'\\''")}'`).join(' ');
async function pushBranch(dir, remote, branch, tip) {
  try { await G.ownPrograms(dir); } catch (e) { return { ok: false, out: e.message }; }
  const to = await G.tryGitAsync(dir, ['remote', 'get-url', '--push', '--all', remote]); const folders = (to.ok ? to.out.split('\n') : []).map(isFolder); const here = folders.includes(true);
  if (here && folders.includes(false) && !G.PROGRAMS) return { ok: false, out: `${remote} has several addresses, a folder on this computer and another place. Give each a remote of its own.` };
  const env = { ...(G.PROGRAMS ? process.env : scrub(process.env, SIGN_IN).env), GIT_TERMINAL_PROMPT: '0' };
  const run = (args, input = '') => new Promise((done) => { const c = execFile('git', [...G.SAFE, ...(safe ? [] : ['-c', 'protocol.file.allow=never']), '-C', dir, ...args], { encoding: 'utf8', env, timeout: args[0] === 'lfs' ? 15 * 60000 : 120000 }, (err, out, errOut) => done({ ok: !err, out: REMOTES.redact(`${out || ''}${errOut || ''}${err && err.killed ? `\ngit ${args[0]} took too long and was stopped.` : ''}`).trim() })); c.stdin.on('error', () => { /* it ended before it read this */ }); c.stdin.end(input); });
  if (!env.GIT_SSH_COMMAND) env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
  const safe = G.PROGRAMS ? [] : here ? [`--receive-pack=${RECEIVE}`] : null; // null: git isn't to push to a folder at all
  const large = await pushLarge(dir, remote, branch, tip, run); if (large) return large;
  const r = await run(['push', '--no-recurse-submodules', ...(safe || []), remote, `${tip}:refs/heads/${branch}`]);
  if (r.ok) G.tryGit(dir, ['branch', `--set-upstream-to=${remote}/${branch}`, branch]); // what push -u does, which needs a name and not a commit
  return r;
}
// git-lfs uploads its files from a hook, and hooks don't run: so it is asked directly, the way its own hook does. Without them the
// remote would have names of files nobody can get. → what went wrong, or null.
async function pushLarge(dir, remote, branch, tip, run) {
  if (G.PROGRAMS || !(await G.tryGitAsync(dir, ['grep', '-q', '-I', '-E', 'filter=lfs', tip, '--', ':(glob)**/.gitattributes'])).ok) return null;
  const url = (await G.tryGitAsync(dir, ['remote', 'get-url', '--push', remote])).out; const r = await run(['lfs', 'pre-push', remote, url], `refs/heads/${branch} ${tip} refs/heads/${branch} ${'0'.repeat(tip.length)}\n`);
  return r.ok ? null : { ok: false, out: `The large files (git-lfs) couldn't be uploaded, so nothing was pushed. ${r.out.slice(-400)}` };
}

function teamStage(x) {
  const st = plainStatus(x);
  return `${st.stage}${st.stage === 'working' || st.stage === 'idle' ? '' : `: ${st.text.slice(0, 100)}`}`;
}
function plainStatus(a) {
  const s = sessions.get(a.id);
  const pr = state.prompts.find((x) => x.agentId === a.id && x.status === 'open');
  const q = state.questions.find((x) => x.agentId === a.id && x.status === 'open');
  const review = state.tasks.find((t) => t.agentId === a.id && t.status === 'review');
  const doing = state.tasks.find((t) => t.agentId === a.id && t.status === 'doing');
  const c = changes.get(a.id);
  const touched = c && c.files.length ? ` · ${c.files.length} file${c.files.length > 1 ? 's' : ''} changed` : '';
  if (a.status === 'error') return { stage: 'error', text: `Couldn't start: ${a.lastError}` };
  if (a.paused) return { stage: 'stopped', text: `Paused by ${a.pausedBy || 'the team'}. It can't be assigned work until it is resumed${doing ? ` ("${doing.title}" waits)` : ''}` };
  if (a.switching) return { stage: 'working', text: `Moving to ${a.switching.label} when its current turn ends` };
  if (a.queued) return { stage: 'queued', text: 'Starting soon (agents start a few seconds apart)' };
  if (pr) return { stage: 'blocked', text: pr.kind === 'login' ? `Needs you to sign in again: ${pr.question}` : `Waiting for permission${pr.routedTo === 'human' ? '' : ` (${pr.approverName} is handling it)`}: "${pr.question}"` };
  if (q) return { stage: 'blocked', text: `Needs your answer: "${q.text}"` };
  if (review) return { stage: 'review', text: `Finished "${review.title}". Waiting for ${stageText(review)}${review.risk ? ` (${RISK.levelText(review.risk.level)})` : ''}${touched}` };
  if (!s) return { stage: 'stopped', text: doing ? `Paused on "${doing.title}". Resume to continue${touched}` : 'Stopped' };
  if (!s.ready) return { stage: 'queued', text: 'Starting up…' };
  if (a.limitHit) return { stage: 'blocked', text: `Near its usage limit. Switch engine to keep going (${a.limitHit.slice(0, 80)})` };
  if (isWorking(s, now(), a)) return { stage: 'working', text: doing ? `Working on "${doing.title}"${touched}` : `Working${touched}` };
  return { stage: 'idle', text: doing ? `Waiting on "${doing.title}"${touched}` : 'Ready for a task' };
}
function agentStatusLine(a, t = now()) {
  const s = sessions.get(a.id);
  const mine = state.tasks.filter((x) => x.agentId === a.id);
  const latest = (list) => list.sort((x, y) => (y.assignedAt || y.at || 0) - (x.assignedAt || x.at || 0))[0] || null;
  const review = latest(mine.filter((x) => x.status === 'review'));
  const d = ST.describe({
    error: a.status === 'error' ? a.lastError || 'unknown error' : null,
    paused: a.paused ? a.pausedBy || true : null,
    pausedAt: a.pausedAt,
    queued: a.queued,
    live: !!s,
    ready: !!(s && s.ready),
    screenBlock: !!(s && s.block),
    prompt: state.prompts.find((x) => x.agentId === a.id && x.status === 'open') || null,
    question: state.questions.find((x) => x.agentId === a.id && x.status === 'open') || null,
    limitHit: a.limitHit,
    doing: latest(mine.filter((x) => x.status === 'doing')),
    review,
    reviewWaitingFor: review ? stageText(review) : null,
    checkedBy: review && pendingChecks(review).length && (review.held || review.stage !== 'human') ? checkNames(pendingChecks(review)) : null,
    working: isWorking(s, t, a),
    activity: a.flag && s ? `${a.flag.text} ⚠` : s ? (s.chat ? s.activity : ST.readActivity(SC.screenText(s.screen))) : null,
    startedAt: s ? s.startedAt : null,
    lastOutputAt: s ? s.lastOutputAt : a.lastOutputAt,
  });
  const since = statusTracker.since(a.id, d, t);
  // Moves only when the agent's state, task or blocker changes (idle counts from its last output).
  a.lastActivityAt = since;
  return ST.statusLine(d, since, t, { live: !!s });
}
