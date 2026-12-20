// H2: a corrupt state.json is kept and recovered from a backup, never wiped (lib/persist.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const PS = require('../lib/persist');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kf-persist-'));
const dir = (n) => { const d = path.join(base, n); fs.mkdirSync(d, { recursive: true }); return d; };
const MIN = 60 * 1000;

test('a missing file starts empty, a good file loads', () => {
  const d = dir('ok');
  assert.deepEqual(PS.loadState(path.join(d, 'state.json'), path.join(d, 'backups')), { state: null, recovered: null });
  fs.writeFileSync(path.join(d, 'state.json'), JSON.stringify({ projects: [{ id: 'p' }] }));
  assert.deepEqual(PS.loadState(path.join(d, 'state.json'), path.join(d, 'backups')).state, { projects: [{ id: 'p' }] });
});

test('a corrupt file is kept aside and the newest good backup is restored', () => {
  const d = dir('restore'); const file = path.join(d, 'state.json'); const bk = path.join(d, 'backups');
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  fs.writeFileSync(file, JSON.stringify({ v: 1 }));
  assert.ok(PS.backupState(file, bk, { t: t0 }));
  fs.writeFileSync(file, JSON.stringify({ v: 2 }));
  assert.ok(PS.backupState(file, bk, { t: t0 + 11 * MIN }));
  // The newest backup is itself damaged, so the one before it is used.
  fs.writeFileSync(file, JSON.stringify({ v: 3 }));
  const newest = PS.backupState(file, bk, { t: t0 + 22 * MIN });
  fs.writeFileSync(newest, '{"v": 3, trunc');
  fs.writeFileSync(file, '{"projects": [ {"id": "p1"'); // a half-written file
  const r = PS.loadState(file, bk, t0 + 30 * MIN);
  assert.deepEqual(r.state, { v: 2 });
  assert.ok(!fs.existsSync(file), 'the unreadable file is moved, not left to be overwritten');
  assert.equal(fs.readFileSync(r.recovered.corruptPath, 'utf8'), '{"projects": [ {"id": "p1"', 'kept byte for byte');
  assert.match(path.basename(r.recovered.corruptPath), /^state\.json\.corrupt-2026-12-01T10-30-00-000Z$/);
  assert.equal(r.recovered.backupTime, t0 + 11 * MIN);
  assert.ok(r.recovered.error);
});

test('with no backup it starts empty but keeps the corrupt file; non-object JSON counts as corrupt', () => {
  for (const bad of ['', 'not json', '[]', 'null', '"text"']) {
    const d = dir(`nobk-${Buffer.from(bad).toString('hex') || 'empty'}`); const file = path.join(d, 'state.json');
    fs.writeFileSync(file, bad);
    const r = PS.loadState(file, path.join(d, 'backups'));
    assert.equal(r.state, null, JSON.stringify(bad));
    assert.equal(r.recovered.backup, null);
    assert.equal(fs.readFileSync(r.recovered.corruptPath, 'utf8'), bad);
  }
});

test('backups: at most every 10 minutes, only of a good file, newest 10 kept, private', () => {
  const d = dir('rotate'); const file = path.join(d, 'state.json'); const bk = path.join(d, 'backups');
  const t0 = Date.parse('2026-12-01T00:00:00Z');
  assert.equal(PS.backupState(file, bk, { t: t0 }), null, 'nothing to back up yet');
  fs.writeFileSync(file, '{}');
  assert.ok(PS.backupState(file, bk, { t: t0 }));
  assert.equal(PS.backupState(file, bk, { t: t0 + 9 * MIN }), null, 'too soon');
  for (let i = 1; i <= 14; i++) assert.ok(PS.backupState(file, bk, { t: t0 + i * 10 * MIN }), `backup ${i}`);
  const left = PS.listBackups(bk);
  assert.equal(left.length, PS.KEEP_BACKUPS);
  assert.equal(left[0].mtime, t0 + 140 * MIN, 'newest first');
  assert.equal(left.at(-1).mtime, t0 + 50 * MIN, 'the oldest were removed');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(bk).mode & 0o777, 0o700);
    assert.equal(fs.statSync(left[0].file).mode & 0o777, 0o600);
  }
  fs.writeFileSync(file, '{oops');
  assert.equal(PS.backupState(file, bk, { t: t0 + 300 * MIN }), null, 'a corrupt file is never backed up');
});

test('the server comes back from a corrupt state.json with the backup and says so', async () => {
  const DATA = dir('server'); const PORT = await require('./harness').freePort();
  const good = { projects: [{ id: 'p1', name: 'kept-project', path: dir('server-repo'), policy: { route: 'captain' } }], agents: [], tasks: [], events: [] };
  fs.mkdirSync(path.join(DATA, 'backups'));
  fs.writeFileSync(path.join(DATA, 'backups', 'state-2026-12-01T00-00-00-000Z.json'), JSON.stringify(good));
  fs.writeFileSync(path.join(DATA, 'state.json'), '{"projects": [');
  const srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, KEELFLEET_DATA: DATA, KEELFLEET_PORT: String(PORT) }, stdio: 'ignore' });
  try {
    let s;
    for (let i = 0; i < 60 && !s; i++) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        const H = fs.readFileSync(path.join(DATA, 'token'), 'utf8').trim();
        const r = await fetch(`http://127.0.0.1:${PORT}/api/state`, { headers: { 'x-keelfleet-token': H } });
        if (r.ok) s = await r.json();
      } catch { /* not up yet */ }
    }
    assert.ok(s, 'server started');
    assert.deepEqual(s.projects.map((p) => p.name), ['kept-project']);
    assert.ok(s.events.some((e) => e.kind === 'error' && /restored from the backup/.test(e.text)), 'a visible event');
    const corrupt = fs.readdirSync(DATA).filter((f) => f.startsWith('state.json.corrupt-'));
    assert.equal(corrupt.length, 1);
    assert.equal(fs.readFileSync(path.join(DATA, corrupt[0]), 'utf8'), '{"projects": [');
  } finally { srv.kill('SIGTERM'); }
});
