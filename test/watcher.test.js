// End-to-end test for the contract watcher: finishing a task that changes a function teammates use tells
// exactly those teammates, and notes it on the task. Own server (test/harness.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, git, until } = require('./harness');

let K;
test.after(() => K && K.stop());

test('finishing a task that changes add() tells the teammate whose branch calls it, and nobody else', async () => {
  const repo = makeRepo('keelfleet-watch-');
  fs.mkdirSync(path.join(repo, 'lib'));
  fs.writeFileSync(path.join(repo, 'lib', 'math.js'), 'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };\n');
  fs.writeFileSync(path.join(repo, 'report.js'), 'const { add } = require("./lib/math");\nconsole.log(add(1, 2));\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'math');
  K = await startServer();
  const p = (await K.api('POST', '/api/projects', { path: repo, name: 'watch' })).body;
  const mk = async (name) => (await K.api('POST', '/api/agents', { projectId: p.id, name, engine: 'custom', command: 'sleep 300' })).body;
  const ada = await mk('Ada'); const bo = await mk('Bo'); const cy = await mk('Cy');
  await until(async () => { const s = await K.state(); return [ada, bo, cy].every((x) => s.agents.find((y) => y.id === x.id).live); }, 20000, 'all running');
  const wt = async (name) => (await K.agent(name)).cwd;
  // Cy's branch no longer uses add(); Ada changes its signature.
  git(await wt('Cy'), 'rm', '-q', 'report.js'); git(await wt('Cy'), 'commit', '-qm', 'drop report');
  fs.writeFileSync(path.join(await wt('Ada'), 'lib', 'math.js'), 'function add(a, b, c) {\n  return a + b + c;\n}\nmodule.exports = { add };\n');
  git(await wt('Ada'), 'commit', '-qam', 'add takes three');
  const t = (await K.api('POST', '/api/tasks', { projectId: p.id, title: 'Sum three numbers', agentId: ada.id })).body;
  const done = await K.crew(ada, { cmd: 'done', text: 'add takes three numbers now' });
  assert.equal(done.status, 200, JSON.stringify(done.body));

  const notes = (name) => fs.readFileSync(path.join(repo, '.keelfleet', 'agents', `${name.toLowerCase()}.md`), 'utf8');
  await until(() => /Heads-up: Ada finished task/.test(notes('Bo')), 10000, 'Bo told');
  assert.match(notes('Bo'), /changed `add\(a, b\)` to `add\(a, b, c\)` \(used in report\.js\)/);
  assert.doesNotMatch(notes('Cy'), /Heads-up/, 'Cy no longer uses it');
  assert.doesNotMatch(notes('Ada'), /Heads-up/, 'the author is not told about their own change');
  const full = (await K.api('GET', `/api/tasks/${t.id}`)).body;
  const c = full.comments.find((x) => x.role === 'Contract check');
  assert.ok(c, 'a comment on the task for the reviewers');
  assert.match(c.text, /Bo: changed `add\(a, b\)` to `add\(a, b, c\)`/);
  assert.doesNotMatch(c.text, /Cy/);
  assert.ok((await K.state()).events.some((e) => e.text === 'Contract check on "Sum three numbers": told Bo about changes their branches use'));
});
