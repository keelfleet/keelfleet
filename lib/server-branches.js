// What each agent's branch has that the main branch doesn't, and the turns that keep git work in one project apart.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { inTurn, baseOf, isBranch, computeChanges, folderHead };
const fs = require('fs');
const G = require('./git');
const { P, state, teamOf, A, now, lookedAt, changes, turns, life, sessions } = require('./server-state');
const { branchOf } = require('./server-files');
const { checkFinished, checkCard } = require('./server-merge');

// C2: what an agent's work goes back to: the branch it started from, or, when that is gone or it started from none, what
// the project folder has checked out.
// These are asked while the server waits (G.now) or not (G.later), so they are written once, as lib/git.js does.
function* isBranch(p, b) { return !!b && b !== 'HEAD' && (yield* G.trimmed(p.path, ['rev-parse', '--verify', '--quiet', `${G.refOf(b)}^{commit}`])).ok; }
function* baseOf(p, a) { if (a && (yield* isBranch(p, a.baseBranch))) return a.baseBranch; const cur = yield* G.branchWork(p.path); return cur && cur !== 'HEAD' ? cur : (yield* G.trimmed(p.path, ['rev-parse', 'HEAD'])).out; }
// Asked of the project's own repository, when the agent's folder can't say. null: nobody can say, which is not "nothing".
// What its folder has checked out, by git's record of it when the folder is gone: work can be on another branch than its own.
function* folderHead(p, a) { const n = a.cwd && G.recordName(p.path, a.cwd); const r = n ? yield* G.trimmed(p.path, ['rev-parse', '--verify', '--quiet', `worktrees/${n}/HEAD^{commit}`]) : {}; return r.ok ? r.out : null; }
function* aheadOf(a) {
  const p = P(a.projectId); if (!p) return null; const ref = `refs/heads/${branchOf(a)}`;
  const base = G.refOf(yield* baseOf(p, a)); const at = yield* folderHead(p, a); const has = yield* isBranch(p, ref); if (!has && !at) { // renamed or deleted: nothing is left only when all it finished is in
    const done = [...new Set(state.tasks.filter((t) => t.agentId === a.id && t.commit).map((t) => t.commit))]; if (!(yield* G.trimmed(p.path, ['rev-parse', '--git-dir'])).ok) return null; if (!done.length) return a.hasRun ? null : 0;
    for (const c of done) if (!(yield* G.trimmed(p.path, ['merge-base', '--is-ancestor', c, base])).ok) return null;
    return 0;
  }
  const r = yield* G.trimmed(p.path, ['rev-list', '--count', ...[has && ref, at].filter(Boolean), '--not', base, '--']); return r.ok ? Number(r.out) || 0 : null;
}
// Its own branch counts too: its folder can have another one checked out when its work is asked for.
const changeArgs = (a) => { const base = G.refOf(a.baseBranch) || 'HEAD'; return [['status', '--porcelain', '-z'], ['diff', '--name-status', '-z', `${base}...HEAD`], ['rev-list', '--count', 'HEAD', `refs/heads/${branchOf(a)}`, '--not', base, '--']]; };
// What it finished somewhere else than on the team's branches, then left: the commits, and the branch, or the commit when it is on
// none (commits null: git can't say). One that a branch of the team had before was replaced there (amended, rebased), and so was one whose every change its own branch or main has.
const finished = (a) => [...new Set(state.tasks.filter((t) => t.agentId === a.id && ['done', 'review'].includes(t.status) && /^[0-9a-f]{40,64}$/.test(t.commit || '')).map((t) => t.commit))];
function* leftBehind(a) {
  const p = P(a.projectId); const done = finished(a); if (!p || !done.length) return null;
  const list = yield* G.trimmed(p.path, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']); if (!list.ok) return { commits: null };
  const heads = new Map(list.out.split('\n').filter(Boolean).map((l) => l.split(' '))); const own = heads.get(`refs/heads/${branchOf(a)}`);
  const base = heads.get(G.refOf(a.baseBranch)) || (yield* G.trimmed(p.path, ['rev-parse', 'HEAD'])).out; const known = [base, yield* folderHead(p, a), ...teamOf(p.id).filter((x) => x.isolate).map((x) => heads.get(`refs/heads/${branchOf(x)}`))].filter(Boolean);
  const r = yield* G.trimmed(p.path, ['rev-list', '--ignore-missing', ...done, '--not', ...known, '--']); if (!r.ok) return { commits: null }; const out = new Set(r.out.split('\n').filter(Boolean));
  const left = done.filter((x) => out.has(x)); if (!left.length) return null;
  const was = new Set(); for (const x of teamOf(p.id).filter((y) => y.isolate)) { const l = yield* G.trimmed(p.path, ['log', '-g', '--format=%H', `refs/heads/${branchOf(x)}`, '--']); if (l.ok) for (const h of l.out.split('\n')) was.add(h); }
  // What was changed while merging, like a conflict that was solved, is in no other commit.
  const mergedByHand = function* (c) {
    const m = yield* G.trimmed(p.path, ['rev-list', '--merges', c, '--not', ...known, '--']); if (!m.ok) return true;
    for (const h of m.out.split('\n').filter(Boolean)) { const d = yield* G.trimmed(p.path, ['diff-tree', '--cc', '--no-commit-id', h]); if (!d.ok || d.out) return true; }
    return false;
  };
  for (const c of left) {
    const on = yield* G.trimmed(p.path, ['for-each-ref', '--count=1', '--format=%(refname)', '--contains', c, 'refs/heads']); if (on.ok && !on.out && was.has(c)) continue;
    const has = function* (b) { const r2 = yield* G.trimmed(p.path, ['rev-list', '--no-merges', '--cherry-pick', '--right-only', `${b}...${c}`, '--']); return r2.ok && !r2.out.split('\n').some((h) => out.has(h)); }; if (((own && (yield* has(own))) || (yield* has(base))) && !(yield* mergedByHand(c))) continue;
    return { at: on.ok && on.out ? `branch ${on.out.replace(/^refs\/heads\//, '')}` : `commit ${c.slice(0, 12)}`, commits: out.size };
  }
  return null;
}
let looks = 0; const lastLook = new Map(); // agentId -> the newest look at its branch that was stored: a slow older one never replaces it
async function computeChanges(a) {
  if (!a.cwd || !a.isolate) return null; const n = ++looks; const there = fs.existsSync(a.cwd);
  const [st, committed, commits] = await Promise.all(changeArgs(a).map((args) => (there ? G.tryGitRawAsync(a.cwd, args) : { ok: false, out: '' })));
  const ahead = commits.ok && a.baseBranch !== 'HEAD' ? Number(commits.out) || 0 : await G.later(aheadOf(a));
  const away = await G.later(leftBehind(a));
  return A(a.id) ? storeChanges(a, n, st, committed, ahead, away) : null;
}
function storeChanges(a, n, st, committed, ahead, away) {
  const files = new Map();
  if (committed.ok) for (const x of G.nameRows(committed.out)) files.set(x.path, x.status);
  const dirty = st.ok ? G.statusRows(st.out) : []; for (const x of dirty) files.set(x.path, x.xy.trim()[0] || 'M');
  const c = { files: [...files].map(([p2, s]) => ({ path: p2, status: s })), commits: ahead === null || (away && away.commits === null) ? null : ahead + (away ? away.commits : 0), away: away ? away.at : undefined, uncommitted: st.ok ? dirty.length : null, at: now() };
  if (n < (lastLook.get(a.id) || 0)) return c; lastLook.set(a.id, n); lookedAt.set(a.id, now());
  const was = changes.get(a.id); if (was && JSON.stringify({ ...was, at: 0 }) === JSON.stringify({ ...c, at: 0 })) return was; // P5: looked again, nothing new to show
  changes.set(a.id, c);
  return c;
}
function inTurn(pid, fn) {
  const r = (turns.get(pid) || Promise.resolve()).then(() => { if (life.closing) throw Object.assign(new Error('Keelfleet is closing.'), { status: 503 }); return fn(); });
  const end = r.catch(() => {}).then(() => { if (turns.get(pid) === end) turns.delete(pid); }); turns.set(pid, end); return r;
}
// One project after another would wait for a slow repository, so each is looked at by itself (P04), and never twice at once.
const looking = new Set(); const REST_MS = Number(process.env.KEELFLEET_REST_MS || 30000);
async function look(pid) {
  if (looking.has(pid)) return; looking.add(pid); // P9: a stopped agent's branch changes by hand only, so it is looked at less often
  try {
    for (const a of state.agents.filter((x) => x.projectId === pid)) { const c = changes.get(a.id); if (sessions.has(a.id) || !c || (c.commits !== 0 && (now() - (lookedAt.get(a.id) || 0) > REST_MS || state.merges.some((m) => m.projectId === pid && m.status === 'open')))) await computeChanges(a); }
    const p = P(pid); if (p) { checkCard(p); checkFinished(p); }
  } catch { /* next round */ } finally { looking.delete(pid); }
}
setInterval(() => { if (!life.restoring) for (const pid of new Set([...state.projects.map((p) => p.id), ...state.agents.map((a) => a.projectId)])) look(pid); }, 5000);
