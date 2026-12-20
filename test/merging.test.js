// End-to-end tests for choosing where an agent's work goes: merge into any local branch (checked out or not),
// or push its branch and open a pull request. Own server (test/harness.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, git, until, TMP } = require('./harness');

let K, REPO, A, WT;
const commitIn = (dir, file, text, msg) => { fs.writeFileSync(path.join(dir, file), text); git(dir, 'add', file); git(dir, 'commit', '-qm', msg); };
const noMergeLeftovers = () => {
  assert.deepEqual(fs.readdirSync(path.join(REPO, '.keelfleet')).filter((f) => f.startsWith('merge-')), [], 'no temporary merge folder left');
  assert.doesNotMatch(git(REPO, 'worktree', 'list'), /merge-/, 'no temporary worktree left');
};

test.before(async () => {
  REPO = makeRepo();
  git(REPO, 'branch', 'release'); git(REPO, 'branch', 'hotfix');
  git(REPO, 'checkout', '-q', 'hotfix'); commitIn(REPO, 'c.txt', 'hotfix\n', 'hotfix c'); git(REPO, 'checkout', '-q', 'main');
  K = await startServer();
  const p = (await K.api('POST', '/api/projects', { path: REPO, name: 'merging' })).body;
  A = (await K.api('POST', '/api/agents', { projectId: p.id, name: 'Builder', engine: 'custom', command: 'sleep 300' })).body;
  await until(async () => (await K.agent('Builder')).live, 15000, 'Builder running');
  WT = (await K.agent('Builder')).cwd;
  commitIn(WT, 'feature.txt', 'from the agent\n', 'add feature');
  commitIn(WT, 'c.txt', 'agent\n', 'agent c');
});
test.after(() => K && K.stop());

test('merge options: the project\'s own branches (not agents\'), the start branch first choice, and remotes', async () => {
  const o = (await K.api('GET', `/api/agents/${A.id}/merge-options`)).body;
  assert.deepEqual(o.branches.sort(), ['hotfix', 'main', 'release']);
  assert.equal(o.target, 'main'); assert.equal(o.current, 'main'); assert.equal(o.branch, 'keelfleet/builder');
  assert.deepEqual(o.remotes, []);
});

test('merge into a branch that is not checked out: your folder stays on its branch and untouched', async () => {
  const mainBefore = git(REPO, 'rev-parse', 'main');
  fs.writeFileSync(path.join(REPO, 'my-draft.txt'), 'uncommitted work of mine'); // the human's own uncommitted file
  try {
    const r = await K.api('POST', `/api/agents/${A.id}/merge`, { into: 'release' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(git(REPO, 'show', 'release:feature.txt'), 'from the agent');
    assert.match(git(REPO, 'log', '-1', '--format=%s', 'release'), /Merge keelfleet\/builder \(Builder\)/);
    assert.equal(git(REPO, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main', 'still on main');
    assert.equal(git(REPO, 'rev-parse', 'main'), mainBefore, 'main not moved');
    assert.ok(!fs.existsSync(path.join(REPO, 'feature.txt')), 'the folder\'s files are untouched');
    assert.equal(fs.readFileSync(path.join(REPO, 'my-draft.txt'), 'utf8'), 'uncommitted work of mine');
    noMergeLeftovers();
    assert.ok((await K.state()).events.some((e) => e.text === 'Merged Builder\'s branch into release'));
  } finally { fs.rmSync(path.join(REPO, 'my-draft.txt'), { force: true }); }
});

test('a conflict changes nothing; unknown, own and busy branches are refused clearly', async () => {
  const before = git(REPO, 'rev-parse', 'hotfix');
  let r = await K.api('POST', `/api/agents/${A.id}/merge`, { into: 'hotfix' });
  assert.equal(r.status, 409); assert.match(r.body.error, /Merge conflict: nothing was changed/);
  assert.equal(git(REPO, 'rev-parse', 'hotfix'), before, 'hotfix unchanged');
  noMergeLeftovers();
  r = await K.api('POST', `/api/agents/${A.id}/merge`, { into: 'nope' });
  assert.equal(r.status, 409); assert.match(r.body.error, /no branch called nope/);
  r = await K.api('POST', `/api/agents/${A.id}/merge`, { into: 'keelfleet/builder' });
  assert.equal(r.status, 409); assert.match(r.body.error, /Builder's own branch/);
  const busy = fs.mkdtempSync(path.join(TMP, 'keelfleet-busy-')); fs.rmdirSync(busy);
  git(REPO, 'worktree', 'add', '-q', '-b', 'busy', busy, 'main');
  try {
    r = await K.api('POST', `/api/agents/${A.id}/merge`, { into: 'busy' });
    assert.equal(r.status, 409); assert.match(r.body.error, /busy is checked out in .*keelfleet-busy-/);
    noMergeLeftovers();
  } finally { git(REPO, 'worktree', 'remove', '--force', busy); }
});

test('push: refused without a remote; pushes to the remote; gives the pull request page; never shows a token', async () => {
  let r = await K.api('POST', `/api/agents/${A.id}/push`, {});
  assert.equal(r.status, 409); assert.match(r.body.error, /no git remote/);
  const bare = fs.mkdtempSync(path.join(TMP, 'keelfleet-remote-'));
  git(bare, 'init', '-q', '--bare');
  git(REPO, 'remote', 'add', 'origin', bare);
  r = await K.api('POST', `/api/agents/${A.id}/push`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.remote, 'origin'); assert.equal(r.body.prUrl, null, 'a plain folder remote has no web page');
  assert.equal(git(bare, 'rev-parse', 'refs/heads/keelfleet/builder'), git(REPO, 'rev-parse', 'keelfleet/builder'));
  // A GitHub remote (pushing to the local folder, so the test needs no network): the PR page, without the token.
  git(REPO, 'remote', 'add', 'gh', 'https://x-access-token:sekret123@github.com/acme/shop.git');
  git(REPO, 'remote', 'set-url', '--push', 'gh', bare);
  const o = (await K.api('GET', `/api/agents/${A.id}/merge-options`)).body;
  assert.doesNotMatch(JSON.stringify(o), /sekret123/);
  r = await K.api('POST', `/api/agents/${A.id}/push`, { remote: 'gh', base: 'release' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.prUrl, 'https://github.com/acme/shop/compare/release...keelfleet/builder?expand=1');
  // A failing push: git's error is shown, with the password taken out.
  git(REPO, 'remote', 'add', 'bad', 'https://user:sekret456@127.0.0.1:9/acme/shop.git');
  r = await K.api('POST', `/api/agents/${A.id}/push`, { remote: 'bad' });
  assert.equal(r.status, 409); assert.match(r.body.error, /git push to bad failed/);
  assert.doesNotMatch(r.body.error, /sekret456/);
  assert.equal((await K.api('POST', `/api/agents/${A.id}/push`, { remote: 'nope' })).status, 400);
  assert.equal((await K.api('POST', `/api/agents/${A.id}/push`, { base: 'nope' })).status, 400);
  assert.doesNotMatch(JSON.stringify((await K.state()).events), /sekret/);
});

test('push refuses uncommitted work: only commits are pushed', async () => {
  fs.writeFileSync(path.join(WT, 'wip.txt'), 'not committed');
  try {
    const r = await K.api('POST', `/api/agents/${A.id}/push`, { remote: 'origin' });
    assert.equal(r.status, 409); assert.match(r.body.error, /uncommitted change/);
  } finally { fs.rmSync(path.join(WT, 'wip.txt')); }
});
