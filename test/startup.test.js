// L11 and M8: a warning when Keelfleet listens beyond this machine; errors answer with JSON. Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function start(env) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kf-start-'));
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, KEELFLEET_DATA: data, KEELFLEET_PORT: String(port), KEELFLEET_PROJECTS_DIR: path.join(data, 'p'), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  // A server that doesn't start fails the test at once, and leaves no timer that keeps this file running.
  const ready = new Promise((resolve, reject) => {
    const end = (f, v) => { clearTimeout(t); clearInterval(check); f(v); };
    const t = setTimeout(() => end(reject, new Error(`server did not start: ${out}`)), 15000);
    const check = setInterval(() => { if (/Keelfleet is running/.test(out)) end(() => setTimeout(resolve, 200)); }, 50);
    child.on('exit', (code) => end(reject, new Error(`server closed (${code}): ${out}`)));
  });
  ready.catch(() => {});
  return { child, data, port, ready, out: () => out };
}

test('L11: listening on every interface prints a warning and logs it', async () => {
  const s = await start({ KEELFLEET_HOST: '0.0.0.0', KEELFLEET_INSECURE_REMOTE: '1' });
  try {
    await s.ready;
    assert.match(s.out(), /listening on 0\.0\.0\.0.*plain HTTP/s);
    const token = fs.readFileSync(path.join(s.data, 'token'), 'utf8').trim();
    const st = await (await fetch(`http://127.0.0.1:${s.port}/api/state`, { headers: { 'x-keelfleet-token': token } })).json();
    assert.ok(st.events.some((e) => e.kind === 'error' && /plain HTTP/.test(e.text)));
  } finally { s.child.kill('SIGTERM'); }
});

test('S13: Keelfleet doesn\'t listen for other machines unless you say that plain HTTP is fine', async () => {
  const s = await start({ KEELFLEET_HOST: '0.0.0.0' });
  try { await assert.rejects(s.ready, /server closed \(1\)/); assert.match(s.out(), /doesn't listen on 0\.0\.0\.0.*ssh -L.*KEELFLEET_INSECURE_REMOTE=1/s); assert.doesNotMatch(s.out(), /token=/); } finally { s.child.kill('SIGTERM'); }
});

test('L11: the default (localhost only) prints no warning; M8: bad JSON gets a JSON error, not an HTML page', async () => {
  const s = await start({});
  try {
    await s.ready;
    assert.doesNotMatch(s.out(), /plain HTTP/);
    const token = fs.readFileSync(path.join(s.data, 'token'), 'utf8').trim();
    const r = await fetch(`http://127.0.0.1:${s.port}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-keelfleet-token': token }, body: '{not json' });
    assert.equal(r.status, 400);
    assert.match(r.headers.get('content-type'), /application\/json/);
    assert.ok((await r.json()).error);
  } finally { s.child.kill('SIGTERM'); }
});
