// Slices: one goal shared by several builders.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { idleCheck, slicesReady, parkSlice, criteriaOf, closeSlices, uncommitted, clashText, acceptGrowth, goalSize, integrate, growTeam };
const fs = require('fs');
const G = require('./git');
const { ROLES } = require('./roles');
const RISK = require('./risk');
const TEAMPLAN = require('./teamplan');
const EDIT = require('./agentedit');
const FLOW = require('./flow');
const SLICES = require('./slices');
const { P, state, A, teamOf, now, id, sessions, isWorking, ENGINES, life } = require('./server-state');
const { logEvent, pushState } = require('./server-push');
const { branchOf, appendNotes } = require('./server-files');
const { tellLater, tell } = require('./server-mail');
const { checkersOf, reach } = require('./server-start');
const { wakeCaptain } = require('./server-captain');
const { inTurn } = require('./server-branches');
const { topOf, startNext, compactStep } = require('./server-tasks');
const { names, checkNames, reviewBrief, pendingChecks, plainly, rejectTask, reviewedTo, passText } = require('./server-review');
const { moveAgent, createAgent } = require('./server-agents');
const { addComment } = require('./server-cards');

function goalSize(pid) { const top = topOf(pid); const x = (P(pid).teamPlans || []).filter((y) => y.status === 'accepted' && y.kind !== 'grow' && (!top || !y.taskId || y.taskId === top.id)).at(-1); return x ? x.size : null; }
function clashText(t) { const l = SLICES.clashes(t, state.tasks).map((c) => ({ id: c.task.id, title: c.task.title, agent: (A(c.task.agentId) || {}).name, files: c.files })); return l.length ? l : undefined; }
// What git has to say counts as something uncommitted: "unknown" must not pass for "nothing".
async function uncommitted(dir) { const r = await G.tryGitRawAsync(dir, ['status', '--porcelain', '-z']); return r.ok ? G.statusRows(r.out).map((x) => x.path) : [`git couldn't look: ${r.out.trim().slice(0, 300)}`]; }
// A finished slice waits for the others instead of being reviewed by itself. False: there is nothing to wait for.
function parkSlice(t, author, { slice }) {
  if (!SLICES.isSlice(t)) return false;
  const cap = RISK.captainOf(teamOf(t.projectId)); const group = SLICES.groupOf(state.tasks, t.projectId, t.parentId);
  if (!cap || !cap.isolate || (group.length < 2 && !t.integrationId) || !author.cwd || !fs.existsSync(author.cwd)) return false;
  if (slice && slice.change) t.files = names(slice.change).slice(0, 300); // not what a slice before this one left on the branch: only what came since it was begun
  // H8: QA tests it right away, next to the others who are still building.
  Object.assign(t, { status: 'review', stage: 'integrate', stageAt: now(), checks: null, held: false, checkers: checkersOf(teamOf(t.projectId).filter((x) => x.roleKey === 'qa' && x.id !== author.id)).slice(0, 1).map((x) => ({ id: x.id, name: x.name, at: now() })) });
  const out = SLICES.strays(t, t.files, group);
  if (out.length) {
    const text = `Changed outside its slice: ${out.slice(0, 8).map((x) => `${x.file}${x.owner ? ` (belongs to ${(A(x.owner.agentId) || {}).name})` : ''}`).join(', ')}${out.length > 8 ? ` and ${out.length - 8} more` : ''}.`;
    addComment(t, 'Keelfleet', 'Slices', text); logEvent('task', `"${t.title}": ${text}`, { projectId: t.projectId, taskId: t.id });
  }
  logEvent('task', `"${t.title}" is finished${t.checkers.length ? `: ${checkNames(t.checkers)} tests it now, while the others build` : ' and waits for the other slices'}`, { projectId: t.projectId, taskId: t.id });
  for (const c of t.checkers) { const x = A(c.id); reach(x, t, `Please test slice ${t.id} "${t.title}" by ${author.name}; the others are still building theirs. ${reviewBrief(t, x)} What ${author.name} says it did and tested: ${t.summary || 'nothing'}. ${criteriaOf(t)}Test this slice only, not the whole app. ${passText(t, '…', '…')}. A FAIL sends it straight back to ${author.name}.`, { task: t.id, stage: t.stage }); }
  slicesReady(t.projectId, t.parentId); startNext(author); pushState(); return true;
}
// I2: what a slice is tested against: what its task asked for.
function criteriaOf(t) { const d = String(t.detail || '').split('\nThis is one slice of a bigger task')[0].replace(/^This is one slice of a bigger task[\s\S]*/, '').trim(); return d ? `Test it against what it had to do: ${d.slice(0, 1500)}\n` : ''; }
// Every slice of the goal is finished: the Captain hears it once.
function slicesReady(pid, parentId) {
  const group = SLICES.groupOf(state.tasks, pid, parentId);
  if (!group.length || !group.every(SLICES.isParked) || !group.some((t) => t.stage === 'integrate') || group.some((t) => pendingChecks(t).length)) return;
  const sig = group.map((t) => `${t.id}:${t.commit}`).join(); const at = state.tasks.find((t) => t.id === parentId) || group[0]; if (at.slicesTold === sig) return; at.slicesTold = sig;
  const tested = group.some((t) => (t.checkers || []).some((c) => c.done === 'posted'));
  compactStep(pid); // J5: shortened before the integration, not after it
  wakeCaptain(pid, `All slices are finished${tested ? ' and tested' : ''}: ${SLICES.taskList(group)}. Run crew integrate to merge them into your branch. Don't read their code first.`, null, 'routine');
}
// `crew integrate`: the finished slices go into the Captain's branch, as one task that is tested and reviewed once.
function integrate(a, p, ok, fail) { return inTurn(p.id, () => integrateNow(a, p, ok, fail)); }
async function integrateNow(a, p, ok, fail) {
  if (a.level !== 'manager') return fail(403, 'Only the Captain integrates the slices.');
  const waiting = state.tasks.filter((t) => t.projectId === p.id && SLICES.isParked(t)); const top = topOf(p.id);
  const parentId = waiting.some((t) => (t.parentId || null) === ((top && top.id) || null)) ? top && top.id : (waiting[0] || {}).parentId;
  const group = SLICES.groupOf(state.tasks, p.id, parentId); const todo = group.filter((t) => !SLICES.isParked(t));
  if (!waiting.length) return fail(409, 'No finished slices to integrate. A slice is a task given with --files.');
  if (todo.length) return fail(409, `Not finished yet: ${SLICES.taskList(todo)}. End your turn: you are told when they are, or cancel what you don't need.`);
  const testing = group.filter((t) => t.stage === 'integrate' && pendingChecks(t).length); if (testing.length) return fail(409, `${checkNames(pendingChecks(testing[0]))} is still testing ${SLICES.taskList(testing)}. End your turn: you are told when the slices are ready.`);
  const dir = a.cwd; const mine = branchOf(a);
  if (!a.isolate || !dir || !fs.existsSync(dir)) return fail(409, 'You have no branch of your own to integrate into.');
  if (await G.later(G.branchWork(dir)) !== mine) return fail(409, `Your folder is on another branch. Run git switch ${mine} first.`);
  const dirty = await uncommitted(dir); if (dirty.length) return fail(409, `Your folder has uncommitted changes (${dirty.slice(0, 5).join(', ')}). Commit or undo them first.`);
  const at = new Map(group.map((t) => [t.id, t.commit])); const has = async (t) => (await G.tryGitAsync(dir, ['merge-base', '--is-ancestor', at.get(t.id), 'HEAD'])).ok;
  // A slice that fixed a conflict brings the other one along, so what doesn't merge yet is tried again after the rest.
  let left = []; for (const t of group) if (!(await has(t))) left.push(t); const inNow = []; const clash = new Map();
  for (let moved = true; left.length && moved;) {
    moved = false;
    for (const t of [...left]) {
      if (life.closing) return fail(409, 'Keelfleet is closing. Run crew integrate again after its next start: what is merged stays.');
      const r = await has(t) ? { ok: true } : await G.tryGitAsync(dir, ['merge', '--no-ff', '--no-edit', '-m', `Integrate ${t.title} (${(A(t.agentId) || {}).name || 'a teammate'})`, at.get(t.id)]);
      if (r.ok) { left = left.filter((x) => x !== t); clash.delete(t.id); inNow.push(t); moved = true; continue; }
      clash.set(t.id, { files: (await G.tryGitAsync(dir, ['diff', '--name-only', '--diff-filter=U'])).out.split('\n').filter(Boolean), why: r.out }); await G.tryGitAsync(dir, ['merge', '--abort']);
    }
  }
  const called = new Map(); if (left.length) for (const x of group.map((t) => A(t.agentId)).filter(Boolean)) called.set(x.id, await plainly(p, branchOf(x)));
  // Somebody else went on meanwhile: a slice was sent back, finished again or added. What is merged stays; the rest comes with the next try.
  const latest = SLICES.groupOf(state.tasks, p.id, parentId); const other = [...new Set([...group, ...latest])].filter((t) => !latest.includes(t) || !at.has(t.id) || !SLICES.isParked(t) || t.commit !== at.get(t.id));
  if (!A(a.id) || other.length) return fail(409, `${SLICES.taskList(other)} changed while the slices were merged, so this isn't finished. End your turn: you are told when to run crew integrate again.`);
  if (left.length) {
    const merged = group.filter((t) => !left.includes(t)).map((t) => ({ task: t, files: t.files || [] })); const lines = []; const sent = new Set();
    for (const t of left) {
      const { files, why } = clash.get(t.id); if (!files.length) return fail(409, `"${t.title}" couldn't be merged: ${String(why).slice(0, 300)}`); // not a conflict: git itself refused
      const { back, against } = SLICES.conflictOwner(t, files, merged); const who = A(back.agentId); const from = against.length ? against : merged.map((m) => m.task);
      lines.push(`"${t.title}" conflicts in ${files.join(', ')}${from.length ? ` with ${from.map((x) => `"${x.title}"`).join(', ')}` : ''}: sent back to ${who ? who.name : 'nobody (its owner is gone)'}`);
      if (sent.has(back.id)) continue; sent.add(back.id);
      rejectTask(back, 'Keelfleet', `merge conflict in ${files.join(', ')}${from.length ? ` with ${from.map((x) => `${(A(x.agentId) || {}).name}'s slice "${x.title}"`).join(' and ')}. Run git merge ${from.map((x) => (A(x.agentId) ? called.get(x.agentId) || branchOf(A(x.agentId)) : x.commit)).join(' ')}, keep what both need, commit and test` : ''}`, { conflict: true });
    }
    logEvent('merge', `Integration stopped by a conflict. ${lines.join('; ')}`, { projectId: p.id, agentId: a.id }); pushState();
    return fail(409, `Merge conflict. ${lines.join('. ')}. ${merged.length ? `The other ${merged.length === 1 ? 'slice is' : 'slices are'} in your branch. ` : ''}Nothing for you to fix: end your turn; you are told when to run crew integrate again.`);
  }
  let t = state.tasks.find((x) => x.integration && x.projectId === p.id && (x.parentId || null) === (parentId || null) && ['doing', 'blocked', 'review'].includes(x.status));
  if (!t) { t = { id: id(), projectId: p.id, title: `Integrate ${top ? `"${top.title}"` : 'the slices'}`.slice(0, 200), detail: '', agentId: a.id, createdBy: a.name, createdAt: now(), comments: [], approvals: [], parentId, integration: true }; state.tasks.push(t); }
  Object.assign(t, { status: 'doing', stage: null, held: false, checkers: [], risk: null, route: null, reviewerId: null, assignedAt: now(), builtBy: [...new Set([...(t.builtBy || []), ...group.map((x) => x.agentId)])], detail: `Slices: ${group.map((x) => `"${x.title}" (${(A(x.agentId) || {}).name})`).join(', ')}` });
  const qa = checkersOf(teamOf(p.id).filter((x) => x.roleKey === 'qa' && x.id !== a.id))[0]; // J5: then the Captain needn't test it too
  for (const x of group) Object.assign(x, { stage: 'integrated', stageAt: now(), integrationId: t.id });
  logEvent('merge', `${a.name} integrated ${group.length} slices: ${group.map((x) => `"${x.title}"`).join(', ')}`, { projectId: p.id, taskId: t.id, agentId: a.id }); pushState();
  return ok(`Merged ${group.length} slices into ${mine}, with no conflicts${inNow.length < group.length ? ` (${group.length - inNow.length} were there already)` : ''}. ${qa ? `Nothing to read or run here: ${qa.name} runs all the tests on the whole next. Run crew done --task ${t.id} "<what was built, from the slices' summaries>" now, and end your turn.` : `Run the project's tests here, once, and don't read the code again. They pass: crew done --task ${t.id} "<what was built; the test command and its result>" sends all of it to review, once. They fail: crew reject <slice id> "<what to fix>" for the slice at fault.`} Slices: ${SLICES.taskList(group)}.`);
}
// The integrated whole was approved: so are its slices.
function closeSlices(t, by) {
  for (const x of state.tasks) if (x.integrationId === t.id && SLICES.isParked(x)) {
    Object.assign(x, { status: 'done', stage: null, doneAt: now(), approvedBy: by }); const a = A(x.agentId);
    if (a) { reviewedTo(a, x); appendNotes(P(a.projectId), a, `Approved by ${by}: ${x.title}`); startNext(a); }
  }
}
// G3: the Captain hears once that somebody has nothing to do while work remains; after that it is the Captain's choice.
// G4: and once for each goal that work waits with nobody free for it.
function idleCheck(pid) {
  const p = P(pid); const top = p && topOf(pid); if (!top || top.status !== 'doing' || goalSize(pid) === 'small' || (p.teamPlans || []).some((x) => x.status === 'open')) return;
  const cap = A(top.agentId); const s = cap && sessions.get(cap.id); if (!s || cap.paused || isWorking(s, now(), cap) || s.outbox.length) return; // at the end of the Captain's turn
  const tasks = state.tasks.filter((t) => t.projectId === pid); const left = tasks.filter((t) => !t.top && !t.integration && ['todo', 'doing', 'blocked'].includes(t.status)); if (!left.length) return;
  const busy = (a) => a.queued || a.switching || a.freshFor || isWorking(sessions.get(a.id), now(), a) || tasks.some((t) => pendingChecks(t).some((c) => c.id === a.id) || (t.status === 'review' && t.stage === 'reviewer' && t.reviewerId === a.id));
  const idle = SLICES.idleTeam(teamOf(pid), tasks, { busy }); const fresh = idle.filter((a) => !a.idleTold);
  if (fresh.length) {
    for (const a of fresh) a.idleTold = true;
    logEvent('captain', `${fresh.map((a) => a.name).join(', ')} ${fresh.length === 1 ? 'has' : 'have'} no task while work remains: ${cap.name} was told`, { projectId: pid });
    const text = `${fresh.map((a) => `${a.name} (${ROLES[a.roleKey].label})`).join(', ')} ${fresh.length === 1 ? 'has' : 'have'} no task, while ${left.length === 1 ? 'this is' : 'these are'} open: ${SLICES.taskList(left)}. Give ${fresh.length === 1 ? 'it' : 'them'} a waiting task, or split off a part with clear files (crew task add … --files). If neither makes sense, leave ${fresh.length === 1 ? 'it' : 'them'} idle: end your turn. You won't be asked about this again.`;
    // T8: a turn of the Captain's is only worth it when there is something to hand out; otherwise it reads this with its next message.
    if (left.some((t) => t.status === 'todo')) wakeCaptain(pid, text); else tellLater(cap, `News: ${text}`);
  }
  const waiting = left.filter((t) => t.status === 'todo' && t.waitsFor !== 'limit' && (t.queuedAt || !t.agentId));
  if (waiting.length && !idle.some(SLICES.canBuild) && top.growTold !== true && SLICES.building(tasks, A).length < SLICES.limitOf(p.policy)) {
    top.growTold = true;
    wakeCaptain(pid, `${waiting.length === 1 ? 'A task waits' : `${waiting.length} tasks wait`} and nobody suitable is free: ${SLICES.taskList(waiting)}. If it is worth the cost, propose one more builder with crew grow "<name>" --why "<what it would build>"; otherwise let ${waiting.length === 1 ? 'it' : 'them'} wait. You won't be asked about this again.`);
  }
}
// `crew grow`: one more builder, through Needs you. An idle shared teammate of another project comes before a new one.
function growTeam(a, p, b, text, ok, fail) {
  if (a.level !== 'manager') return fail(403, 'Only the Captain proposes a new teammate.');
  const why = String(b.why || '').trim(); if (!why || b.why === true) return fail(400, 'usage: crew grow ["<name>"] --why "<what it would build>" [--role developer]');
  const roleKey = b.role === undefined ? 'developer' : String(b.role); if (!ROLES[roleKey] || roleKey === 'manager') return fail(400, `--role is one of: ${Object.keys(ROLES).filter((k) => k !== 'manager').join(', ')}.`);
  const tasks = state.tasks.filter((t) => t.projectId === p.id); const left = tasks.filter((t) => !t.top && !t.integration && ['todo', 'doing', 'blocked'].includes(t.status));
  if (!left.length && !topOf(p.id)) return fail(409, 'No work is open, so nobody else is needed.');
  if ((p.teamPlans || []).some((x) => x.status === 'open')) return fail(409, 'A proposal is already waiting for the human.');
  const free = SLICES.freeTeam(teamOf(p.id), tasks, { busy: (x) => isWorking(sessions.get(x.id), now(), x) }).filter((x) => x.roleKey === roleKey || (roleKey === 'developer' && SLICES.canBuild(x)));
  if (free.length) return fail(409, `${free.map((x) => x.name).join(', ')} ${free.length === 1 ? 'is' : 'are'} free. Give the work to ${free.length === 1 ? 'it' : 'them'} first.`);
  const limit = SLICES.limitOf(p.policy); if (roleKey === 'developer' && SLICES.building(tasks, A).length >= limit) return fail(409, `${limit} already build at once, the most your human allows, so another builder would wait.`);
  const shared = state.agents.find((x) => x.projectId !== p.id && borrowable(x, roleKey) && !teamOf(p.id).some((y) => y.name.toLowerCase() === x.name.toLowerCase()));
  const names = new Set(teamOf(p.id).map((x) => x.name.toLowerCase())); const base = (text || (roleKey === 'developer' ? 'Builder' : ROLES[roleKey].label)).slice(0, 60); let name = base; for (let k = 2; names.has(name.toLowerCase()); k++) name = `${base.replace(/ \d+$/, '')} ${k}`;
  const badName = EDIT.nameError(name, teamOf(p.id)); if (badName) return fail(400, badName);
  const role = shared ? { name: shared.name, roleKey: shared.roleKey, have: false, from: { agentId: shared.id, project: P(shared.projectId).name } } : { name, roleKey, have: false };
  const est = TEAMPLAN.estimateText(TEAMPLAN.estimate([role], 'small', state.projects.flatMap((x) => (x.usage && x.usage.rows) || []), { priced: ['claude', 'opencode'].includes((shared || a).engine), captain: false }));
  const x = { id: id(), kind: 'grow', at: now(), by: a.id, byName: a.name, size: 'small', plan: why.slice(0, 2000), roles: [role], estimate: est, status: 'open', taskId: (topOf(p.id) || {}).id };
  p.teamPlans = [...(p.teamPlans || []), x].slice(-20);
  logEvent('plan', `${a.name} proposes ${shared ? `bringing ${shared.name} over from "${role.from.project}"` : `adding ${name}`} (${est}): ${why.slice(0, 160)}`, { projectId: p.id, agentId: a.id }); pushState();
  return ok(`Sent to the human: ${shared ? `${shared.name}, an idle shared teammate from "${role.from.project}"` : `${name}, a new ${ROLES[roleKey].label.toLowerCase()}`}, ${est}. End your turn; you are told when they answer. Nobody joins before that.`);
}
const borrowable = (x, roleKey) => !!x && x.shared && x.roleKey === roleKey && x.level !== 'manager' && !x.paused && !x.limitHit && !x.queued && x.engine !== 'custom' && !state.tasks.some((t) => t.agentId === x.id && FLOW.isOpen(t)) && !isWorking(sessions.get(x.id), now(), x);
function acceptGrowth(p, x, cap, res) {
  const r = x.roles[0]; let a;
  if (teamOf(p.id).some((y) => y.name.toLowerCase() === r.name.toLowerCase())) return res.status(409).json({ error: `There is already a teammate called ${r.name}.` });
  if (r.from) {
    a = A(r.from.agentId); if (!borrowable(a, r.roleKey)) return res.status(409).json({ error: `${r.name} is busy now, or no longer shared. Send this back, and the Captain can propose someone else.` });
    const err = moveAgent(a, p, 'You', { start: false }); if (err) return res.status(409).json({ error: err });
  } else a = createAgent(p, { name: r.name, roleKey: r.roleKey, engine: cap && cap.engine !== 'custom' && ENGINES[cap.engine] ? cap.engine : 'claude', mode: cap && cap.mode === 'terminal' ? 'terminal' : undefined });
  Object.assign(x, { status: 'accepted', decidedAt: now() }); logEvent('plan', `You accepted ${r.name} joining`, { projectId: p.id, agentId: a.id });
  if (cap) tell(cap, `The human accepted: ${r.name} (${ROLES[a.roleKey].label}) has joined. Give it its work with crew task add "<title>" --to ${r.name.includes(' ') ? `"${r.name}"` : r.name}. It starts when it gets a task.`);
  pushState(); return res.json({ ok: true, added: [a.id] });
}
