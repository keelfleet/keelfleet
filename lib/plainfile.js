// Files an agent can replace (its notes, the shared memory, the project log), read and written by Keelfleet, which has more
// rights than the agent. Only ordinary files count: a named pipe would stop the whole server until somebody wrote to it (N04),
// and a link, also a hard one or one among its folders, would have Keelfleet read or change a file elsewhere for the agent (N05).
const fs = require('fs');
const path = require('path');

const { O_RDONLY, O_WRONLY, O_APPEND, O_CREAT } = fs.constants;
const O_NONBLOCK = fs.constants.O_NONBLOCK || 0; const O_NOFOLLOW = fs.constants.O_NOFOLLOW || 0; // not on Windows
const refuse = (file) => Object.assign(new Error(`${file} isn't an ordinary file: it, or a folder it is in, is a link or a pipe. Keelfleet leaves it alone: delete that and try again.`), { code: 'KF_NOT_PLAIN' });

// Where a file or folder is below root (the project's folder, which may itself be a link), or null when it is elsewhere.
const below = (root, file) => { for (const r of [root, fs.realpathSync(root)]) { const rel = path.relative(path.resolve(r), path.resolve(file)); if (rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) return rel; } return null; };
// No link on the way from root to dir; what isn't there yet is fine.
function straight(root, dir) {
  let rel; try { rel = below(root, dir); } catch { return false; } if (!rel) return false; let at = fs.realpathSync(root);
  for (const x of rel.split(path.sep)) { at = path.join(at, x); try { if (!fs.lstatSync(at).isDirectory()) return false; } catch (e) { return e.code === 'ENOENT'; } }
  return true;
}
// root: no link may be on the way from there to the file. It is the opened file that is checked, so folders swapped for links
// meanwhile don't get past: macOS refuses to open through a link at all, and Linux says where an opened file really is.
const NO_LINKS = process.platform === 'darwin' ? 0x20000000 : 0; // O_NOFOLLOW_ANY
function open(file, flags, root, follow = false) {
  let at = file; if (root) { const rel = below(root, file); if (!rel) throw refuse(file); at = path.join(fs.realpathSync(root), rel); if (!straight(root, path.dirname(at)) && path.dirname(rel) !== '.') throw refuse(file); }
  let fd; try { fd = fs.openSync(at, flags | O_NONBLOCK | (follow ? 0 : root && NO_LINKS ? NO_LINKS : O_NOFOLLOW), 0o666); } catch (e) { throw ['ELOOP', 'EMLINK', 'ENXIO'].includes(e.code) ? refuse(file) : e; }
  const st = fs.fstatSync(fd); let ok = st.isFile() && !(root && st.nlink > 1);
  if (ok && root && process.platform === 'linux') { try { ok = fs.readlinkSync(`/proc/self/fd/${fd}`) === at; } catch { /* no /proc: what was checked above counts */ } }
  if (!ok) { fs.closeSync(fd); throw refuse(file); }
  return fd;
}
const using = (fd, work) => { try { return work(fd); } finally { fs.closeSync(fd); } };
// most: a larger file isn't read at all.
const read = (file, root, most = Infinity) => using(open(file, O_RDONLY, root), (fd) => { if (fs.fstatSync(fd).size > most) throw refuse(file); return fs.readFileSync(fd, 'utf8'); });
// The last part of a file, however long an agent made it.
const tail = (file, bytes, root) => using(open(file, O_RDONLY, root), (fd) => { const size = fs.fstatSync(fd).size; const b = Buffer.alloc(Math.min(size, bytes)); const n = fs.readSync(fd, b, 0, b.length, size - b.length); return b.toString('utf8', 0, n); });
// A file of the project itself, where a link is nothing unusual; only a pipe is refused.
const readLinked = (file) => using(open(file, O_RDONLY, null, true), (fd) => fs.readFileSync(fd, 'utf8'));
const write = (file, text, root) => using(open(file, O_WRONLY | O_CREAT, root), (fd) => { fs.ftruncateSync(fd); fs.writeFileSync(fd, text); });
const append = (file, text, root) => using(open(file, O_WRONLY | O_CREAT | O_APPEND, root), (fd) => { fs.writeFileSync(fd, text); });

// The pipes below a folder, to say what git waited for. It doesn't look at everything in a very large one.
function pipesIn(dir, most = 50000) {
  const queue = [dir]; const found = []; let left = most;
  while (queue.length && left > 0) {
    const d = queue.shift(); let l; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of l) { left--; const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '.git') queue.push(p); } else if (e.isFIFO()) found.push(p); }
  }
  return found;
}
// What reading would wait for, or never end: a pipe, or a device other than /dev/null. (A socket can't be opened; git's own file watcher has one.)
const waits = (st, file) => st.isFIFO() || (st.isCharacterDevice() && fs.realpathSync(file) !== '/dev/null');
// What in a git folder git would wait for, links followed as git follows them. What git wrote itself and is large (objects and the
// like) is left out, at the top only. null: there is too much in it to tell.
function pipesInRecords(at, most = 200000) {
  const large = new Set(['objects', 'lfs', 'modules'].map((n) => path.join(at, n))); const queue = [at, path.join(at, 'objects', 'info')]; const seen = new Set(); const found = []; let left = most;
  while (queue.length) {
    const d = queue.pop(); let l; try { l = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
    for (const e of l) {
      if (left-- <= 0) return null; const p = path.join(d, e.name); if (e.isFile() || large.has(p)) continue;
      let st = e; if (e.isSymbolicLink()) { try { st = fs.statSync(p); } catch { continue; } if (st.isDirectory()) { const real = fs.realpathSync(p); if (seen.has(real)) continue; seen.add(real); } }
      if (st.isDirectory()) queue.push(p); else if (waits(st, p)) found.push(p);
    }
  }
  return found;
}
module.exports = { straight, tail, read, readLinked, write, append, pipesIn, pipesInRecords, waits };
