// Unit tests for the sidebar project tree (lib/tree.js, served to the browser as /tree.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const T = require('../lib/tree');

let n = 0;
const ids = () => `f${++n}`;
const items = () => ({
  tasks: [{ key: 't:1', label: 'Add CSV export' }, { key: 't:2', label: 'Fix login' }, { key: 't:3', label: 'Write docs' }],
  agents: [{ key: 'a:cap', label: 'Captain' }, { key: 'a:bld', label: 'Builder' }],
  docs: [{ key: 'd:.keelfleet/memory.md', label: 'Shared memory' }, { key: 'd:docs/plan.md', label: 'plan.md' }],
  discussions: [{ key: 'q:9', label: 'Which DB?' }],
});
const keys = (list) => list.map((x) => x.key);
const add = (layout, group, name) => { const r = T.apply(layout, { op: 'folder.add', group, name }, ids); assert.ok(!r.error, r.error); return r; };

test('rendering: files are grouped by type in a fixed order: Tasks, Agents, Docs, Discussions', () => {
  const tree = T.build(items(), null);
  assert.deepEqual(tree.map((g) => g.label), ['Tasks', 'Agents', 'Docs', 'Discussions']);
  assert.deepEqual(tree.map((g) => g.count), [3, 2, 2, 1]);
  assert.deepEqual(keys(tree[0].children), ['t:1', 't:2', 't:3'], 'natural order when nothing was rearranged');
  assert.equal(T.groupOfItem('d:docs/a:b.md'), 'docs', 'paths may contain colons');
  assert.equal(T.groupOfItem('x:1'), null);
});

test('expanding and collapsing: only open containers show their children; Agents is open by default', () => {
  const tree = T.build(items(), null);
  const def = T.visibleRows(tree, T.openByDefault);
  assert.deepEqual(keys(def), ['g:tasks', 'g:agents', 'a:cap', 'a:bld', 'g:docs', 'g:discussions']);
  assert.deepEqual(def.find((r) => r.key === 'a:cap'), { key: 'a:cap', depth: 1, parent: 'g:agents' });
  const open = new Set(['g:tasks']);
  assert.deepEqual(keys(T.visibleRows(tree, (x) => open.has(x.key))), ['g:tasks', 't:1', 't:2', 't:3', 'g:agents', 'g:docs', 'g:discussions']);
  assert.deepEqual(keys(T.visibleRows(tree, () => false)), ['g:tasks', 'g:agents', 'g:docs', 'g:discussions'], 'all collapsed');
});

test('reorganizing: folders hold items of their own group; moves keep the order you dropped them in', () => {
  let { layout, folderId } = add(null, 'tasks', '  Sprint   1 ');
  assert.deepEqual(layout.folders, [{ id: folderId, group: 'tasks', name: 'Sprint 1' }], 'names are tidied');
  assert.match(T.apply(layout, { op: 'folder.add', group: 'tasks', name: 'sprint 1' }, ids).error, /already a folder/);
  assert.match(T.apply(layout, { op: 'folder.add', group: 'nope', name: 'x' }, ids).error, /unknown group/);
  assert.match(T.apply(layout, { op: 'folder.add', group: 'tasks', name: '   ' }, ids).error, /name required/);

  layout = T.apply(layout, { op: 'move', item: 't:3', to: `f:${folderId}` }).layout;
  layout = T.apply(layout, { op: 'move', item: 't:1', to: `f:${folderId}`, index: 0 }).layout;
  let tree = T.build(items(), layout);
  const folder = tree[0].children[0];
  assert.equal(folder.kind, 'folder'); assert.equal(folder.label, 'Sprint 1');
  assert.deepEqual(keys(folder.children), ['t:1', 't:3'], 'dropped at index 0 goes first');
  assert.deepEqual(keys(tree[0].children.slice(1)), ['t:2'], 'the rest stays loose in the group');

  // reorder at the top level using the order shown on screen
  layout = T.apply(layout, { op: 'move', item: 'a:bld', to: 'g:agents', shown: ['a:cap'], index: 0 }).layout;
  assert.deepEqual(keys(T.build(items(), layout)[1].children), ['a:bld', 'a:cap']);

  // across groups is refused: an agent can't become a task
  const other = add(layout, 'agents', 'Leads');
  assert.match(T.apply(other.layout, { op: 'move', item: 't:2', to: `f:${other.folderId}` }).error, /Tasks can only be moved within Tasks/);
  assert.match(T.apply(layout, { op: 'move', item: 't:2', to: 'f:missing' }).error, /no such folder/);
  assert.match(T.apply(layout, { op: 'move', item: 'zz', to: 'g:tasks' }).error, /unknown item/);

  // moving back out of a folder
  layout = T.apply(layout, { op: 'move', item: 't:3', to: 'g:tasks' }).layout;
  tree = T.build(items(), layout);
  assert.deepEqual(keys(tree[0].children[0].children), ['t:1']);
  assert.deepEqual(keys(tree[0].children.slice(1)), ['t:2', 't:3']);
});

