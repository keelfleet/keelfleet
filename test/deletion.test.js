// Tests for the "Delete project" guards (lib/deletion.js): which folders may be deleted.
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { unsafeToDelete } = require('../lib/deletion');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'keelfleet-guard-')));
const mk = (...p) => { const d = path.join(base, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const home = mk('home');
const data = mk('home', '.keelfleet');
const app = mk('app');
const opts = (others = []) => ({ home, protect: [data, app], others });
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

test('a project folder of its own may be deleted', () => {
  assert.equal(unsafeToDelete(mk('home', 'code', 'shop'), opts([mk('home', 'code', 'blog')])), null);
});

test('a folder that is already gone is fine: there is nothing to delete', () => {
  assert.equal(unsafeToDelete(path.join(base, 'missing'), opts()), null);
});

test('never the disk root, the home folder, or anything above home', () => {
  assert.match(unsafeToDelete(path.parse(base).root, opts()), /root of the disk/);
  assert.match(unsafeToDelete(home, opts()), /home folder/);
  assert.match(unsafeToDelete(base, opts()), /home folder/);
});

test("never Keelfleet's own data or install folder, or a folder holding or inside one", () => {
  assert.match(unsafeToDelete(data, opts()), /Keelfleet's own files/);
  assert.match(unsafeToDelete(app, opts()), /Keelfleet's own files/);
  assert.match(unsafeToDelete(mk('app', 'public'), opts()), /inside Keelfleet's own files/);
});

test('never a folder that holds another project, sits inside one, or is shared with one', () => {
  const parent = mk('home', 'work'); const child = mk('home', 'work', 'api');
  assert.match(unsafeToDelete(parent, opts([child])), /contains another project/);
  assert.match(unsafeToDelete(child, opts([parent])), /inside another project/);
  assert.match(unsafeToDelete(child, opts([child])), /another project/);
  // A sibling whose name starts the same is not "inside".
  assert.equal(unsafeToDelete(mk('home', 'work-2'), opts([parent])), null);
});

test('symlinks are resolved: a link to the home folder is still the home folder', () => {
  const link = path.join(base, 'link-home'); fs.symlinkSync(home, link);
  assert.match(unsafeToDelete(link, opts()), /home folder/);
});

test('only folders, with an absolute path', () => {
  const file = path.join(mk('home', 'f'), 'x.txt'); fs.writeFileSync(file, '');
  assert.match(unsafeToDelete(file, opts()), /not a folder/);
  assert.match(unsafeToDelete('relative/path', opts()), /absolute/);
  assert.match(unsafeToDelete('', opts()), /absolute/);
});
