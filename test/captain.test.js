// Unit tests for Captain command parsing (lib/captain.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { parse } = require('../lib/captain');

const TEAM = ['Captain', 'Builder', 'Builder Two', 'QA', 'Backend dev'];
const cmds = (text) => parse(text, TEAM).commands.map(({ raw, ...c }) => c);

test('assignment: tag a teammate with a task id, or with a new task title', () => {
  assert.deepEqual(cmds('@Builder 135d3eee06b9'), [{ kind: 'assign', agent: 'Builder', taskId: '135d3eee06b9' }]);
  assert.deepEqual(cmds('@Builder please take #135d3e.'), [{ kind: 'assign', agent: 'Builder', taskId: '135d3e' }]);
  assert.deepEqual(cmds('@Backend dev: Add CSV export'), [{ kind: 'assign', agent: 'Backend dev', title: 'Add CSV export' }], 'names with spaces');
  assert.deepEqual(cmds('@QA take: write the smoke tests.'), [{ kind: 'assign', agent: 'QA', title: 'write the smoke tests' }]);
  assert.deepEqual(cmds('@Builder Two 4f00ab12cd34'), [{ kind: 'assign', agent: 'Builder Two', taskId: '4f00ab12cd34' }], 'longest name wins');
  assert.deepEqual(cmds('@Builder add a deadbeef check'), [{ kind: 'assign', agent: 'Builder', title: 'add a deadbeef check' }], 'a hex word without digits is part of a title, not an id');
});

test('unassign / standby, optionally for one task', () => {
  assert.deepEqual(cmds('@Builder unassign'), [{ kind: 'unassign', agent: 'Builder' }]);
  assert.deepEqual(cmds('@builder standby'), [{ kind: 'unassign', agent: 'Builder' }], 'tags are case-insensitive and give the real name');
  assert.deepEqual(cmds('@Builder unassign 135d3eee06b9'), [{ kind: 'unassign', agent: 'Builder', taskId: '135d3eee06b9' }]);
});

test('pause / hold, unpause / resume', () => {
  assert.deepEqual(cmds('@QA pause'), [{ kind: 'pause', agent: 'QA' }]);
  assert.deepEqual(cmds('@QA: hold.'), [{ kind: 'pause', agent: 'QA' }]);
  assert.deepEqual(cmds('@QA unpause'), [{ kind: 'unpause', agent: 'QA' }]);
  assert.deepEqual(cmds('@QA resume, the key is in place'), [{ kind: 'resume', agent: 'QA' }], 'resume unpauses or unblocks; the server decides');
});

test('cancel <task id>, anywhere in the message', () => {
  assert.deepEqual(cmds('cancel 135d3eee06b9'), [{ kind: 'cancel', taskId: '135d3eee06b9' }]);
  assert.deepEqual(cmds('Please cancel task #ab12cd, it is obsolete'), [{ kind: 'cancel', taskId: 'ab12cd' }]);
});

test('several commands in one message', () => {
  assert.deepEqual(cmds('@Builder pause; @QA 135d3eee06b9 @Builder Two resume\ncancel ab12cd'), [
    { kind: 'cancel', taskId: 'ab12cd' },
    { kind: 'pause', agent: 'Builder' },
    { kind: 'assign', agent: 'QA', taskId: '135d3eee06b9' },
    { kind: 'resume', agent: 'Builder Two' },
  ]);
});

test('unknown names, empty tags, emails and plain text are reported, not guessed', () => {
  assert.deepEqual(parse('@Ghost pause', TEAM), { commands: [], errors: ['No teammate called "Ghost". Run crew team for names.'] });
  assert.match(parse('@Builder', TEAM).errors[0], /say what to do/);
  assert.match(parse('write to me at cap@example.com', TEAM).errors[0], /^No command found/);
  assert.match(parse('', TEAM).errors[0], /^No command found/);
  const mixed = parse('@Ghost pause @QA hold', TEAM);
  assert.deepEqual(mixed.commands.map((c) => c.kind), ['pause'], 'the valid command still runs');
  assert.equal(mixed.errors.length, 1);
});

test('H3: the Captain may answer only open requests routed to it, in its project, not its own, not sensitive', () => {
  const { mayAnswer: captainMayAnswer } = require('../lib/approvers');
  const cap = { id: 'c1', projectId: 'p1', level: 'manager' };
  const req = { id: 'r1', projectId: 'p1', agentId: 'b1', status: 'open', routedTo: 'captain' };
  assert.equal(captainMayAnswer(req, cap), null);
  const no = (pr, who = cap) => assert.ok(captainMayAnswer(pr, who), JSON.stringify(pr));
  no({ ...req, routedTo: 'human' });
  assert.match(captainMayAnswer({ ...req, routedTo: 'human' }, cap), /waiting for the human/);
  no({ ...req, status: 'answered' });
  no({ ...req, status: 'stale' });
  no({ ...req, projectId: 'p2' });
  no({ ...req, agentId: 'c1' });
  no({ ...req, sensitive: true });
  no({ ...req, sensitive: true, routedTo: 'captain' });
  no(req, { ...cap, level: 'member' });
  no(req, { ...cap, id: 'l1', level: 'lead' }); // a lead answers only what was sent to it
  assert.equal(captainMayAnswer({ ...req, routedTo: 'lead', approverId: 'l1' }, { ...cap, id: 'l1', level: 'lead' }), null);
  assert.match(captainMayAnswer({ ...req, risk: 'high', reasons: ['installs packages'] }, cap), /installs packages.*only the human/);
  no(req, null);
  no(null);
});
