// How a branch gets into another one. Keelfleet makes the merge commit first, without touching a folder; what is checked then
// (content, files in the way) is exactly what comes; and only then the branch moves forward to it, by one commit, or not at all.
// So no setting of git's can make the merge another one than the one that was looked at (N13, N15).
const fs = require('fs');
const path = require('path');
const G = require('./git');

// → { made } the commit, { conflict: [files] }, { error }, or { old: true } when this git (before 2.38) can't do it.
// sign: as you set it for your commits. Not when git makes the merge itself, and this one is only to compare.
async function make(dir, onto, tip, msg, sign = true) {
  const r = await G.tryGitRawAsync(dir, ['merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', onto, tip]); const [tree, ...files] = String((r.ok ? r.out : r.printed) || '').split('\0').filter(Boolean);
  if (!/^[0-9a-f]{40,64}$/.test(tree || '')) return /^usage: git merge-tree/.test(r.out.trim()) ? { old: true } : { error: r.out.trim().slice(0, 400) };
  if (!r.ok) return { conflict: files };
  const S = sign && (await G.tryGitAsync(dir, ['config', '--type=bool', '--get', 'commit.gpgsign'])).out === 'true' ? ['-S'] : [];
  const c = await G.tryGitAsync(dir, ['commit-tree', ...S, '-p', onto, '-p', tip, '-m', msg, tree]); return c.ok ? { made: c.out } : { error: c.out.slice(0, 400) };
}
// Why the branch `target` can't be moved here, or null: it is only another name for a branch, or git is in the middle of something with it.
async function taken(dir, target) {
  const other = await G.tryGitAsync(dir, ['symbolic-ref', '-q', `refs/heads/${target}`]); if (other.ok) return `${target} is another name for ${other.out.replace(/^refs\/heads\//, '')}. Pick that one.`;
  const r = await G.tryGitAsync(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir']); if (!r.ok) return r.out.slice(0, 300); let l = []; try { l = fs.readdirSync(path.join(r.out, 'worktrees')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const all = [r.out, ...l.map((n) => path.join(r.out, 'worktrees', n))]; for (const at of all) { let x = ''; try { x = fs.readFileSync(path.join(at, 'rebase-merge/update-refs'), 'utf8'); } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e; } if (x.split('\n').includes(`refs/heads/${target}`)) return `A git rebase that also moves ${target} isn't finished. Finish or stop it first.`; }
  for (const at of all) for (const f of ['rebase-merge/head-name', 'rebase-apply/head-name', 'BISECT_START']) {
    let name = ''; try { if (fs.statSync(path.join(at, f)).isFile()) name = fs.readFileSync(path.join(at, f), 'utf8').trim(); } catch (e) { if (!['ENOENT', 'ENOTDIR'].includes(e.code)) throw e; }
    if (name.replace(/^refs\/heads\//, '') === target) return `A ${f === 'BISECT_START' ? 'git bisect' : 'git rebase'} of ${target} isn't finished. Finish or stop it first.`;
  }
  return null;
}
// Where `target` is checked out, or null.
async function checkedOutAt(dir, target) {
  const r = await G.tryGitRawAsync(dir, ['worktree', 'list', '--porcelain', '-z']); if (!r.ok) throw new Error(r.out.trim().slice(0, 300));
  const x = r.out.split('\0\0').map((w) => w.split('\0')).find((w) => w.includes(`branch refs/heads/${target}`)); return x ? x[0].replace(/^worktree /, '') : null;
}
// In the folder that has `target` checked out: → { ok }, { moved } (it isn't at `onto` any more; nothing was changed), { stays } (nor could it be taken back), or { failed } with git's answer.
async function forward(dir, target, onto, made) {
  const at = async (x) => (await G.tryGitAsync(dir, ['rev-parse', '--verify', x])).out;
  const r = await G.tryGitAsync(dir, ['merge', '-q', '--ff-only', '--no-squash', '--no-overwrite-ignore', made]); const head = await at('HEAD');
  if (!r.ok) return !r.stopped && head !== onto ? { moved: true } : { failed: r };
  if (head === made && await at(G.refOf(target)) === made) return { ok: true };
  if (head === made && !(await G.tryGitAsync(dir, ['reset', '--keep', 'HEAD@{1}'])).ok) return { stays: true }; // you switched to another branch in that moment: it isn't for that one
  return { moved: true };
}
// Without a folder: only if the branch is still where it was.
async function move(dir, target, onto, made, msg) { return (await G.tryGitAsync(dir, ['update-ref', '--create-reflog', '-m', `merge: ${msg}`, `refs/heads/${target}`, made, onto])).ok; }
module.exports = { make, taken, checkedOutAt, forward, move };
