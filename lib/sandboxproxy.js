// Sandbox mode's way out (S03): the sandbox reaches this proxy and nothing else, and the proxy connects only to the hosts on the
// agent's list. It passes encrypted traffic on without opening it. Each agent has a proxy of its own.
// So it decides which computer and port is reached, not which service answers there or what is said to it (KF-F09).
const http = require('http');
const net = require('net');
const dns = require('dns');
const os = require('os');
const fs = require('fs');
const { hostAllowed } = require('./sandbox');

// This computer and its network: a name on the list must not lead there.
const inside = (() => {
  const l = new net.BlockList(); for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) l.addSubnet(a, n, 'ipv4');
  for (const [a, n] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) l.addSubnet(a, n, 'ipv6'); return (ip) => { const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); return m ? l.check(m[1], 'ipv4') : net.isIP(ip) === 6 ? l.check(ip, 'ipv6') : l.check(ip, 'ipv4'); };
})();
// Also an address that the internet knows, when it is this computer's own. Asked each time: networks come and go.
function ownAddress(ip, interfaces = os.networkInterfaces) {
  const l = new net.BlockList(); for (const x of Object.values(interfaces() || {}).flat()) if (x && net.isIP(x.address)) l.addAddress(x.address, net.isIP(x.address) === 6 ? 'ipv6' : 'ipv4');
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); const at = (m ? m[1] : ip).split('%')[0]; return l.check(at, net.isIP(at) === 6 ? 'ipv6' : 'ipv4');
}
const listen = (srv, at) => new Promise((resolve, reject) => { srv.once('error', reject); const done = () => { srv.off('error', reject); resolve(); }; if (typeof at === 'string') srv.listen(at, done); else srv.listen(at, '127.0.0.1', done); });
const join = (a, b) => { const end = () => { a.destroy(); b.destroy(); }; for (const s of [a, b]) { s.on('error', end); s.on('close', end); } a.pipe(b); b.pipe(a); };

// at: a port (0: any free one) or the path of a socket. refused(host): told each time. lookup, connect, interfaces: for tests.
// The name is looked up once, every address it has is checked, and the connection goes to one of those, not to the name again.
async function openProxy({ hosts, at = 0, refused = () => {}, lookup = dns.lookup, connect = net.connect, interfaces = os.networkInterfaces }) {
  const open = new Set(); const srv = http.createServer((req, res) => { let h = ''; try { h = new URL(req.url).host; } catch { /* not an address */ } if (h) refused(h); res.writeHead(403, { 'content-type': 'text/plain' }); res.end('Keelfleet\'s sandbox passes on encrypted connections (https) to the project\'s hosts only.\n'); });
  srv.on('connection', (s) => { open.add(s); s.on('close', () => open.delete(s)); }); srv.on('clientError', (e, s) => s.destroy());
  srv.on('connect', (req, sock, head) => {
    sock.on('error', () => sock.destroy()); const m = /^([a-z0-9.-]+):(\d+)$/i.exec(req.url); const host = m ? m[1].toLowerCase().replace(/\.$/, '') : ''; const port = m ? Number(m[2]) : 0;
    const no = (code, why) => { sock.end(`HTTP/1.1 ${code}\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\n${why}\n`); };
    if (!m || !hostAllowed(hosts, host, port)) { refused(m ? `${host}:${port}` : req.url.slice(0, 100)); return no('403 Forbidden', `Keelfleet's sandbox doesn't let this agent reach ${host || 'that address'}.`); }
    lookup(host, { all: true }, (err, list) => {
      const ip = !err && (list.find((x) => x.family === 4) || list[0]); if (!ip) return no('502 Bad Gateway', `${host} was not found.`); if (list.some((x) => !net.isIP(x.address) || inside(x.address) || ownAddress(x.address, interfaces))) { refused(`${host}:${port}`); return no('403 Forbidden', `${host} leads to this computer or its network.`); }
      if (sock.destroyed) return; const up = connect(port, ip.address, () => { up.setTimeout(0); sock.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) up.write(head); join(sock, up); });
      up.setTimeout(20000, () => up.destroy(new Error('timeout'))); up.once('error', () => { if (!sock.destroyed) no('502 Bad Gateway', `${host} could not be reached.`); }); open.add(up); up.on('close', () => open.delete(up)); sock.on('close', () => up.destroy());
    });
  });
  await listen(srv, at); return { port: typeof at === 'string' ? null : srv.address().port, close: () => { srv.close(); for (const s of open) s.destroy(); } };
}
// A way through the wall of a network namespace (Linux): from a port or a socket to the other kind.
async function openBridge(from, to) {
  if (typeof from === 'string') fs.rmSync(from, { force: true }); const open = new Set();
  const srv = net.createServer((a) => { const b = net.connect(typeof to === 'string' ? { path: to } : { port: to, host: '127.0.0.1' }); for (const s of [a, b]) { open.add(s); s.on('close', () => open.delete(s)); } join(a, b); });
  await listen(srv, from); return { port: typeof from === 'string' ? null : srv.address().port, close: () => { srv.close(); for (const s of open) s.destroy(); } };
}
module.exports = { openProxy, openBridge, inside, ownAddress };
