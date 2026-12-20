// What needs the human, ranked for the Simple view: blocked work first, then approvals, then the rest.
// Pure logic, shared by the browser (served as /attention.js, window.KeelfleetAttention) and the tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetAttention = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  // Tier 0: something is stuck until the human acts. Tier 1: an approval is waiting. Tier 2: can wait.
  const TIER = { error: 0, budget: 0, login: 0, question: 0, 'blocked-agent': 0, 'blocked-task': 0, prompt: 1, merge: 1, review: 1, demo: 1, plan: 1, limit: 2, cost: 2, lesson: 2 };
  const TIER_LABEL = ['Blocked', 'Waiting for your approval', 'When you have a moment'];
  const tierOf = (item) => TIER[item.kind === 'prompt' && item.x && item.x.kind === 'login' ? 'login' : item.kind] ?? 2;

  // inbox: the inbox items ({ kind, id, at, x }). agents: [{ id, name, stage, text }] (stage from the plain status).
  // tasks: the project's tasks. captainHandles: ids of agents whose request the Captain is answering.
  // Adds a card for each blocked agent and blocked task the inbox doesn't already cover.
  // Returns { urgent: [...tier 0 and 1, ranked], later: [...tier 2], count } with each item's tier set.
  function arrange({ inbox = [], agents = [], tasks = [], captainHandles = [] }) {
    const covered = new Set(captainHandles);
    for (const i of inbox) {
      if (i.kind === 'prompt') for (const g of i.group || [i.x]) covered.add(g.agentId);
      else if (i.kind === 'question') covered.add(i.x.agentId);
      else if (i.kind === 'error' || i.kind === 'limit') covered.add(i.x.id);
    }
    const extra = [];
    const blockedTasks = tasks.filter((t) => t.status === 'blocked');
    for (const t of blockedTasks) extra.push({ kind: 'blocked-task', id: `bt:${t.id}`, at: t.stageAt || t.createdAt || 0, x: t });
    const withBlockedTask = new Set(blockedTasks.map((t) => t.agentId));
    for (const a of agents) {
      if ((a.stage === 'blocked' || a.stage === 'error') && !covered.has(a.id) && !withBlockedTask.has(a.id)) extra.push({ kind: 'blocked-agent', id: `ba:${a.id}`, at: a.since || 0, x: a });
    }
    const all = [...inbox, ...extra].map((i) => ({ ...i, tier: tierOf(i) }));
    all.sort((a, b) => a.tier - b.tier || (a.at || 0) - (b.at || 0));
    return { urgent: all.filter((i) => i.tier < 2), later: all.filter((i) => i.tier === 2), count: all.length };
  }

  // Team cards: blocked teammates first, then those waiting on review, working, idle, and stopped last.

  return { arrange, tierOf, TIER_LABEL };
}));
