// Where Keelfleet keeps secrets, and how agents find their own identity without being able to read
// anyone else's from the project folder.
// - Agent tokens live in <data>/agent-tokens.json (0600), never in state.json or a project folder.
// - An agent's identity (url, token, name) lives in <data>/identities/<hash of its worktree path>.json.
//   `crew` finds it by hashing the folders from its cwd upwards; nothing is written into the worktree.
// - The data folder and everything in it are private to your user (0700 folders, 0600 files).
// Used by server.js and bin/crew, so it must only need Node's built-ins.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// The identity file for a working folder (symlinks resolved, so every spelling finds the same file).
function identityFile(dataDir, dir) {
  const key = crypto.createHash('sha256').update(real(dir)).digest('hex').slice(0, 32);
  return path.join(dataDir, 'identities', `${key}.json`);
}

// Write a file only your user can read, atomically.
function writePrivate(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: FILE_MODE });
  fs.chmodSync(tmp, FILE_MODE); // the mode option is ignored when the file already exists
  fs.renameSync(tmp, file);
}

function writeIdentity(dataDir, dir, ident) { writePrivate(identityFile(dataDir, dir), JSON.stringify(ident)); }
function removeIdentity(dataDir, dir) { try { fs.rmSync(identityFile(dataDir, dir), { force: true }); } catch { /* gone */ } }

// The identity of the agent working in `startDir` or one of its parent folders, or null.
function findIdentity(dataDir, startDir, maxUp = 12) {
  let d = real(startDir);
  for (let i = 0; i < maxUp; i++) {
    const f = identityFile(dataDir, d);
    if (fs.existsSync(f)) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
    const up = path.dirname(d); if (up === d) break; d = up;
  }
  return null;
}

// The processes this one was started by, nearest first; null when the computer doesn't say. Linux tells it in /proc, also where there is no ps.
// The caller's PATH isn't used: a ps of its own could name anyone (N27).
function ancestors(pid = process.pid) {
  if (process.platform === 'linux') { try { const l = []; for (let p = pid; l.length < 100;) { p = Number(fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ').pop().split(' ')[1]); if (!(p > 1)) return l; l.push(p); } return l; } catch { /* no /proc: ps may know */ } }
  let out; try { out = require('child_process').execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', env: { PATH: '/bin:/usr/bin' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }); } catch { return null; }
  const up = new Map(out.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number))); const l = [];
  for (let p = up.get(pid); p > 1 && l.length < 100; p = up.get(p)) l.push(p);
  return l;
}
// W3: is the folder's identity really the caller's? Its token says so, or the agent's own process started this one (some
// CLIs reuse a shell environment from another session, so the environment alone may be wrong). Anyone else who only
// changed into the folder is refused, and so is everyone when the computer doesn't say who started whom (N27).
function isOwn(ident, env = process.env, up = ancestors) {
  if (!ident || (env.KEELFLEET_AGENT_TOKEN && sameToken(env.KEELFLEET_AGENT_TOKEN, ident.token))) return true;
  const list = ident.pid ? up() : null; return !!list && list.includes(ident.pid);
}

// Agent tokens: { agentId: token }.
function loadTokens(file) {
  try { const t = JSON.parse(fs.readFileSync(file, 'utf8')); return t && typeof t === 'object' && !Array.isArray(t) ? t : {}; } catch { return {}; }
}
function saveTokens(file, tokens) { writePrivate(file, JSON.stringify(tokens, null, 2)); }
const newToken = () => crypto.randomBytes(16).toString('hex');

// Make the data folder private: folders 0700, files 0600 (one level of subfolders, as Keelfleet uses).
function tightenModes(dataDir) {
  const fix = (p, mode) => { try { fs.chmodSync(p, mode); } catch { /* not ours or gone */ } };
  if (!fs.existsSync(dataDir)) return;
  fix(dataDir, DIR_MODE);
  for (const e of fs.readdirSync(dataDir, { withFileTypes: true })) {
    const p = path.join(dataDir, e.name);
    if (e.isDirectory()) {
      fix(p, DIR_MODE);
      for (const f of fs.readdirSync(p, { withFileTypes: true })) if (f.isFile()) fix(path.join(p, f.name), FILE_MODE);
    } else if (e.isFile()) fix(p, FILE_MODE);
  }
}

// Does a permission prompt touch Keelfleet's secrets? Then only the human may answer it.
function isSensitive(text, dataDir) {
  const s = String(text || '');
  const home = require('os').homedir();
  const dirs = [dataDir, real(dataDir)].filter(Boolean);
  if (dataDir && dataDir.startsWith(home + path.sep)) dirs.push(`~${dataDir.slice(home.length)}`);
  if (dirs.some((d) => s.includes(d))) return true;
  return /agent-tokens\.json|keelfleet-agent\.json|KEELFLEET_AGENT_TOKEN|KEELFLEET_TOKEN|\.keelfleet\/(?:token|state\.json|identities)\b/.test(s);
}

// L10: compare a given token with the real one in constant time (hashing first makes the lengths equal).
function sameToken(given, real) {
  if (typeof given !== 'string' || typeof real !== 'string' || !given || !real) return false;
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(given), h(real));
}

module.exports = { ancestors, isOwn, sameToken, identityFile, writeIdentity, removeIdentity, findIdentity, loadTokens, saveTokens, newToken, writePrivate, tightenModes, isSensitive, FILE_MODE, DIR_MODE };
