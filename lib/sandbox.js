// Sandbox mode (S03, docs/design-sandbox.md): what the operating system lets an agent touch, as plain data, and that data as a
// macOS profile or as arguments for Bubblewrap or a container. Pure: lib/server-launch.js makes the plan and starts programs.
//
// A plan: { places, files, ports, tmp, cwd }
//   places: [{ path, may }], may: 'none', 'read', 'write', or 'add' (macOS: git's objects, see MAC_RULE). A folder not named, nor inside one that is, can't be read. A place
//   inside another one counts more, wherever it is in the list. files: single files it may change too, that may not exist yet (macOS).
//   ports: the only ones it may connect to on this computer ('*': all). Nothing beyond this computer, except through the proxy.
const path = require('path');

const depth = (p) => (p === '/' ? 0 : p.split('/').length - 1);
const ordered = (places) => [...places].sort((a, b) => depth(a.path) - depth(b.path));
// Each path has one rule. Two things are decided here, for every platform: the deeper place wins (ordered, used by all three), and
// for the same path the stricter rule does (settle). plan.files are the one exception: they can be changed wherever they are.
const RANK = ['none', 'read', 'add', 'write'];
function settle(places) { const by = new Map(); for (const x of places) if (!by.has(x.path) || RANK.indexOf(x.may) < RANK.indexOf(by.get(x.path))) by.set(x.path, x.may); return [...by].map(([p, may]) => ({ path: p, may })); }
const parents = (list) => [...new Set(list.flatMap((p) => { const l = []; for (let d = path.dirname(p); ; d = path.dirname(d)) { l.push(d); if (d === path.dirname(d)) break; } return l; }))].sort();
// A path goes into a profile or an argument list: nothing that could end a string, or mean another folder.
const plain = (p) => typeof p === 'string' && path.isAbsolute(p) && !/[\x00-\x1f\x7f]/.test(p) && path.normalize(p) === p && (p === '/' || !p.endsWith('/'));
function check(plan) {
  const all = [...plan.places.map((x) => x.path), ...plan.files, plan.tmp, plan.cwd]; const bad = all.find((p) => !plain(p)); if (bad !== undefined) throw new Error(`The sandbox can't use this path: ${JSON.stringify(bad)}`);
  const odd = plan.places.find((x) => !RANK.includes(x.may)) || plan.places.find((x) => x.path === '/' && x.may !== 'none'); if (odd) throw new Error(`Not a place for the sandbox: ${JSON.stringify(odd)}`);
  for (const p of plan.ports) if (p !== '*' && !(Number.isInteger(p) && p > 0 && p < 65536)) throw new Error(`Not a port: ${p}`);
  const twice = plan.places.find((x, i) => plan.places.some((y, j) => j !== i && y.path === x.path && y.may !== x.may)); if (twice) throw new Error(`Two rules for ${twice.path}`);
  return plan;
}

