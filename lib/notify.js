// Browser notifications when something needs the human: which inbox items are new, and what to say about them.
// Only blocked work and approvals notify (tiers 0 and 1 in lib/attention.js), not lessons or usage warnings.
// Shared by the browser (served as /notify.js, window.KeelfleetNotify) and the tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./attention'));
  else root.KeelfleetNotify = factory(root.KeelfleetAttention);
}(typeof self !== 'undefined' ? self : this, (ATT) => {
  const MAX_SEPARATE = 3; // more new items than this at once become one summary notification
  const keyOf = (i) => `${i.kind}:${i.id}`;
  const urgent = (i) => ATT.tierOf(i) < 2;
  const clip = (s, n = 160) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

  // prevSeen: the keys seen last time (null before the first state: what is already there never notifies).
  // items: inbox items of every project, each with projectId and projectName. Returns { fresh, seen }.
  function diff(prevSeen, items) {
    const seen = new Set(items.map(keyOf));
    if (!prevSeen) return { fresh: [], seen };
    return { fresh: items.filter((i) => !prevSeen.has(keyOf(i)) && urgent(i)), seen };
  }

  // What one item says: { title, body }.
  function describe(i) {
    const x = i.x || {};
    switch (i.kind) {
      case 'prompt': return x.kind === 'login' ? { title: `${x.agentName} needs you to sign in`, body: clip(x.question) } : { title: `${x.agentName} asks for permission`, body: clip(x.question) };
      case 'question': return { title: `${x.agentName} has a question`, body: clip(x.text) };
      case 'review': return { title: `"${clip(x.title, 60)}" is ready for your review`, body: clip(x.summary || 'Approve it or send it back.') };
      case 'merge': return { title: `${x.requestedBy} asks to merge ${x.agentName}'s work`, body: clip(x.title) };
      case 'plan': return { title: `${x.byName || 'The Captain'} proposes a plan and a team`, body: clip(x.plan) };
      case 'budget': return { title: 'The budget is used up', body: clip(x.budget && x.budget.stopped && x.budget.stopped.text) };
      case 'cost': return { title: `${x.name} is using a lot of this goal's budget`, body: clip(x.text) };
      case 'error': return { title: `${x.name} couldn't start`, body: clip(x.lastError) };
      default: return { title: 'Something needs you', body: '' };
    }
  }

  // Notifications for the fresh items: [{ title, body, tag, projectId }]. A burst becomes one summary.
  function messages(fresh) {
    if (fresh.length > MAX_SEPARATE) {
      const projects = [...new Set(fresh.map((i) => i.projectName))];
      return [{ title: `${fresh.length} things need you`, body: `In ${projects.join(', ')}. Open Keelfleet to see them.`, tag: 'keelfleet-many', projectId: fresh[0].projectId }];
    }
    return fresh.map((i) => { const d = describe(i); return { title: d.title, body: d.body ? `${i.projectName}: ${d.body}` : i.projectName, tag: `keelfleet-${keyOf(i)}`, projectId: i.projectId }; });
  }

  return { diff, describe, messages, keyOf, MAX_SEPARATE };
}));
