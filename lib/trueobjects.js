// N13: git names each file, folder and commit after its content, but doesn't check that when it reads one. Agents can write to the
// project's store of them, so another content could stand under a name somebody reviewed. Before a merge, everything it reads, and
// what it will make of it, is read once and its name worked out again.
const crypto = require('crypto');
const G = require('./git');

const ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/; const NONE = /^0+$/;
// Reads the output of git cat-file --batch as it comes, whatever its size, and calls bad(id, why) for each that isn't what its name says.
function reader(bad) {
  let head = Buffer.alloc(0); let left = -1; let hash = null; let id = ''; const algorithm = () => (id.length === 64 ? 'sha256' : 'sha1');
  return (data) => {
    for (let at = 0; at < data.length;) {
      if (left < 0) { // a line: <id> <type> <size>, or <id> missing
        const end = data.indexOf(10, at); if (end < 0) { head = Buffer.concat([head, data.subarray(at)]); return; }
        const line = Buffer.concat([head, data.subarray(at, end)]).toString('latin1'); head = Buffer.alloc(0); at = end + 1;
        const m = /^([0-9a-f]+) (\w+) (\d+)$/.exec(line); if (!m) { bad(line.split(' ')[0], 'missing'); continue; }
        id = m[1]; left = Number(m[3]); hash = crypto.createHash(algorithm()).update(`${m[2]} ${m[3]}\0`);
      }
      const part = data.subarray(at, at + left); hash.update(part); at += part.length; left -= part.length;
      if (left === 0 && at < data.length) { at++; left = -1; if (hash.digest('hex') !== id) bad(id, 'changed'); } // and the newline after it
    }
  };
}
// The first thing wrong with what a merge of `tip` into `onto` reads or makes, as a sentence, or null. made: the merge commit, when it is there.
async function falseObject(dir, onto, tip, made = null) {
  const run = async (...args) => { const r = await G.tryGitRawAsync(dir, args); if (!r.ok) throw new Error(r.out.trim().slice(0, 300)); return r.out; };
  const diff = async (a, b) => (await run('diff-tree', '-r', '-t', '--raw', '--no-abbrev', '--no-renames', a, b)).split('\n').filter((l) => l[0] === ':').flatMap((l) => { const [m1, m2, i1, i2] = l.slice(1).split(/\s/); return [m1 !== '160000' && i1, m2 !== '160000' && i2]; });
  const rules = async () => { const r = await G.tryGitRawAsync(dir, ['ls-tree', '-r', onto]); return r.ok ? [...r.out.matchAll(/^\d+ blob (\S+)\t(?:.*\/)?\.gitattributes"?$/gm)].map((m) => m[1]) : []; }; // they say how lines are merged, also when no side changed them
  try {
    const bases = (await run('merge-base', '--all', onto, tip).catch(() => '')).split('\n').filter(Boolean); const ends = [onto, tip, ...bases];
    const lists = await Promise.all([rules(), run('rev-list', '--objects', '--missing=print', tip, `^${onto}`).then((o) => o.split('\n').map((l) => l.split(' ')[0].replace(/^\?/, ''))), run('rev-parse', ...[...ends, ...(made ? [made] : [])].map((x) => `${x}^{tree}`)).then((o) => o.split('\n')), ...bases.flatMap((b) => [diff(b, tip), diff(b, onto)]), ...(made ? [diff(onto, made)] : [])]);
    const ids = [...new Set([...ends, made, ...lists.flat()])].filter((x) => ID.test(x || '') && !NONE.test(x));
    let wrong = null; const r = await G.tryGitRawAsync(dir, ['cat-file', '--batch'], { input: `${ids.join('\n')}\n`, read: reader((id, why) => { wrong = wrong || { id, why }; }), timeout: 60000 });
    if (!r.ok) throw new Error(r.out.trim().slice(0, 300));
    return wrong && `git's store has ${wrong.why === 'missing' ? `nothing under the name ${wrong.id}` : `a false entry: ${wrong.id.slice(0, 12)} doesn't hold what its name says, so it isn't what was reviewed`}. Run git fsck in the project folder to see all of them`;
  } catch (e) { return `Keelfleet couldn't check what git has stored: ${e.message}`; }
}
module.exports = { falseObject, reader };
