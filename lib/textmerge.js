// H6: saving shared memory or project lessons from the editor must not drop what agents added meanwhile.
// The editor sends the text it loaded (base) with your edit (mine). If the file still holds base, your
// edit is saved. If it only grew at the end since (crew remember, an approved lesson), your edit is saved
// with those new lines added after it. Anything else is a conflict: you see the current text and decide.
const crypto = require('crypto');

const hashOf = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');

// Returns { text } to write, or { conflict: true }.
function mergeEdit(base, current, mine) {
  base = String(base); current = String(current); mine = String(mine);
  if (current === base) return { text: mine };
  if (current === mine) return { text: mine };
  if (!current.startsWith(base)) return { conflict: true };
  let added = current.slice(base.length);
  if (!base.endsWith('\n') && added.startsWith('\n')) added = added.slice(1);
  if (!added.trim()) return { text: mine };
  if (mine.endsWith(added)) return { text: mine }; // you already have their lines
  return { text: `${mine}${mine && !mine.endsWith('\n') ? '\n' : ''}${added}` };
}

module.exports = { mergeEdit, hashOf };