// ---------- macOS ----------
const MAC_READ = ['/usr', '/bin', '/sbin', '/System', '/opt/homebrew', '/opt/local', '/private/etc', '/private/var/db/timezone', '/private/var/select', '/private/var/db/xcode_select_link', '/Library/Developer', '/Library/Frameworks', '/Library/Java', '/Applications/Xcode.app'];
const MAC_NONE = ['/opt/homebrew/var', '/opt/local/var', '/usr/local/var']; // data of your own services, such as databases
// Services an ordinary command-line program needs: user and group names, certificates, the log, file events. Not on this list, so
// refused: the Keychain, AppleScript events, opening apps, starting jobs, the pasteboard, the screen.
const MAC_SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.opendirectoryd.membership', 'com.apple.system.notification_center', 'com.apple.system.logger', 'com.apple.logd', 'com.apple.diagnosticd', 'com.apple.trustd', 'com.apple.trustd.agent', 'com.apple.FSEvents', 'com.apple.SystemConfiguration.configd', 'com.apple.cfprefsd.daemon', 'com.apple.cfprefsd.agent'];
const q = (x) => `"${String(x).replace(/[\\"]/g, '\\$&')}"`;
const WRITES = 'file-write* file-write-create file-write-times'; // the two by name because 'add' allows them by name
const MAC_RULE = {
  // Each operation by name: a broad (deny file* …) loses to (allow file-read* …) of the folder around it.
  none: (p) => [`(deny file-read* ${WRITES} file-test-existence file-map-executable file-ioctl (subpath ${q(p)}))`],
  // N13: git can add an object, but nobody can change, replace or delete one that is there. It writes under a temporary name first.
  add: (p) => [`(deny ${WRITES} (subpath ${q(p)}))`, `(allow file-read* file-test-existence file-map-executable file-write-create file-write-times (subpath ${q(p)}))`, `(allow ${WRITES} (require-all (subpath ${q(p)}) (regex #"/[0-9a-f][0-9a-f]/tmp_obj_[^/]*$")))`],
  read: (p) => [`(deny ${WRITES} (subpath ${q(p)}))`, `(allow file-read* file-test-existence file-map-executable (subpath ${q(p)}))`],
  write: (p) => [`(allow file-read* ${WRITES} file-test-existence file-map-executable file-ioctl (subpath ${q(p)}))`],
};
function macProfile(plan) {
  check(plan); const named = (l, f) => l.map((p) => `(${f} ${q(p)})`).join(' ');
  const places = ordered([...MAC_READ.map((p) => ({ path: p, may: 'read' })), ...MAC_NONE.map((p) => ({ path: p, may: 'none' })), ...plan.places]); // a later rule wins
  return ['(version 1)', '(deny default)', '(import "dyld-support.sb")',
    '(allow process-fork process-exec)', '(allow signal (target same-sandbox))', // About itself only. (target same-sandbox) also gives every program outside, with its command line and its environment: your secrets.
    '(deny process-info*)', '(allow process-info* (target self))', '(allow sysctl-read syscall* mach-bootstrap)', '(deny sysctl-read (sysctl-name-prefix "kern.proc"))',
    `(allow mach-lookup ${named(MAC_SERVICES, 'global-name')})`, '(allow ipc-posix-shm-read* (ipc-posix-name "apple.shm.notification_center") (ipc-posix-name-prefix "apple.cfprefs."))', '(allow ipc-posix-sem)',
    ...places.flatMap((x) => MAC_RULE[x.may](x.path)),
    ...around(places).map((p) => `(deny file-write-unlink (literal ${q(p)}))`),
    ...(plan.files.length ? [`(allow file-read* ${WRITES} file-test-existence ${named(plan.files, 'literal')})`] : []),
    // Looking up a path needs each folder above it: that it is there, not what is in it.
    `(allow file-read-metadata file-test-existence ${named([...parents([...places.filter((x) => x.may !== 'none').map((x) => x.path), ...plan.files]), '/tmp', '/var', '/etc'], 'literal')})`, '(allow file-read* (literal "/"))',
    '(allow pseudo-tty)', `(allow file-read* file-write* file-ioctl ${named(['/dev/null', '/dev/zero', '/dev/tty', '/dev/ptmx', '/dev/dtracehelper'], 'literal')})`, '(allow file-read* (literal "/dev/random") (literal "/dev/urandom") (subpath "/dev/fd"))',
    '(allow file-ioctl (regex #"^/dev/ttys[0-9]+$"))', // of the terminal it was given. Opening another one is refused
    // It may listen on any port, but connect only to those named, and use sockets in its own temporary folder.
    '(allow system-socket)', '(allow network-bind network-inbound (local ip "localhost:*"))', ...plan.ports.map((p) => `(allow network-outbound (remote ip "localhost:${p}"))`),
    `(allow network-bind network-inbound network-outbound (subpath ${q(plan.tmp)}))`].join('\n');
}

