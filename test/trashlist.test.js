const test = require('node:test');
const assert = require('node:assert');
const TL = require('../lib/trashlist');
const T = require('../lib/trash');

const DAY = 864e5, NOW = 100 * DAY;

test('keptFor: days left in words', () => {
  assert.equal(TL.keptFor(NOW + 6.5 * DAY, NOW), 'kept for 6 more days');
  assert.equal(TL.keptFor(NOW + 1.2 * DAY, NOW), 'kept for 1 more day');
  assert.equal(TL.keptFor(NOW + 3600e3, NOW), 'kept for less than a day');
  assert.equal(TL.keptFor(NOW - 1, NOW), 'goes away soon');
});

test('rows: newest first, with the project name or folder, and why Restore is blocked', () => {
  const projects = [{ id: 'p1', name: 'shop', path: '/w/shop' }, { id: 'p3', name: 'blog2', path: '/w/blog' }];
  const trash = [
    { id: 'a', kind: 'task', at: NOW - 3 * DAY, label: 'Fix login', projectId: 'p1', until: NOW + 4 * DAY },
    { id: 'b', kind: 'project', at: NOW - DAY, label: 'api', projectId: 'p2', path: '/w/api', until: NOW + 6 * DAY },
    { id: 'c', kind: 'task', at: NOW - 2 * DAY, label: 'Add tests', projectId: 'p2', until: NOW + 5 * DAY },
    { id: 'd', kind: 'task', at: NOW - 4 * DAY, label: 'Orphan', projectId: 'gone', until: NOW + 3 * DAY },
    { id: 'e', kind: 'project', at: NOW - 5 * DAY, label: 'blog', projectId: 'p9', path: '/w/blog', until: NOW + 2 * DAY },
  ];
  const r = TL.rows(trash, projects, NOW);
  assert.deepEqual(r.map((x) => x.id), ['b', 'c', 'a', 'd', 'e']);
  assert.deepEqual(r[0], { id: 'b', kind: 'project', label: 'api', where: '/w/api', kept: 'kept for 6 more days', blocked: null });
  assert.deepEqual([r[1].where, r[1].blocked], ['api', 'Restore the project "api" first.'], 'its project is in the trash too');
  assert.deepEqual([r[2].where, r[2].blocked], ['shop', null]);
  assert.deepEqual([r[3].where, r[3].blocked], ['', 'Its project is no longer in Keelfleet.']);
  assert.equal(r[4].blocked, 'Another project now uses that folder.');
  assert.deepEqual(TL.rows(undefined, undefined, NOW), []);
});

test('entry: the sidebar line, hidden when nothing is deleted', () => {
  assert.equal(TL.entry([]), ''); assert.equal(TL.entry(undefined), '');
  assert.equal(TL.entry([{}, {}]), '🗑 Recently deleted (2)');
});

test('trash: a project summary carries its folder (never its data); without() drops one item', () => {
  const s = T.summary({ id: 'z', kind: 'project', at: 5, label: 'api', projectId: 'p', data: { project: { path: '/w/api' }, agents: [{ token: 'x' }] } });
  assert.equal(s.path, '/w/api'); assert.equal(s.data, undefined);
  assert.equal(T.summary({ id: 'y', kind: 'task', at: 5, label: 't', projectId: 'p', data: { task: {} } }).path, undefined);
  assert.deepEqual(T.without([{ id: 'a' }, { id: 'b' }], 'a'), [{ id: 'b' }]);
});
