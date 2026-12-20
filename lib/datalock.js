// One Keelfleet per data folder. A second one would stop the first one's programs and write over its state, so it has
// to find out before it reads or writes anything. The lock names a process and when that process started: a number alone
// can belong to another program by now, after a crash.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const PLAIN = require('./plainfile');

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
function startOf(pid) { try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().replace(/\s+/g, ' ') || null; } catch { return null; } }
// What isn't a lock of ours (a pipe, half a file, no start time) counts as a leftover.
const read = (f) => { try { const x = JSON.parse(PLAIN.read(f)); return Number.isInteger(x.pid) && x.pid > 1 && typeof x.start === 'string' ? x : null; } catch { return null; } };
// The same start? A clock that was set right meanwhile can move it by a second.
const same = (a, b) => a === b || Math.abs(Date.parse(`${a} UTC`) - Date.parse(`${b} UTC`)) <= 2000;

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// → { ok: true, release } or { ok: false, pid }
function take(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'server.lock'); const me = JSON.stringify({ pid: process.pid, start: startOf(process.pid) || 'unknown' });
  let took = false; // the place of one that is gone
  for (let i = 0; i < 20; i++) {
    const tmp = `${file}.${process.pid}`; // linked into place, so nobody ever reads half of it
    try { fs.writeFileSync(tmp, me, { mode: 0o600 }); fs.linkSync(tmp, file); } catch (e) {
      if (e.code !== 'EEXIST') { try { fs.writeFileSync(file, me, { mode: 0o600, flag: 'wx' }); } catch (e2) { if (e2.code !== 'EEXIST') return { ok: true, release() {}, warn: `Keelfleet can't write its lock file ${file} (${e2.code}), so it can't tell whether another one uses this data.` }; } } // no links here; or a folder nobody can write to
    } finally { fs.rmSync(tmp, { force: true }); }
    if (took) pause(300); // others may be taking over the same leftover right now: whoever is in the file afterwards has it
    const now = read(file); if (now && now.pid === process.pid) return { ok: true, release() { const x = read(file); if (x && x.pid === process.pid) fs.rmSync(file, { force: true }); } };
    if (now && alive(now.pid)) { const s = startOf(now.pid); if (!s || now.start === 'unknown' || same(s, now.start)) return { ok: false, pid: now.pid, file }; }
    // Left by one that is gone. Moved aside, not deleted: only one starter can move it, and it can still be put back when
    // it turns out to be the new lock of somebody who was faster.
    const aside = `${file}.old.${process.pid}`; took = true; try { fs.renameSync(file, aside); } catch { continue; }
    const got = read(aside); if (got && now && (got.pid !== now.pid || got.start !== now.start)) try { fs.linkSync(aside, file); } catch { /* there is a newer one */ }
    fs.rmSync(aside, { recursive: true, force: true });
  }
  return { ok: false, pid: null, file };
}
module.exports = { take };