// ---------- Linux ----------
// Everything is absent until it is mounted. A later mount covers an earlier one.
const LINUX_READ = ['/usr', '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/etc', '/opt'];
// A mount can't be renamed, so each folder around a closed place is mounted too.
const held = (places) => [...places, ...around(places).filter((p) => !places.some((x) => x.path === p)).map((path) => ({ path, may: 'write' }))];
function bwrapArgs(plan, { exists = () => true, isDir = () => true } = {}) {
  check(plan); const mount = { none: (p) => (isDir(p) ? ['--tmpfs', p] : ['--ro-bind', '/dev/null', p]), read: (p) => ['--ro-bind', p, p], write: (p) => ['--bind', p, p] };
  return ['--unshare-all', '--die-with-parent', '--cap-drop', 'ALL', '--tmpfs', '/', '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    ...ordered([...LINUX_READ.map((p) => ({ path: p, may: 'read' })), ...held(plan.places)]).filter((x) => exists(x.path)).flatMap((x) => mount[x.may](x.path)), '--chdir', plan.cwd];
}
// A container of the image you chose, which must hold the agent's CLI and Node. names: the variables it gets.
function containerArgs(plan, { tool, image, uid, gid, tty = false, tag = '', names = [], exists = () => true, isDir = () => true }) {
  check(plan); const odd = plan.places.find((x) => x.path.includes(',')); if (odd) throw new Error(`A container can't mount a path with a comma in it: ${odd.path}`);
  const bind = (from, to, ro) => ['--mount', `type=bind,source=${from},target=${to}${ro ? ',readonly' : ''}`]; const mount = { none: (p) => (isDir(p) ? ['--tmpfs', p] : bind('/dev/null', p, true)), read: (p) => bind(p, p, true), write: (p) => bind(p, p) };
  return ['run', '--rm', '-i', ...(tty ? ['-t'] : []), '--init', ...(tag ? ['--name', tag] : []), '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', ...(tool === 'podman' ? ['--userns', 'keep-id'] : []), '--user', `${uid}:${gid}`, '--tmpfs', '/tmp',
    ...ordered(held(plan.places)).filter((x) => exists(x.path)).flatMap((x) => mount[x.may](x.path)), ...names.flatMap((n) => ['-e', n]), '--workdir', plan.cwd, image];
}

// ---------- hosts ----------
// What you typed as extra hosts → { hosts, ports } or { error }. "localhost:5432" is a port on this computer.
function parseHosts(x) {
  const list = [...new Set((Array.isArray(x) ? x : String(x || '').split(/[\s,]+/)).map((y) => String(y).trim().toLowerCase()).filter(Boolean))]; if (list.length > 40) return { error: 'At most 40 hosts.' };
  for (const h of list) {
    const m = /^(\*\.)?([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)(?::(\d{1,5}|\*))?$/.exec(h); const local = m && m[2] === 'localhost';
    if (!m || h.length > 200 || (local ? !m[3] || m[1] : !m[2].includes('.') || /^[\d.]+$/.test(m[2]) || m[3] === '*') || (m[3] && m[3] !== '*' && !(Number(m[3]) > 0 && Number(m[3]) < 65536))) return { error: `"${h.slice(0, 60)}" is not a host. Give names like registry.npmjs.org or *.example.com, or localhost:5432 for a port on this computer.` };
  }
  const local = list.filter((h) => h.startsWith('localhost:')); return { list, hosts: list.filter((h) => !local.includes(h)), ports: local.map((h) => (h.endsWith('*') ? '*' : Number(h.slice(10)))) };
}
// May this host and port be reached? Port 443, unless the list names another one.
const hostAllowed = (list, host, port) => list.some((h) => { const [name, p = '443'] = h.split(':'); return String(port) === p && (name.startsWith('*.') ? host.endsWith(name.slice(1)) && host.length > name.length - 1 : host === name); });

// A closed place inside an open one could be moved aside with the folder around it. These are the folders around them.
const around = (places) => [...new Set(places.filter((x) => x.may !== 'write').flatMap((x) => { const up = parents([x.path]).filter((d) => places.some((y) => y.may === 'write' && (d === y.path || d.startsWith(`${y.path}/`)))); return up; }))].sort();

module.exports = { macProfile, bwrapArgs, containerArgs, parseHosts, hostAllowed, check, ordered, settle, parents, MAC_SERVICES };