test('renaming and deleting folders: deleting returns its items to the group, nothing else is lost', () => {
  let { layout, folderId } = add(null, 'docs', 'Specs');
  layout = T.apply(layout, { op: 'move', item: 'd:docs/plan.md', to: `f:${folderId}` }).layout;
  layout = T.apply(layout, { op: 'folder.rename', id: folderId, name: 'Design specs' }).layout;
  assert.equal(T.build(items(), layout)[2].children[0].label, 'Design specs');
  assert.match(T.apply(layout, { op: 'folder.rename', id: 'nope', name: 'x' }).error, /no such folder/);
  const before = JSON.stringify(layout);
  layout = T.apply(layout, { op: 'folder.remove', id: folderId }).layout;
  assert.equal(JSON.stringify(T.normalize(JSON.parse(before))), before, 'apply never changes its input');
  assert.deepEqual(layout.folders, []);
  assert.deepEqual(keys(T.build(items(), layout)[2].children), ['d:.keelfleet/memory.md', 'd:docs/plan.md']);
});

test('saved layouts are cleaned: bad folders, cross-group placements and junk are dropped', () => {
  const layout = T.normalize({
    folders: [{ id: 'ok1', group: 'tasks', name: 'A' }, { id: 'BAD ID', group: 'tasks', name: 'B' }, { id: 'ok2', group: 'weird', name: 'C' }, { id: 'ok1', group: 'tasks', name: 'dup' }, { id: 'ok3', group: 'agents', name: '' }],
    place: { 't:1': 'ok1', 'a:cap': 'ok1', 't:2': 'gone' },
    order: { 'g:tasks': ['t:2', 't:2', 5, 'nope'], 'f:gone': ['t:1'], 'g:zzz': ['t:1'] },
    extra: true,
  });
  assert.deepEqual(layout, { folders: [{ id: 'ok1', group: 'tasks', name: 'A' }], place: { 't:1': 'ok1' }, order: { 'g:tasks': ['t:2'] } });
  assert.deepEqual(T.normalize('garbage'), T.emptyLayout());
  // items that no longer exist are simply not shown
  const tree = T.build({ tasks: [{ key: 't:2' }] }, { folders: [{ id: 'ok1', group: 'tasks', name: 'A' }], place: { 't:1': 'ok1' }, order: { 'g:tasks': ['t:9', 't:2'] } });
  assert.deepEqual(tree[0].children.map((c) => [c.key, c.count ?? null]), [['f:ok1', 0], ['t:2', null]]);
});

test('opening files: each item says what it opens', () => {
  assert.deepEqual(T.openTarget('t:abc'), { kind: 'task', id: 'abc' });
  assert.deepEqual(T.openTarget('a:abc'), { kind: 'agent', id: 'abc' });
  assert.deepEqual(T.openTarget('d:docs/notes: v2.md'), { kind: 'doc', path: 'docs/notes: v2.md' });
  assert.deepEqual(T.openTarget('q:9'), { kind: 'discussion', id: '9' });
  assert.equal(T.openTarget('g:tasks'), null, 'groups and folders expand instead');
  assert.equal(T.openTarget('nonsense'), null);
});
