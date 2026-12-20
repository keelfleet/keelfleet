// Rank order for teammates, used by every list (Simple view, sidebar tree, Developer explorer, Crew view,
// crew team): managers, then leads and reviewers, then members, then juniors. Within a level: by role
// (in the order roles are listed in lib/roles.js), then by when they were added, then by name.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelRank = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const TIERS = { manager: 0, lead: 1, member: 2, junior: 3 };
  // Roles in the order lib/roles.js lists them (kept here so the browser needs no other file).
  const ROLE_ORDER = ['manager', 'product', 'lead', 'reviewer', 'developer', 'junior', 'research', 'qa', 'docs', 'devops', 'general'];
  // The level a teammate sorts under: a reviewer always counts with the leads (reviewers and leads share a row).
  function tier(a) {
    const t = TIERS[a && a.level] ?? TIERS.member;
    return a && a.roleKey === 'reviewer' && t > TIERS.lead && a.level !== 'junior' ? TIERS.lead : t;
  }
  const roleIndex = (k) => { const i = ROLE_ORDER.indexOf(k); return i < 0 ? ROLE_ORDER.length : i; };
  function compare(a, b) {
    return tier(a) - tier(b)
      || roleIndex(a.roleKey) - roleIndex(b.roleKey)
      || (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0)
      || String(a.name || '').localeCompare(String(b.name || ''), undefined, { sensitivity: 'base', numeric: true })
      || String(a.id || '').localeCompare(String(b.id || ''));
  }
  const sort = (list) => (list || []).slice().sort(compare);
  // The Crew view's rows below "You": Captain and managers, leads and reviewers, then the crew.
  const row = (a) => Math.min(tier(a), 2);
  return { compare, sort, tier, row, TIERS, ROLE_ORDER };
}));
