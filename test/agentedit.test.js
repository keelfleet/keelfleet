const test = require('node:test');
const assert = require('node:assert');
const E = require('../lib/agentedit');

const team = [{ id: 'a', name: 'Builder' }, { id: 'b', name: 'Tech lead' }];

test('a new name must be given, short, on one line, and not another teammate\'s', () => {
  assert.match(E.nameError('', team, 'a'), /required/);
  assert.match(E.nameError('   ', team, 'a'), /required/);
  assert.match(E.nameError('x'.repeat(E.MAX_NAME + 1), team, 'a'), /under/);
  assert.match(E.nameError('Two\nlines', team, 'a'), /one line/);
  assert.match(E.nameError('tech LEAD', team, 'a'), /already has a teammate called Tech lead/);
  assert.equal(E.nameError('Backend', team, 'a'), null);
  assert.equal(E.nameError('builder', team, 'a'), null, 'changing only the case of your own name is fine');
});

test('a custom command must be given, on one line and not huge', () => {
  assert.match(E.commandError(''), /required/);
  assert.match(E.commandError('aider\nrm -rf /'), /one line/);
  assert.match(E.commandError('x'.repeat(E.MAX_COMMAND + 1)), /under/);
  assert.equal(E.commandError('aider --model sonnet'), null);
});

test('former names are remembered, newest first, without duplicates or the current name', () => {
  let f = E.withFormerName([], 'Builder', 'Backend');
  assert.deepEqual(f, ['Builder']);
  f = E.withFormerName(f, 'Backend', 'API');
  assert.deepEqual(f, ['Backend', 'Builder']);
  f = E.withFormerName(f, 'API', 'Builder');
  assert.deepEqual(f, ['API', 'Backend'], 'going back to an old name drops it from the list');
  let many = [];
  for (let i = 0; i < 30; i++) many = E.withFormerName(many, `n${i}`, `n${i + 1}`);
  assert.equal(many.length, 10);
});

test('crew may send the current name or a former one', () => {
  const a = { name: 'API', formerNames: ['Builder'] };
  assert.ok(E.knownName(a, 'API'));
  assert.ok(E.knownName(a, 'Builder'));
  assert.ok(!E.knownName(a, 'Tech lead'));
  assert.ok(!E.knownName({ name: 'X' }, 'Y'));
});

const ROLES = { manager: { label: 'Manager' }, lead: { label: 'Tech lead' }, developer: { label: 'Developer' } };
const LEVELS = { manager: { label: 'Manager' }, lead: { label: 'Lead' }, member: { label: 'Member' }, junior: { label: 'Junior' } };
const crewTeam = [
  { id: 'c', name: 'Captain', roleKey: 'manager', level: 'manager' },
  { id: 'l', name: 'Architect', roleKey: 'lead', level: 'lead' },
  { id: 'm', name: 'Builder', roleKey: 'developer', level: 'member' },
];
const plan = (id, body, team = crewTeam) => E.planEdit(team.find((x) => x.id === id), body, team, { roles: ROLES, levels: LEVELS });

test('edit agent: only what differs changes; bad roles, levels and names are refused', () => {
  assert.deepEqual(plan('m', { name: 'Builder', roleKey: 'developer', level: 'member' }), { changes: {}, confirm: null }, 'nothing to do');
  assert.deepEqual(plan('m', { name: ' Backend ', level: 'lead' }), { changes: { name: 'Backend', level: 'lead' }, confirm: null }, 'promote a Member to Lead');
  assert.deepEqual(plan('l', { level: 'member' }), { changes: { level: 'member' }, confirm: null }, 'demote a Lead');
  assert.match(plan('m', { level: 'boss' }).error, /must be one of: Manager, Lead, Member, Junior/);
  assert.match(plan('m', { roleKey: 'wizard' }).error, /no role called "wizard"/);
  assert.match(plan('m', { name: 'architect' }).error, /already has a teammate called Architect/);
  assert.match(plan('m', { name: '' }).error, /required/);
});

test('edit agent: promoting to Manager, or demoting the only Manager, needs a confirmation', () => {
  assert.match(plan('m', { level: 'manager' }).confirm, /^Make Builder a Manager\?/);
  assert.match(plan('m', { name: 'Boss', level: 'manager' }).confirm, /^Make Boss a Manager\?/, 'asks with the new name');
  assert.match(plan('c', { level: 'lead' }).confirm, /^Captain is the only Manager\. Demote it to Lead\?/);
  const two = [...crewTeam, { id: 'c2', name: 'Second', roleKey: 'manager', level: 'manager' }];
  assert.equal(plan('c', { level: 'lead' }, two).confirm, null, 'another Manager remains');
  assert.equal(plan('c', { name: 'Skipper' }).confirm, null, 'renaming the Manager needs no question');
});

test('rename project: a name is required, on one line, under 80 characters, and not another project\'s', () => {
  const projects = [{ id: 'p1', name: 'Shop' }, { id: 'p2', name: 'Storefront' }];
  assert.match(E.projectNameError('', projects, 'p1'), /required/);
  assert.match(E.projectNameError('  ', projects, 'p1'), /required/);
  assert.match(E.projectNameError('x'.repeat(81), projects, 'p1'), /under 80/);
  assert.match(E.projectNameError('a\tb', projects, 'p1'), /one line/);
  assert.match(E.projectNameError(' storefront ', projects, 'p1'), /already a project called "Storefront"/);
  assert.equal(E.projectNameError('SHOP', projects, 'p1'), null, 'changing only the case of its own name is fine');
  assert.equal(E.projectNameError('Checkout', projects, 'p1'), null);
});
