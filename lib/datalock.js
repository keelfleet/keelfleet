// One Keelfleet per data folder. A second one would stop the first one's programs and write over its state, so it has
// to find out before it reads or writes anything. The lock names a process and when that process started: a number alone
// can belong to another program by now, after a crash.
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const PLAIN = require('./plainfile');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function startOf(pid) { try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().replace(/\s+/g, ' ') || null; } catch { return null; } }
// The same start? A clock that was set right meanwhile can move it by a second.
const same = (a, b) => a === b || Math.abs(Date.parse(`${a} UTC`) - Date.parse(`${b} UTC`)) <= 2000;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
// What is in a lock file: { id, pid, start }, or null when there is none. id is another one for every lock ever taken. What isn't a
// lock of ours (a pipe, half a file, no start time) has only an id, and counts as a leftover.
function look(f) {
  for (let again = false; ; again = true) {
    try { const text = PLAIN.read(f); const x = JSON.parse(text); if (Number.isInteger(x.pid) && x.pid > 1 && typeof x.start === 'string') return { id: hash(text), pid: x.pid, start: x.start }; } catch (e) { if (e.code === 'ENOENT') return null; }
    if (again) break; pause(50); // where links don't work, it may be being written right now
  }
  try { const s = fs.lstatSync(f); return { id: hash(`${s.ino} ${s.mtimeMs}`) }; } catch { return null; }
}
const lives = (x) => { if (!x.pid || !alive(x.pid)) return false; const s = startOf(x.pid); return !s || x.start === 'unknown' || same(s, x.start); };

// Taking over the lock of one that is gone. Deleting or moving server.lock isn't safe: between looking and moving, somebody else can
// have put a new lock there. So a starter first makes server.lock.next-<id of the leftover>, which only one can. Whoever has it, and
// then still finds that same leftover in server.lock, is the only one who may replace it, and does so in one step. When it dies before
// that, its own lock is the leftover, and the next one makes the file named after that. These files are deleted only after server.lock
// was replaced: a starter that comes too late then sees that the leftover it looked at isn't there any more, and looks again.
// → { ok: true, release } or { ok: false, pid }
function take(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const nonce = crypto.randomBytes(8).toString('hex'); const file = path.join(dir, 'server.lock'); const tmp = `${file}.${process.pid}.${nonce}`;
  const text = JSON.stringify({ pid: process.pid, start: startOf(process.pid) || 'unknown', nonce }); const me = hash(text);
  const is = (f, id) => { const x = look(f); return !!x && x.id === id; }; const drop = (f) => { if (is(f, me)) fs.rmSync(f, { force: true }); };
  // True when f is now this process's lock, false when there is something already. Linked into place, so nobody reads half of it.
  const make = (f) => { try { fs.linkSync(tmp, f); return true; } catch (e) { if (e.code === 'EEXIST') return false; } try { fs.writeFileSync(f, text, { mode: 0o600, flag: 'wx' }); return true; } catch (e) { if (e.code === 'EEXIST') return false; throw e; } }; // no links here
  const sweep = () => { for (const n of fs.readdirSync(dir)) { const m = /^server\.lock\.(?:next-|(?:old\.)?(\d+)(?:\.|$))/.exec(n); if (m && (!m[1] || !alive(Number(m[1])))) fs.rmSync(path.join(dir, n), { recursive: true, force: true }); } };
  const mine = () => { try { sweep(); } catch { /* the next one does it */ } return { ok: true, release() { drop(file); } }; };
  try { fs.writeFileSync(tmp, text, { mode: 0o600 }); } catch { /* make() finds out */ }
  try {
    for (let i = 0; i < 20; i++) {
      try { if (make(file)) return mine(); } catch (e) { return { ok: true, release() {}, warn: `Keelfleet can't write its lock file ${file} (${e.code}), so it can't tell whether another one uses this data.` }; } // a folder nobody can write to
      const left = look(file); if (!left) continue;
      let at = left; let claim = null; // from the leftover to the last one that was taking it over
      while (at && !lives(at)) { const next = `${file}.next-${at.id}`; if (make(next)) { claim = next; break; } at = look(next); }
      if (!is(file, left.id)) { if (claim) drop(claim); continue; } // somebody has replaced it meanwhile
      if (!claim) { if (!at) continue; return { ok: false, pid: at.pid, file }; }
      try { fs.renameSync(tmp, file); } catch { // a folder can't be replaced in one step: then the first one to put a lock there has it
        const aside = `${file}.old.${process.pid}.${nonce}`; fs.renameSync(file, aside); const got = make(file); fs.rmSync(aside, { recursive: true, force: true });
        if (!got) { drop(claim); continue; }
      }
      if (is(file, me)) return mine();
    }
  } catch { /* it can't be taken over */ } finally { fs.rmSync(tmp, { force: true }); }
  return { ok: false, pid: null, file };
}
module.exports = { take };
