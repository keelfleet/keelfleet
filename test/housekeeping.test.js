const test = require('node:test');
const assert = require('node:assert');
const HK = require('../lib/housekeeping');

test('movePath moves paths inside the old folder and leaves others alone', () => {
  assert.equal(HK.movePath('/old/proj/.keelfleet/worktrees/b', '/old/proj', '/new/place'), '/new/place/.keelfleet/worktrees/b');
  assert.equal(HK.movePath('/old/proj', '/old/proj', '/new/place'), '/new/place');
  assert.equal(HK.movePath('/old/project-2/x', '/old/proj', '/new'), '/old/project-2/x', 'a folder that only starts with the same letters is not inside');
  assert.equal(HK.movePath(undefined, '/a', '/b'), undefined);
});

test('relocateError explains each reason a folder is refused', () => {
  const ok = { exists: true, isDir: true, otherProject: null, same: false };
  assert.match(HK.relocateError('relative/path', ok), /full path/);
  assert.match(HK.relocateError('/x', { ...ok, exists: false }), /not found/);
  assert.match(HK.relocateError('/x', { ...ok, isDir: false }), /not a folder/);
  assert.match(HK.relocateError('/x', { ...ok, otherProject: 'Shop' }), /already the project "Shop"/);
  assert.match(HK.relocateError('/x', { ...ok, same: true }), /already in that folder/);
  assert.equal(HK.relocateError('/x', ok), null);
});

test('leftovers: worktrees and agent branches no agent uses; never the checked-out or other branches', () => {
  const r = HK.leftovers({
    worktreeDirs: ['/p/.keelfleet/worktrees/old', '/p/.keelfleet/worktrees/builder'],
    branches: [{ name: 'main', merged: true }, { name: 'feature', merged: false }, { name: 'keelfleet/builder', merged: false },
      { name: 'keelfleet/old', merged: true }, { name: 'helm/legacy', merged: false }, { name: 'keelfleet/current', merged: true }],
    inUse: { cwds: ['/p/.keelfleet/worktrees/builder'], branches: ['keelfleet/builder'] },
    current: 'keelfleet/current',
  });
  assert.deepEqual(r.worktrees, ['/p/.keelfleet/worktrees/old']);
  assert.deepEqual(r.branches, [{ name: 'helm/legacy', merged: false }, { name: 'keelfleet/old', merged: true }]);
});

test('orphan logs are those of agents that no longer exist', () => {
  assert.deepEqual(HK.orphanLogs(['aa11.log', 'aa11.screen', 'bb22.log', 'notes.txt', 'cc33.log.tmp'], ['bb22']), ['aa11.log', 'aa11.screen']);
});

test('pick keeps only what is allowed, once', () => {
  assert.deepEqual(HK.pick(['/a', '/etc', '/a', 3], ['/a', '/b']), ['/a']);
  assert.deepEqual(HK.pick('not a list', ['/a']), []);
});
