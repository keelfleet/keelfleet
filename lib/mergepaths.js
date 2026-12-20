// N15: git merge replaces a file it ignores without a word: your own .env, say, or a folder of yours where the branch has a file.
// So before a merge into your project folder: what it will put there that the branch doesn't have yet, and whether something of
// yours is in the way. Nothing is merged then; only you can move it.
const fs = require('fs');
const path = require('path');
const G = require('./git');

const fold = (s) => s.normalize('NFKC').toLowerCase(); // .keelfleet in another spelling is the same folder on a Mac
const same = (a, b) => { try { const x = fs.statSync(a); const y = fs.statSync(b); return x.ino === y.ino && x.dev === y.dev; } catch { return false; } };
// The first thing on the way to `rel` in dir that isn't an ordinary folder, or is `rel` itself; null when the place is free.
function standing(dir, rel) {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const at = parts.slice(0, i).join('/'); let st; try { st = fs.lstatSync(path.join(dir, at)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    if (i === parts.length || !st.isDirectory()) return { at, dir: st.isDirectory() };
  }
  return null;
}
// The first file at or below `at` that git doesn't keep, as it is on the disk. Not asked of git, which knows other spellings of A to Z only.
function notKept(dir, x, kept) {
  if (!x.dir) return kept(x.at) ? null : x.at;
  const todo = [x.at]; while (todo.length) { const d = todo.pop(); for (const e of fs.readdirSync(path.join(dir, d), { withFileTypes: true })) { const f = `${d}/${e.name}`; if (e.isDirectory()) todo.push(f); else if (!kept(f)) return f; } } return null;
}
// What is in the way in dir, which has `onto` checked out, of any of `next` (commits or trees), as a sentence, or null.
async function inTheWay(dir, onto, next) {
  const read = async (...args) => { const r = await G.tryGitRawAsync(dir, args); if (!r.ok) throw new Error(r.out.trim().slice(0, 300)); return r.out.split('\0').filter(Boolean); };
  const list = new Set(); const ours = path.join(dir, '.keelfleet'); const tops = new Map(); const isOurs = (f) => { const top = f.split('/')[0]; if (!tops.has(top)) tops.set(top, fold(top) === '.keelfleet' || same(path.join(dir, top), ours)); return tops.get(top); };
  for (const to of next) {
    const l = await read('diff-tree', '-r', '--raw', '-z', '--no-renames', onto, to);
    for (let i = 0; i + 1 < l.length; i += 2) {
      const [was, now, , , how] = l[i].split(' '); const f = l[i + 1];
      if (how !== 'D' && isOurs(f)) return `the branch has "${f}", and .keelfleet is Keelfleet's own folder. Ask for a commit that takes it off the branch (git rm --cached)`;
      if (how === 'A' || (how !== 'D' && was === ':160000' && now !== '160000')) list.add(f); // 160000: another repository in this one. A new version of it leaves its folder alone, a file in its place doesn't
    }
  }
  let tracked = null; let key = null; const seen = new Set();
  for (const f of list) {
    const x = standing(dir, f); if (!x || seen.has(x.at)) continue; seen.add(x.at);
    if (!tracked) { key = (await G.tryGitAsync(dir, ['config', '--type=bool', '--get', 'core.ignorecase'])).out === 'true' ? fold : (s) => s.normalize('NFC'); tracked = new Set((await read('ls-files', '-z')).map(key)); }
    const mine = notKept(dir, x, (y) => tracked.has(key(y))); if (mine) return `"${mine}" in ${dir} isn't in git, and the merge would replace it with the branch's "${f}". Move yours away, or ask for a commit that takes it off the branch`;
  }
  return null;
}
module.exports = { inTheWay };
