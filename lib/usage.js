// The usage meter: tokens and cost per agent, task and model, from the numbers each engine reports itself.
// Shared by the server, the browser (/usage.js, window.KeelfleetUsage) and tests. Pure: plain data in and out.
//
// A row is one agent + task + model: { a, an, role, e, t, tt, m, input, output, cacheRead, cacheWrite, cost, unpriced,
// turns, small, smallW, chars }. input never includes tokens read from or written to the cache. cost is the engine's
// own estimate in dollars; unpriced counts tokens it gave no price for. chars: command output fed back to the agent.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetUsage = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const TOKENS = ['input', 'output', 'cacheRead', 'cacheWrite'];
  const NUMBERS = [...TOKENS, 'cost', 'unpriced', 'turns', 'small', 'smallW', 'chars'];
  const n = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Number(x) : 0);
  const zero = () => Object.fromEntries(NUMBERS.map((k) => [k, 0]));
  const addTo = (into, x) => { for (const k of NUMBERS) into[k] = (into[k] || 0) + (Number(x[k]) || 0); return into; };
  const tokens = (x) => TOKENS.reduce((s, k) => s + (Number(x[k]) || 0), 0);
  // What a row weighs against the others, also when an engine gives no prices: output costs about five times
  // input, reading the cache a tenth. Used only to compare, never shown as money.
  const weight = (x) => n(x.input) + 5 * n(x.output) + 0.1 * n(x.cacheRead) + 1.25 * n(x.cacheWrite);

  // Engines report running totals per conversation. base: what was counted already ({ id, models, cost }).
  // u: { session, models: { name: { input, …, cost } }, running, cost } where running says the numbers are totals so
  // far, and cost is a running total for the whole conversation (for engines without a price per model).
  // Returns { base, models }: the new base, and what is new since the last report.
  function since(base, u) {
    const old = base && base.id === u.session ? base : { id: u.session, models: {}, cost: 0 };
    const next = { id: u.session, models: { ...old.models }, cost: old.cost || 0 }; const out = {};
    for (const [m, x] of Object.entries(u.models || {})) {
      const now = { input: n(x.input), output: n(x.output), cacheRead: n(x.cacheRead), cacheWrite: n(x.cacheWrite), cost: n(x.cost) };
      const was = u.running ? old.models[m] : null;
      // A total that went down started again from zero (an older CLI after a resume): all of it is new.
      const again = was && Object.keys(now).some((k) => now[k] < (was[k] || 0) - 1e-9);
      const d = was && !again ? Object.fromEntries(Object.keys(now).map((k) => [k, now[k] - (was[k] || 0)])) : now;
      if (u.running) next.models[m] = now;
      if (tokens(d) || d.cost) out[m] = { ...d, unpriced: x.cost == null && u.cost == null ? tokens(d) : 0 };
    }
    if (u.cost != null) { // one price for the conversation: it goes to the model used most in this report
      const total = n(u.cost); const d = total < next.cost - 1e-9 ? total : total - next.cost; next.cost = total;
      const m = Object.keys(out).sort((a, b) => weight(out[b]) - weight(out[a]))[0] || Object.keys(u.models || {})[0] || u.model || 'unknown model';
      if (d > 0) { out[m] = out[m] || { ...zero() }; out[m].cost = (out[m].cost || 0) + d; }
    }
    return { base: next, models: out };
  }

  const MAX_ROWS = 2000;
  // Add numbers to the row of this agent, task and model. who: { agent: { id, name, roleKey, engine }, task }.
  function add(rows, { agent, task }, model, x) {
    const t = task ? task.id : null;
    let r = rows.find((y) => y.a === agent.id && y.t === t && y.m === model);
    if (!r) { r = { a: agent.id, an: agent.name, role: agent.roleKey, e: agent.engine, t, tt: task ? String(task.title).slice(0, 120) : '', m: model, ...zero() }; rows.push(r); }
    r.an = agent.name; r.role = agent.roleKey; r.e = agent.engine; if (task) r.tt = String(task.title).slice(0, 120);
    addTo(r, x);
    // Very old tasks are folded together, so the list stays small and the totals stay right.
    if (rows.length > MAX_ROWS) { const [old] = rows.splice(0, 1); const into = rows.find((y) => y.a === old.a && y.m === old.m && y.t === 'older'); if (into) addTo(into, old); else rows.push({ ...old, t: 'older', tt: 'Older tasks' }); }
    return r;
  }

  const total = (rows) => rows.reduce(addTo, zero());
  const brief = (x) => ({ tokens: tokens(x), cost: x.cost || 0, unpriced: x.unpriced || 0 });
  function group(rows, key, label) {
    const m = new Map();
    for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, { key: k, label: '', ...zero() }); const g = m.get(k); addTo(g, r); g.label = label(r); }
    return [...m.values()].map((g) => ({ ...g, tokens: tokens(g) })).sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
  }
  // Of everything the models read, how much came from the cache (cheap) rather than being sent again.
  const hitRate = (x) => { const read = n(x.input) + n(x.cacheRead) + n(x.cacheWrite); return read ? n(x.cacheRead) / read : null; };

  // Why it was spent: the three biggest reasons, each with a fix. Shares overlap (one token can have two reasons).
  function reasons(rows) {
    const all = total(rows); const w = weight(all); if (!w) return [];
    const list = []; const put = (share, text, fix) => { if (share >= 0.1) list.push({ share: Math.min(1, share), text, fix }); };
    put(0.1 * n(all.cacheRead) / w, 'Long conversations: every step reads the whole history again.', 'Give smaller tasks, so each one starts in a fresh, short conversation.');
    put((n(all.input) + 1.25 * n(all.cacheWrite)) / w, 'Loading new context: briefs, files and command output read for the first time.', 'Name the files that matter in the task, and avoid restarting agents in the middle of one.');
    put(5 * n(all.output) / w, 'Writing and thinking: what the models produced themselves.', 'Lower the effort of teammates with routine work (Edit agent).');
    const cost = (x) => (all.cost ? x.cost / all.cost : weight(x) / w);
    const top = group(rows.filter((r) => /opus|fable|-pro\b|^pro$/i.test(r.m) && !['manager', 'product', 'reviewer'].includes(r.role)), (r) => r.a, (r) => r.an)[0];
    if (top) put(cost(top), `${top.label} does routine work on a top model.`, `Give ${top.label} a mid-range model (Edit agent).`);
    const checks = rows.filter((r) => ['reviewer', 'qa'].includes(r.role));
    if (checks.length) put(cost(total(checks)), 'Reviewing and testing.', 'Keep changes small and low-risk, so one review is enough.');
    put(all.smallW / w, `Short wake-ups: ${all.small} turn${all.small === 1 ? '' : 's'} that produced almost nothing.`, 'Fewer messages to teammates who have nothing to do; stop the ones you no longer need.');
    put(1.25 * (n(all.chars) / 4) / w, 'Long command output fed back to the agents.', 'Have tests and builds print only failures.');
    return list.sort((a, b) => b.share - a.share).slice(0, 3);
  }

  function report(rows) {
    const t = total(rows);
    return { total: { ...t, tokens: tokens(t) }, hitRate: hitRate(t), reasons: reasons(rows), byAgent: group(rows, (r) => r.a, (r) => r.an), byTask: group(rows, (r) => r.t || '', (r) => r.tt || 'No task (briefs, questions, idle talk)'), byModel: group(rows, (r) => r.m, (r) => r.m) };
  }

  // ---------- budgets ----------
  const WARN_AT = 0.8;
  // budget: { limit, unit: 'usd' | 'tokens', from: { tokens, cost } } counts from the moment you set it.
  function budgetState(budget, spent) {
    if (!budget || !n(budget.limit)) return null;
    const from = budget.from || {}; const used = Math.max(0, budget.unit === 'usd' ? spent.cost - n(from.cost) : spent.tokens - n(from.tokens));
    const share = used / budget.limit;
    return { used, limit: budget.limit, unit: budget.unit, share, level: share >= 1 ? 'over' : share >= WARN_AT ? 'warn' : 'ok', left: Math.max(0, budget.limit - used) };
  }
  // Returns { budget } or { error }. null or an empty limit turns the budget off.
  function checkBudget(b) {
    if (b == null || b.limit === '' || b.limit == null) return { budget: null };
    const limit = Number(b.limit); if (!['usd', 'tokens'].includes(b.unit)) return { error: 'A budget is in dollars or in tokens.' };
    if (!Number.isFinite(limit) || limit <= 0 || limit > 1e12) return { error: 'A budget must be a number above zero.' };
    return { budget: { limit: b.unit === 'tokens' ? Math.round(limit) : limit, unit: b.unit } };
  }

  // ---------- words ----------
  const round = (x, d) => String(Number(x.toFixed(d)));
  const tokenText = (x) => (x < 1000 ? String(Math.round(x)) : x < 999500 ? `${round(x / 1000, x < 99500 ? 1 : 0)}k` : `${round(x / 1e6, 2)}M`);
  const moneyText = (x) => (x > 0 && x < 0.01 ? 'under $0.01' : `$${x.toFixed(2)}`);
  // "1.2M tokens · ~$0.84"; a + says some of it has no price.
  function text(x, { short = false } = {}) {
    const t = x.tokens != null ? x.tokens : tokens(x); if (!t && !x.cost) return short ? '' : 'No usage yet';
    const money = x.cost ? `~${moneyText(x.cost)}${x.unpriced ? '+' : ''}` : '';
    return short ? [tokenText(t), money].filter(Boolean).join(' · ') : [`${tokenText(t)} tokens`, money || 'no price'].join(' · ');
  }
  const budgetText = (b) => (b.unit === 'usd' ? `${moneyText(b.used)} of ${moneyText(b.limit)}` : `${tokenText(b.used)} of ${tokenText(b.limit)} tokens`);

  return { since, add, addTo, total, tokens, weight, brief, zero, group, hitRate, reasons, report, budgetState, checkBudget, tokenText, moneyText, text, budgetText, WARN_AT, MAX_ROWS };
}));
