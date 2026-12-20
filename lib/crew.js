// The Crew view's model: who is waiting on whom, and who is blocked by whom, derived from live state only.
// No chain-of-command lines: a link exists only for a real, open problem.
//   wait (orange): an open permission request (to you or to the Captain it is routed to), a question for
//                  you, a task waiting in a review stage (on you, the Captain, a lead or its reviewer), an
//                  open merge request (on you), a usage limit (on you).
//   bad (red):     a blocked task (on the teammate named in its reason, else whoever blocked it, else you),
//                  a teammate that couldn't start (on you).
// Pure: the server's snapshot in, rows / cards / links / the Captain's queue out (the browser draws it).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./rank'));
  else root.KeelCrew = factory(root.KeelRank);
}(typeof self !== 'undefined' ? self : this, (RANK) => {
  const YOU = 'you';
  const parked = (t) => t.status === 'review' && (t.stage === 'integrate' || t.stage === 'integrated'); // a finished slice
  const QUEUE_LATE_MS = 5 * 60 * 1000;
  const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // The teammate a blocked task waits on: one named in its reason (not its owner), else who blocked it.
  function blockerOf(t, team) {
    const others = team.filter((x) => x.id !== t.agentId);
    const reason = String(t.blockedReason || '');
    const named = others
      .map((x) => ({ x, at: reason.search(new RegExp(`(^|[^\\w])${esc(x.name)}(?![\\w])`, 'i')) }))
      .filter((m) => m.at >= 0).sort((p, q) => p.at - q.at)[0];
    if (named) return named.x.id;
    const by = String(t.blockedBy || (/^blocked by (.+)$/i.exec(reason) || [])[1] || '').trim();
    const byMate = others.find((x) => x.name.toLowerCase() === by.toLowerCase());
    return byMate ? byMate.id : YOU;
  }
  function since(list) { const v = list.map((x) => x.since).filter(Boolean); return v.length ? Math.min(...v) : null; }
  function ago(ms) {
    if (ms == null || ms < 0) return '';
    const m = Math.floor(ms / 60000);
    if (m < 1) return 'now';
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
  }

  // H12: is there work left in the project's current goal that this teammate could take? A task nobody works on yet, or,
  // for someone who had no part in the goal so far, anything still being built (it could be split). Reviewers and QA
  // never wait for a task: what they check comes to them by itself (H8).
  function openWorkFor(a, tasks) {
    if (a.roleKey === 'reviewer' || a.roleKey === 'qa') return false;
    const work = tasks.filter((t) => !t.top && !t.integration && ['todo', 'doing', 'blocked'].includes(t.status) && t.agentId !== a.id);
    if (work.some((t) => t.status === 'todo')) return true;
    const goals = new Set(work.map((t) => t.parentId || null));
    return work.length > 0 && !tasks.some((t) => t.agentId === a.id && t.status !== 'cancelled' && goals.has(t.parentId || null));
  }

  function computeCrew({ agents = [], prompts = [], tasks = [], questions = [], merges = [], now = Date.now() } = {}) {
    const team = RANK.sort(agents);
    const byId = new Map(team.map((a) => [a.id, a]));
    const captain = team.find((a) => a.level === 'manager') || null;
    const leads = team.filter((a) => a.level === 'lead');
    const links = [];
    const add = (from, to, kind, why, at, ref) => {
      if (!byId.has(from) || (to !== YOU && !byId.has(to)) || from === to) return;
      links.push({ from, to, kind, why, since: at || null, ref: ref || null });
    };
    for (const p of prompts) {
      if (p.status !== 'open') continue;
      // A lead or the Captain answers low-risk requests (approverId); the rest are yours.
      const to = p.routedTo !== 'human' && p.approverId && byId.has(p.approverId) ? p.approverId
        : p.routedTo === 'captain' && captain && captain.id !== p.agentId ? captain.id : YOU;
      add(p.agentId, to, 'wait', p.kind === 'login' ? `Sign-in: ${p.question}` : `Permission: ${p.question}`, p.at, { prompt: p.id });
    }
    for (const q of questions) if (q.status === 'open') add(q.agentId, YOU, 'wait', `Question: ${q.text}`, q.at, { question: q.id });
    for (const t of tasks) {
      if (!t.agentId) continue;
      if (t.status === 'review') {
        const at = t.stageAt || t.reviewRequestedAt || t.at;
        let to = null;
        // Critic and QA come before the approval: until they have posted, they are who it waits on (F6).
        const checks = (t.checks || []).filter((id) => byId.has(id));
        if (checks.length) { for (const id of checks) add(t.agentId, id, 'wait', `Review: ${t.title}`, at, { task: t.id, check: true }); continue; }
        if (t.stage === 'human' || t.stage === 'merge') to = YOU;
        else if (t.stage === 'manager') to = captain ? captain.id : YOU;
        else if (t.stage === 'reviewer') to = t.reviewerId && byId.has(t.reviewerId) ? t.reviewerId : null;
        else if (t.stage === 'lead') { const l = leads.find((x) => x.id !== t.agentId); to = l ? l.id : null; }
        if (to) add(t.agentId, to, 'wait', `Review: ${t.title}`, at, { task: t.id });
      } else if (t.status === 'blocked') add(t.agentId, blockerOf(t, team), 'bad', `Blocked: ${t.title}${t.blockedReason ? ` (${t.blockedReason})` : ''}`, t.blockedAt || t.stageAt || t.assignedAt || t.at, { task: t.id });
    }
    for (const m of merges) if (m.status === 'open' && !(m.kind === 'final' && m.taskId)) for (const id of m.kind === 'final' ? (m.branches || []).map((b) => b.agentId) : [m.agentId]) add(id, YOU, 'wait', `Merge: ${m.title || 'its branch'}`, m.at, { merge: m.id });
    for (const a of team) {
      if (a.status === 'error') add(a.id, YOU, 'bad', `Couldn't start: ${a.lastError || 'unknown error'}`, a.lastStartedAt || null, { agent: a.id });
      else if (a.limitHit) add(a.id, YOU, 'wait', `Usage limit: ${a.limitHit}`, null, { agent: a.id });
    }

    const name = (id) => (id === YOU ? 'you' : (byId.get(id) || {}).name || 'someone');
    const nodes = {};
    for (const a of team) {
      const out = links.filter((l) => l.from === a.id);
      const bad = out.filter((l) => l.kind === 'bad');
      const wait = out.filter((l) => l.kind === 'wait');
      const doing = tasks.find((t) => t.agentId === a.id && t.status === 'doing');
      const review = tasks.find((t) => t.agentId === a.id && t.status === 'review' && !parked(t)); const slice = tasks.find((t) => t.agentId === a.id && parked(t));
      const blockedTask = tasks.find((t) => t.agentId === a.id && t.status === 'blocked');
      let state; let text;
      if (bad.length) { state = 'blocked'; const s = since(bad); text = `Blocked by ${name(bad[0].to)}${s ? ` · ${ago(now - s)}` : ''}`; }
      else if (wait.length) {
        const first = wait.slice().sort((p, q) => (p.since || now) - (q.since || now))[0];
        state = review && first.ref && first.ref.task === review.id ? 'review' : 'waiting';
        const s = since(wait);
        const by = wait.filter((l) => l.ref && l.ref.check && l.ref.task === (first.ref || {}).task).map((l) => name(l.to));
        text = `Waiting on ${by.length ? `${by.join(' and ')}'s review` : name(first.to)}${s ? ` · ${ago(now - s)}` : ''}`;
      } else if (review) { state = 'review'; text = 'In review'; }
      else if (a.paused) { state = 'idle'; text = 'Paused'; }
      else if (!a.live && !a.queued) { state = 'idle'; text = 'Stopped'; }
      else if (a.working) { state = 'working'; text = doing ? `${doing.top ? 'Managing' : 'Working on'} ${doing.title}` : 'Working'; }
      else { state = 'idle'; text = doing && doing.top ? `Managing ${doing.title}` : doing ? `Idle on ${doing.title}` : slice ? (slice.stage === 'integrated' ? 'Slice merged, in review' : 'Slice finished, waits for the others') : 'Ready for a task'; }
      const waitingOnMe = [...new Set(links.filter((l) => l.to === a.id).map((l) => l.from))];
      nodes[a.id] = { id: a.id, state, text, task: doing ? doing.title : review ? review.title : blockedTask ? blockedTask.title : null, owes: waitingOnMe.length, waitingOnMe, out: out.length };
    }
    const waitingOnYou = [...new Set(links.filter((l) => l.to === YOU).map((l) => l.from))];
    nodes[YOU] = { id: YOU, state: waitingOnYou.length ? 'waiting' : 'idle', owes: waitingOnYou.length, waitingOnMe: waitingOnYou,
      text: waitingOnYou.length ? `${waitingOnYou.length} waiting on you` : 'Nothing needs you' };

    const rows = [
      { key: 'you', label: 'You', ids: [YOU] },
      { key: 'command', label: 'Captain', ids: team.filter((a) => RANK.row(a) === 0).map((a) => a.id) },
      { key: 'leads', label: 'Leads & reviewers', ids: team.filter((a) => RANK.row(a) === 1).map((a) => a.id) },
      { key: 'crew', label: 'Crew', ids: team.filter((a) => RANK.row(a) === 2).map((a) => a.id) },
    ].filter((r) => r.ids.length);

    // The Captain's queue: what is waiting on the Captain, then teammates with nothing to do while work is left for them.
    const queue = [];
    if (captain) {
      for (const l of links.filter((x) => x.to === captain.id)) queue.push({ agentId: l.from, text: `${name(l.from)}: ${l.why}`, since: l.since, late: !!l.since && now - l.since > QUEUE_LATE_MS, ref: l.ref });
      for (const a of team) {
        if (a.id === captain.id || a.paused || !a.live) continue;
        const n = nodes[a.id];
        if (n.state === 'idle' && !n.task && openWorkFor(a, tasks)) queue.push({ agentId: a.id, text: `${a.name} has no task`, since: a.lastActivityAt || null, late: !!a.lastActivityAt && now - a.lastActivityAt > QUEUE_LATE_MS, ref: { agent: a.id } });
      }
      queue.sort((p, q) => (p.since || now) - (q.since || now));
    }
    return { rows, nodes, links, queue, captainId: captain ? captain.id : null, order: team.map((a) => a.id) };
  }
  return { computeCrew, openWorkFor, blockerOf, ago, YOU, QUEUE_LATE_MS };
}));
