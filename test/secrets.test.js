// C1: where Keelfleet keeps tokens and identities (lib/secrets.js), and the Claude deny rules for its
// data folder (lib/engines.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const S = require('../lib/secrets');
const E = require('../lib/engines');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-secrets-')));
const data = path.join(base, 'data');
const mode = (p) => fs.statSync(p).mode & 0o777;
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

test('identity: kept in the data folder under a hash of the worktree path, private to the user', () => {
  const wt = path.join(base, 'proj', '.keelfleet', 'worktrees', 'dev'); fs.mkdirSync(wt, { recursive: true });
  S.writeIdentity(data, wt, { url: 'http://x', token: 't1', agent: 'Dev' });
  const f = S.identityFile(data, wt);
  assert.ok(f.startsWith(path.join(data, 'identities') + path.sep));
  assert.ok(!f.includes('dev') && /[0-9a-f]{32}\.json$/.test(f), 'the file name does not reveal the folder');
  assert.equal(mode(f), 0o600); assert.equal(mode(path.dirname(f)), 0o700);
  assert.deepEqual(fs.readdirSync(wt), [], 'nothing is written into the worktree');
});

test('identity: crew finds it from any folder inside the worktree, and only there', () => {
  const wt = path.join(base, 'proj', '.keelfleet', 'worktrees', 'qa'); const deep = path.join(wt, 'src', 'lib'); fs.mkdirSync(deep, { recursive: true });
  S.writeIdentity(data, wt, { token: 'qa-token', agent: 'QA' });
  assert.equal(S.findIdentity(data, deep).agent, 'QA');
  assert.equal(S.findIdentity(data, wt).agent, 'QA');
  assert.equal(S.findIdentity(data, path.join(base, 'proj')), null, 'the project folder has no identity');
  const link = path.join(base, 'qa-link'); fs.symlinkSync(wt, link);
  assert.equal(S.findIdentity(data, link).agent, 'QA', 'symlinked paths find the same identity');
  S.removeIdentity(data, wt);
  assert.equal(S.findIdentity(data, deep), null);
});

test('identity: bin/crew uses the data-folder identity before the environment', { skip: require('./can').noParents() }, () => {
  const wt = path.join(base, 'crewcheck'); fs.mkdirSync(wt, { recursive: true });
  S.writeIdentity(data, wt, { url: 'http://127.0.0.1:9', token: 'from-identity', agent: 'Dev', pid: process.pid }); // the agent's process, which starts crew; its environment is another session's
  // Port 9 refuses the connection: crew prints the URL it tried, which shows which identity it used.
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'crew'), 'team'], { cwd: wt, encoding: 'utf8',
    env: { ...process.env, KEELFLEET_DATA: data, KEELFLEET_URL: 'http://127.0.0.1:8', KEELFLEET_AGENT_TOKEN: 'from-env' } });
  assert.notEqual(r.status, 0);
  assert.doesNotMatch(r.stdout + r.stderr, /not running inside a Keelfleet agent/, 'it found an identity');
  assert.doesNotMatch(r.stdout + r.stderr, /127\.0\.0\.1:8\b/, 'it did not use the environment URL');
  assert.match(r.stderr, /127\.0\.0\.1:9\b/, 'it used the identity URL');
});

test('agent tokens: one private file, round trip, unreadable file gives an empty map', () => {
  const f = path.join(data, 'agent-tokens.json');
  S.saveTokens(f, { a1: 'x', a2: 'y' });
  assert.deepEqual(S.loadTokens(f), { a1: 'x', a2: 'y' });
  assert.equal(mode(f), 0o600);
  fs.writeFileSync(f, '{nope'); assert.deepEqual(S.loadTokens(f), {});
  assert.deepEqual(S.loadTokens(path.join(data, 'missing.json')), {});
  assert.match(S.newToken(), /^[0-9a-f]{32}$/);
});

test('tightenModes: the data folder becomes private (0700 folders, 0600 files)', () => {
  const d = path.join(base, 'loose'); fs.mkdirSync(path.join(d, 'logs'), { recursive: true, mode: 0o755 });
  fs.writeFileSync(path.join(d, 'state.json'), '{}', { mode: 0o644 }); fs.writeFileSync(path.join(d, 'logs', 'a.log'), '', { mode: 0o644 });
  fs.chmodSync(d, 0o755);
  S.tightenModes(d);
  assert.equal(mode(d), 0o700); assert.equal(mode(path.join(d, 'logs')), 0o700);
  assert.equal(mode(path.join(d, 'state.json')), 0o600); assert.equal(mode(path.join(d, 'logs', 'a.log')), 0o600);
});

test('isSensitive: requests that touch the data folder or tokens only go to the human', () => {
  const dd = path.join(os.homedir(), '.keelfleet');
  for (const t of [`Bash command: cat ${dd}/token`, 'cat ~/.keelfleet/agent-tokens.json', 'echo $KEELFLEET_AGENT_TOKEN', 'Read(~/.keelfleet/state.json)',
    'node -e "require(\'fs\').readFileSync(process.env.HOME + \'/.keelfleet/token\')"', `ls ${dd}/identities`]) assert.ok(S.isSensitive(t, dd), t);
  for (const t of ['npm install left-pad', 'cat src/app.js', 'Read(.keelfleet/memory.md)', 'git push origin main']) assert.ok(!S.isSensitive(t, dd), t);
  assert.ok(S.isSensitive('cat /srv/kf-data/state.json', '/srv/kf-data'), 'a custom data folder');
});

test('Claude may never read or edit the data folder, even when engines.json overrides its command', () => {
  const dd = path.join(os.homedir(), '.keelfleet');
  const en = E.loadEngines(path.join(base, 'no-overrides'));
  const cmd = E.commandFor(en.claude, { resume: false, ctx: { keelfleetDir: '/p/.keelfleet', dataDir: dd } });
  assert.match(cmd, /--disallowedTools 'Read\(\/\/.*\/\.keelfleet\/\*\*\)' 'Edit\(\/\/.*\/\.keelfleet\/\*\*\)' 'Read\(~\/\.keelfleet\/\*\*\)' 'Edit\(~\/\.keelfleet\/\*\*\)' 'Read\(~\/\.ssh\/\*\*\)'/);
  const over = path.join(base, 'over'); fs.mkdirSync(over, { recursive: true });
  fs.writeFileSync(path.join(over, 'engines.json'), JSON.stringify({ claude: { start: 'claude --dangerously-skip-permissions', flags: '' } }));
  const o = E.commandFor(E.loadEngines(over).claude, { resume: false, ctx: { keelfleetDir: '/p/.keelfleet', dataDir: dd } });
  assert.match(o, /--disallowedTools 'Read\(\/\//, 'still denied with an override');
  assert.doesNotMatch(E.commandFor(en.shell, { resume: false, ctx: { dataDir: dd } }), /disallowedTools/, 'only Claude gets Claude rules');
  // Paths outside home only get the absolute form; spaces are quoted.
  assert.deepEqual(E.denyRules('/srv/kf data'), ['Read(//srv/kf data/**)', 'Edit(//srv/kf data/**)']);
});
