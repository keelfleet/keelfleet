const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../lib/contracts');
const { makeRepo, git } = require('./harness');

const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

test('parseDefs finds functions, classes and routes in JS, Python and Go', () => {
  const { defs, routes } = C.parseDefs([
    'export function add(a, b) {', 'const sub = (a, b) => a - b;', 'class Cart {', 'def total(items, tax):', 'func Parse(s string) (int, error) {',
    "app.get('/api/users', list);", '  if (x) {', 'return foo(1)',
  ]);
  assert.deepEqual([...defs.keys()].sort(), ['Cart', 'Parse', 'add', 'sub', 'total']);
  assert.equal(defs.get('add'), '(a, b)');
  assert.deepEqual([...routes], ['GET /api/users']);
});

test('interfaceChanges: signature changes, renames and removed routes between two commits (sync and async agree)', async () => {
  const dir = makeRepo('keelfleet-contracts-');
  write(dir, 'lib/math.js', 'export function add(a, b) {\n  return a + b;\n}\nfunction sub(a, b) {\n  return a - b;\n}\n');
  write(dir, 'server.js', "app.get('/api/users', list);\n");
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'base');
  const from = git(dir, 'rev-parse', 'HEAD');
  write(dir, 'lib/math.js', 'export function add(a, b, c) {\n  return a + b + c;\n}\nfunction minus(a, b) {\n  return a - b;\n}\n');
  write(dir, 'server.js', "app.get('/api/people', list);\n");
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'change');
  const r = C.interfaceChanges(dir, from, 'HEAD');
  assert.deepEqual(r.files.sort(), ['lib/math.js', 'server.js']);
  const byName = Object.fromEntries(r.changes.map((c) => [c.name, c]));
  assert.equal(byName.add.kind, 'signature'); assert.match(byName.add.text, /changed `add\(a, b\)` to `add\(a, b, c\)`/);
  assert.equal(byName.sub.kind, 'renamed'); assert.equal(byName.sub.to, 'minus');
  assert.equal(byName['/api/users'].kind, 'route');
  assert.deepEqual(await C.interfaceChangesAsync(dir, from, 'HEAD'), r);
  assert.deepEqual(C.interfaceChanges(dir, 'nope', 'HEAD'), { changes: [], files: [] }, 'a bad range is no changes, not an error');
});

test('usages: files that use a name (whole words), never Keelfleet\'s own files; short names are ignored', async () => {
  const dir = makeRepo('keelfleet-usages-');
  write(dir, 'app.js', 'const { add } = require("./lib/math");\nconsole.log(add(1, 2));\n');
  write(dir, 'other.js', 'const addition = 1;\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'use');
  write(dir, '.keelfleet/memory.md', 'add\n');
  assert.deepEqual(C.usages(dir, 'add'), ['app.js']);
  assert.deepEqual(await C.usagesAsync(dir, 'add'), ['app.js']);
  assert.deepEqual(C.usages(dir, 'ad'), []);
  assert.deepEqual(C.usages(dir, 'nothingUsesThis'), []);
});

test('contractNotes: one heads-up per affected teammate and a comment for the reviewers; nothing when nobody is affected', () => {
  const change = { kind: 'signature', name: 'add', text: 'changed `add(a, b)` to `add(a, b, c)`' };
  const r = C.contractNotes({ author: { name: 'Ada' }, task: { id: 't1', title: 'Sum three' }, usage: [
    { agent: { id: 'b', name: 'Bo' }, hits: [{ change, files: ['app.js', 'cli.js', 'x.js', 'y.js'] }] }, { agent: { id: 'c', name: 'Cy' }, hits: [] }] });
  assert.equal(r.notes.length, 1); assert.equal(r.notes[0].agentId, 'b');
  assert.match(r.notes[0].text, /^Heads-up: Ada finished task t1 "Sum three" and, on their branch, changed `add\(a, b\)` to `add\(a, b, c\)` \(used in app\.js, cli\.js, x\.js, …\)\. Your branch uses it\./);
  assert.match(r.comment, /^Contract check: this changes code that teammates use\. Bo: changed `add/);
  assert.deepEqual(C.contractNotes({ author: { name: 'Ada' }, task: { id: 't', title: 'x' }, usage: [{ agent: { id: 'c', name: 'Cy' }, hits: [] }] }), { notes: [], comment: null });
});
