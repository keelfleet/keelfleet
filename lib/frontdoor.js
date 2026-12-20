// What every request passes before a route sees it: where it came from, what the browser may do with the answer, and
// the access token. Deny by default: everything under /api needs the token, however the path is written.
const net = require('net');
const path = require('path');

// "localhost:4777" → "localhost"; "[::1]:4777" → "::1"
const hostOf = (h) => { const m = /^(?:\[([^\]]+)\]|([^:]*))(?::\d+)?$/.exec(String(h || '').trim().toLowerCase()); return m ? m[1] || m[2] : ''; };
// Another site can point its own name at 127.0.0.1 (DNS rebinding) and then counts as the same site. So a request must
// name this computer, by an address or a name you gave. An address can't be rebound.
function hostAllowed(header, extra = []) { const h = hostOf(header); return !!h && (h === 'localhost' || net.isIP(h) > 0 || extra.includes(h)); }
// A page of another site may not act here. No Origin header: not a page (curl, crew).
function originAllowed(origin, host) { if (origin === undefined) return true; try { return new URL(origin).host.toLowerCase() === String(host || '').toLowerCase(); } catch { return false; } }
const names = (...l) => l.flatMap((x) => String(x || '').split(/[\s,]+/)).map((x) => hostOf(x)).filter(Boolean);

const HEADERS = {
  'X-Frame-Options': 'DENY', // a page in another tab can't lay this one under your mouse
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};
// Anything that could be read as a path under /api: any case, doubled or encoded slashes, dots.
function underApi(p) {
  let x = String(p); try { x = decodeURIComponent(x); } catch { return true; } // unreadable: not let through without the token
  return /^\/api(?![a-z0-9_-])/i.test(path.posix.normalize(`/${x.replace(/[\\/]+/g, '/')}`));
}
// ok(req): does it carry the token? open: paths under /api with a check of their own.
function install(app, { ok, hosts = [], open = ['/api/crew'] }) {
  app.disable('x-powered-by');
  app.enable('case sensitive routing'); app.enable('strict routing'); // one spelling per route; the guard below still covers every spelling (W1)
  app.use((req, res, next) => {
    res.set(HEADERS); if (underApi(req.path)) res.set('Cache-Control', 'no-store'); // S13
    if (!hostAllowed(req.headers.host, hosts)) return res.status(403).json({ error: 'Keelfleet doesn\'t know this address. Open it as localhost, or name the host in KEELFLEET_ALLOWED_HOSTS.' });
    if (!['GET', 'HEAD'].includes(req.method) && !originAllowed(req.headers.origin, req.headers.host)) return res.status(403).json({ error: 'This request came from another site.' });
    next();
  });
  // Not mounted on '/api': then Express's routing options would decide what it covers. It looks at the path by itself.
  app.use((req, res, next) => (!underApi(req.path) || open.includes(req.path) || ok(req) ? next() : res.status(401).json({ error: 'bad token' })));
}
const wsAllowed = (req, hosts = []) => hostAllowed(req.headers.host, hosts) && originAllowed(req.headers.origin, req.headers.host);
// S13: the WebSocket's key comes as a subprotocol, "key.<key>": a page can set no header there, and an address ends up in logs.
const wsKey = (req) => { const l = String(req.headers['sec-websocket-protocol'] || '').split(',').map((x) => x.trim()); const k = l.find((x) => x.startsWith('key.')); return k ? k.slice(4) : ''; };
module.exports = { wsKey, install, underApi, wsAllowed, hostAllowed, originAllowed, names, HEADERS };
