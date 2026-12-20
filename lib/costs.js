// H7: which teammate costs too much while the goal is still running. Two signs: one teammate took more than a quarter of
// the goal's estimate, or a reviewer took more than twice what a builder took on average. Pure, unit-tested.
const USAGE = require('./usage');

const SHARE = 0.25; const TIMES = 2;
const FLOOR = { cost: 0.25, tokens: 150e3 }; // less than this is never worth a warning
const CHECKERS = ['reviewer', 'qa']; const MANAGERS = ['manager', 'product'];
const val = (x, unit) => (unit === 'cost' ? x.cost || 0 : USAGE.tokens(x));
const show = (n, unit) => (unit === 'cost' ? USAGE.moneyText(n) : `${USAGE.tokenText(n)} tokens`);

// What was spent since the goal began: the rows now, less the rows then (base: { '<agent>|<task>|<model>': row }).
const keyOf = (r) => `${r.a}|${r.t || ''}|${r.m}`;
const snapshot = (rows) => Object.fromEntries(rows.map((r) => [keyOf(r), { ...USAGE.addTo(USAGE.zero(), r) }]));
function since(rows, base = {}) {
  return rows.map((r) => { const was = base[keyOf(r)]; if (!was) return r; const d = { ...r }; for (const k of Object.keys(was)) d[k] = Math.max(0, (Number(r[k]) || 0) - was[k]); return d; }).filter((r) => USAGE.tokens(r) || r.cost);
}
// est: { cost: [low, high] | null, tokens: [low, high] }. rows: the goal's, one per agent, task and model.
// Returns [{ kind: 'share' | 'reviewer', agentId, name, text, reason, fix }].
function warnings({ rows, est }) {
  if (!rows.length) return [];
  const all = USAGE.total(rows); const unit = (!est || est.cost) && all.cost > 0 ? 'cost' : 'tokens'; const out = [];
  const people = USAGE.group(rows, (r) => r.a, (r) => r.an).map((g) => ({ ...g, role: (rows.find((r) => r.a === g.key) || {}).role, spent: val(g, unit) }));
  const builders = people.filter((p) => !CHECKERS.includes(p.role) && !MANAGERS.includes(p.role) && p.spent > 0);
  const average = builders.length ? builders.reduce((s, p) => s + p.spent, 0) / builders.length : 0; const whole = est && est[unit] ? est[unit][1] : 0;
  for (const p of people) {
    if (p.spent < FLOOR[unit]) continue;
    const mine = rows.filter((r) => r.a === p.key); const top = USAGE.reasons(mine)[0]; const most = USAGE.group(mine, (r) => r.t || '', (r) => r.tt || 'no task')[0];
    const reason = `${top ? top.text : 'No single reason stands out.'}${most ? ` Most of it: ${most.label} (${show(val(most, unit), unit)}).` : ''}`; const add = (kind, text) => out.push({ kind, agentId: p.key, name: p.label, text, reason, fix: top ? top.fix : '' });
    if (CHECKERS.includes(p.role) && average && p.spent > TIMES * average) add('reviewer', `${p.label} has used ${show(p.spent, unit)}, ${(p.spent / average).toFixed(1)} times what a builder used on average (${show(average, unit)}).`);
    else if (whole && p.spent > SHARE * whole) add('share', `${p.label} has used ${show(p.spent, unit)}, ${Math.round((p.spent / whole) * 100)}% of the goal's estimate (up to ${show(whole, unit)}).`);
  }
  return out;
}
module.exports = { warnings, snapshot, since, SHARE, TIMES, FLOOR };
