// Unit tests for "Needs you" ranking (lib/attention.js, served as /attention.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const A = require('../lib/attention');

const inbox = [
  { kind: 'lesson', id: 'l1', at: 1, x: { id: 'l1' } },
  { kind: 'review', id: 't1', at: 2, x: { id: 't1', agentId: 'b1' } },
  { kind: 'prompt', id: 'p1', at: 3, x: { id: 'p1', agentId: 'b2', kind: 'permission' }, group: [{ agentId: 'b2' }] },
  { kind: 'question', id: 'q1', at: 4, x: { id: 'q1', agentId: 'qa' } },
  { kind: 'merge', id: 'm1', at: 5, x: { id: 'm1' } },
  { kind: 'limit', id: 'limb3', at: 0, x: { id: 'b3' } },
];

test('blocked work comes first, then approvals, then whatever can wait', () => {
  const r = A.arrange({ inbox, agents: [], tasks: [] });
  assert.deepEqual(r.urgent.map((i) => i.kind), ['question', 'review', 'prompt', 'merge']);
  assert.deepEqual(r.urgent.map((i) => i.tier), [0, 1, 1, 1]);
  assert.deepEqual(r.later.map((i) => i.kind), ['limit', 'lesson']);
  assert.equal(r.count, 6);
  const login = { kind: 'prompt', id: 'p2', at: 9, x: { agentId: 'b4', kind: 'login' }, group: [{ agentId: 'b4' }] };
  assert.equal(A.arrange({ inbox: [...inbox, login] }).urgent[1].id, 'p2', 'a sign-in prompt blocks the agent: it ranks with blocked work');
  assert.deepEqual(A.arrange({}), { urgent: [], later: [], count: 0 }, 'nothing needs you');
});

test('blocked teammates and tasks get their own cards, unless the inbox already covers them', () => {
  const agents = [
    { id: 'b2', name: 'Builder 2', stage: 'blocked', text: 'Waiting for permission' }, // covered by its prompt
    { id: 'qa', name: 'QA', stage: 'blocked', text: 'Needs your answer' }, // covered by its question
    { id: 'cr', name: 'Critic', stage: 'blocked', text: 'Waiting for permission (Captain is handling it)' }, // the Captain answers
    { id: 'b5', name: 'Builder 5', stage: 'error', text: "Couldn't start" },
    { id: 'b6', name: 'Builder 6', stage: 'blocked', text: 'Near its usage limit' },
    { id: 'b7', name: 'Builder 7', stage: 'working' },
    { id: 'b8', name: 'Builder 8', stage: 'blocked', text: 'stuck' }, // has a blocked task: one card, for the task
  ];
  const tasks = [{ id: 'k1', title: 'Fix login', status: 'blocked', agentId: 'b8', blockedReason: 'needs an API key', createdAt: 7 }, { id: 'k2', status: 'doing', agentId: 'b7' }];
  const r = A.arrange({ inbox, agents, tasks, captainHandles: ['cr'] });
  const blocked = r.urgent.filter((i) => i.tier === 0).map((i) => i.id);
  assert.deepEqual(blocked.sort(), ['ba:b5', 'ba:b6', 'bt:k1', 'q1'].sort());
  assert.equal(r.urgent.find((i) => i.id === 'bt:k1').x.blockedReason, 'needs an API key');
  assert.equal(r.count, 9);
  const withError = A.arrange({ inbox: [{ kind: 'error', id: 'b5', at: 1, x: { id: 'b5' } }], agents });
  assert.equal(withError.urgent.filter((i) => i.x.id === 'b5' || i.id === 'b5').length, 1, 'an agent that failed to start shows once');
});

test('team cards follow rank, not status: blocked teammates are surfaced by Needs you instead', () => {
  assert.equal(A.teamOrder, undefined);
  assert.equal(A.TIER_LABEL.length, 3);
});
