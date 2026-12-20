// Rank order for teammates (lib/rank.js).
const test = require('node:test');
const assert = require('node:assert');
const R = require('../lib/rank');
const { ROLES } = require('../lib/roles');

const mk = (name, roleKey, level, createdAt) => ({ id: name.toLowerCase(), name, roleKey, level, createdAt });

test('managers, then leads and reviewers, then members, then juniors (never alphabetical)', () => {
  const team = [
    mk('Ada', 'junior', 'junior', 1), mk('Zed', 'developer', 'member', 2), mk('Bob', 'reviewer', 'lead', 3),
    mk('Cap', 'manager', 'manager', 9), mk('Lee', 'lead', 'lead', 5), mk('Quinn', 'qa', 'member', 1),
  ];
  assert.deepEqual(R.sort(team).map((a) => a.name), ['Cap', 'Lee', 'Bob', 'Zed', 'Quinn', 'Ada']);
});

test('within a level: role, then when they were added, then name', () => {
  const team = [mk('B2', 'developer', 'member', 20), mk('B1', 'developer', 'member', 10), mk('Q', 'qa', 'member', 1), mk('Ann', 'developer', 'member', 10), mk('Al', 'developer', 'member', 10)];
  assert.deepEqual(R.sort(team).map((a) => a.name), ['Al', 'Ann', 'B1', 'B2', 'Q']);
});

test('a reviewer counts with the leads; unknown levels count as members; sort does not mutate', () => {
  const team = [mk('Dev', 'developer', 'member', 1), mk('Rev', 'reviewer', 'member', 2), mk('X', 'general', undefined, 0)];
  const before = team.map((a) => a.name);
  assert.deepEqual(R.sort(team).map((a) => a.name), ['Rev', 'Dev', 'X']);
  assert.deepEqual(team.map((a) => a.name), before);
  assert.equal(R.row(mk('J', 'junior', 'junior')), 2, 'juniors sit in the crew row');
});

test('the role order matches lib/roles.js', () => {
  assert.deepEqual(R.ROLE_ORDER, Object.keys(ROLES));
});
