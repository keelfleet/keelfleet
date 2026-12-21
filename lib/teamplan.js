// The Captain's proposal for a goal (E9): which teammates, how big it is, and roughly what it will cost, before anyone
// is started. The human accepts it as it is or with other roles. Pure, unit-tested in test/teamplan.test.js.
const { ROLES, inferRole } = require('./roles');
const { tokens } = require('./usage');
const { nameError } = require('./agentedit');

const SIZES = { small: 1, medium: 3, large: 6 }; // how many pieces of work a builder gets, roughly
Object.setPrototypeOf(SIZES, null);
const MAX_NEW = 8;
const DEFAULT_ROLES = 'Builder'; // a small goal: the Captain and one Builder
const CHECKERS = ['reviewer', 'qa'];
// What one piece of work costs per role when this computer has no history yet: dollars by Claude Code's own estimate,
// and tokens. Measured with scripts/benchmark.js (docs/benchmark.md).
const FIRST_GUESS = { manager: { cost: 0.4, tokens: 450e3 }, checker: { cost: 0.3, tokens: 210e3 }, other: { cost: 0.25, tokens: 250e3 } };

// "Builder, 2 x Developer, Critic" → [{ name, roleKey, have }]. team: who is there already (they are kept, not added).
function parseRoles(text, team = []) {
  const out = []; const taken = new Set(team.map((a) => a.name.toLowerCase())); const used = new Set();
  for (const raw of String(text || '').split(/[,;\n]|\s\+\s/)) {
    let s = raw.trim(); if (!s) continue;
    const m = /^(\d+)\s*[x×]?\s+(.+)$/i.exec(s) || /^(.+?)\s*[x×]\s*(\d+)$/i.exec(s); let n = 1;
    if (m) { const first = /^\d+$/.test(m[1]); n = Number(first ? m[1] : m[2]); s = (first ? m[2] : m[1]).trim(); }
    const [label, key] = s.split(':').map((x) => x.trim()); const roleKey = ROLES[key] ? key : ROLES[label.toLowerCase()] ? label.toLowerCase() : /^critic$/i.test(label) ? 'reviewer' : inferRole(label.replace(/s$/i, ''));
    if (!label || label.length > 60 || n < 1 || n > MAX_NEW) return { error: `I can't read "${raw.trim()}". Write roles like: Builder, Critic, 2 x Developer` };
    for (let i = 0; i < n; i++) {
      const there = team.find((a) => !used.has(a.id) && (a.name.toLowerCase() === label.toLowerCase() || (a.roleKey === roleKey && a.level !== 'manager' && roleKey !== 'general')));
      if (there || (roleKey === 'manager' && team.some((a) => a.level === 'manager'))) { if (there) { used.add(there.id); out.push({ name: there.name, roleKey: there.roleKey, have: true }); } continue; }
      const base = label.replace(/s$/i, '').replace(/^./, (c) => c.toUpperCase()); let name = base; let k = 2; const bad = nameError(base); if (bad) return { error: bad }; // a name Keelfleet uses itself
      while (taken.has(name.toLowerCase())) name = `${base} ${k++}`;
      taken.add(name.toLowerCase()); out.push({ name, roleKey, have: false });
    }
  }
  const add = out.filter((x) => !x.have).length;
  if (add > MAX_NEW) return { error: `That is ${add} new teammates; propose at most ${MAX_NEW}.` };
  return out.length ? { roles: out } : { error: 'Name at least one role, e.g. crew propose "Builder" --plan "1. …"' };
}

const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const kind = (roleKey) => (['manager', 'product'].includes(roleKey) ? 'manager' : CHECKERS.includes(roleKey) ? 'checker' : 'other');
// What one task cost each kind of role so far, from the usage rows of every project.
function history(rows) {
  const per = {};
  for (const r of rows) { if (!r.t) continue; const k = `${r.a}:${r.t}`; const g = per[k] || (per[k] = { kind: kind(r.role), cost: 0, tokens: 0 }); g.cost += r.cost || 0; g.tokens += tokens(r); }
  const out = {};
  for (const k of ['manager', 'checker', 'other']) { const l = Object.values(per).filter((x) => x.kind === k); if (l.length >= 3) out[k] = { cost: median(l.map((x) => x.cost)), tokens: median(l.map((x) => x.tokens)) }; }
  return out;
}
// A range, because goals differ a lot: half to double the middle. priced: whether the engine gives prices.
// captain: count the Captain's part too.
function estimate(roles, size, rows = [], { priced = true, captain = true } = {}) {
  const n = SIZES[size] || SIZES.medium; const h = history(rows); let cost = 0; let toks = 0; let own = 0; let all = 0;
  const builders = roles.filter((r) => kind(r.roleKey) === 'other').length || 1;
  const add = (k, times) => { const v = h[k] || FIRST_GUESS[k]; cost += v.cost * times; toks += v.tokens * times; all++; if (h[k]) own++; };
  if (captain) add('manager', 1);
  for (const r of roles) { const k = kind(r.roleKey); if (k === 'manager') continue; add(k, k === 'checker' ? Math.max(1, n / 2) : Math.max(1, n / builders)); }
  return { cost: priced ? [cost / 2, cost * 2] : null, tokens: [toks / 2, toks * 2], basis: own === all ? 'your own past tasks' : own ? 'partly your own past tasks' : 'a benchmark, not your own work' };
}
const money = (x) => `$${x < 10 ? x.toFixed(2) : Math.round(x)}`;
const toks = (x) => (x < 999500 ? `${Math.round(x / 1000)}k` : `${(x / 1e6).toFixed(1)}M`);
// The numbers alone, kept with the plan to compare the spending with (H7).
const estimateNumbers = (e) => ({ cost: e.cost, tokens: e.tokens });
const estimateText = (e) => `roughly ${e.cost ? `${money(e.cost[0])}–${money(e.cost[1])}, ` : ''}${toks(e.tokens[0])}–${toks(e.tokens[1])} tokens (from ${e.basis})`;
const rolesText = (roles) => roles.map((r) => `${r.name}${r.have ? ' (already here)' : ''}`).join(', ');
module.exports = { estimateNumbers, parseRoles, estimate, estimateText, rolesText, history, SIZES, DEFAULT_ROLES, MAX_NEW };
