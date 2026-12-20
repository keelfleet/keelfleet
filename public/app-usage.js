// Tokens, costs and budgets.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- usage (E1, E2, E11) ----------
const US = window.KeelfleetUsage;
function renderUsageButton() {
  const p = proj(); const b = $('#btn-usage'); b.hidden = !p; if (!p) return;
  const u = p.usage || {}; const bud = u.budget;
  setText(b, `${US.text(u, { short: true }) || 'Usage'}${bud ? ` · ${Math.round(bud.share * 100)}% of budget` : ''}`);
  b.classList.toggle('warn', !!bud && bud.level === 'warn'); b.classList.toggle('bad', !!bud && bud.level === 'over');
  b.setAttribute('aria-label', `Usage of ${p.name}: ${US.text(u)}${bud ? `. Budget: ${US.budgetText(bud)}` : ''}`);
}
const skillsView = window.KeelfleetSkillsView({ $, el, api, oops, time, project: () => proj(), state: () => S }); $('#btn-skills').onclick = () => skillsView.open();
function usageTable(title, rows, all) {
  const share = (r) => (all.cost ? r.cost / all.cost : r.tokens / (all.tokens || 1));
  return el('div', { class: 'us-table' }, el('table', {}, el('caption', {}, title), el('thead', {}, el('tr', {}, ['', 'Tokens', 'Est. cost', 'Share'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, rows.slice(0, 12).map((r) => el('tr', {}, el('th', { scope: 'row', title: r.label }, r.label), el('td', {}, US.tokenText(r.tokens)), el('td', {}, r.cost ? `${US.moneyText(r.cost)}${r.unpriced ? '+' : ''}` : 'no price'), el('td', {}, `${Math.round(share(r) * 100)}%`))),
      rows.length > 12 ? el('tr', {}, el('td', { colspan: '4', class: 'muted' }, `and ${rows.length - 12} more`)) : null)));
}
const usageSig = () => { const p = S.projects.find((x) => x.id === usageFor); return JSON.stringify([usageFor, p && p.usage, p && p.budget]); };
async function fillUsage(form = false) {
  usageShown = usageSig(); const pid = usageFor; const r = await api('GET', `/api/projects/${pid}/usage`); if (pid !== usageFor) return;
  const p = S.projects.find((x) => x.id === pid); if (!p) return;
  setText($('#us-title'), `Usage · ${p.name}`);
  const t = r.total; const stat = (k, v, hint) => el('div', { class: 'us-stat', title: hint || '' }, el('b', {}, v), el('span', { class: 'muted small' }, k));
  $('#us-body').replaceChildren(...(t.tokens || t.cost ? [
    el('div', { class: 'us-stats' }, stat('tokens in all', US.tokenText(t.tokens)), stat('estimated cost', t.cost ? `${US.moneyText(t.cost)}${t.unpriced ? '+' : ''}` : 'no price', 'The engines\' own estimate, not a bill'),
      stat('since Keelfleet started', US.text(r.session, { short: true }) || '0'), stat('read from the cache', r.hitRate == null ? '–' : `${Math.round(r.hitRate * 100)}%`, 'Cached text costs about a tenth of new text. Higher is better.')),
    r.reasons.length ? el('div', {}, el('h4', {}, 'Where it goes'), el('ol', { class: 'us-why' }, r.reasons.map((x) => el('li', {}, el('b', {}, `${Math.round(x.share * 100)}% `), x.text, el('div', { class: 'muted small' }, `Try: ${x.fix}`))))) : null,
    usageTable('By teammate', r.byAgent, t), usageTable('By task', r.byTask, t), usageTable('By model', r.byModel, t),
    r.rtk ? el('p', { class: 'hint' }, r.rtk.saved ? `RTK saved about ${US.tokenText(r.rtk.saved.saved)} tokens of command output in ${r.rtk.saved.commands} commands since you turned it on (its own estimate, for everything on this computer that uses it).` : 'RTK is on, but it gave no numbers.') : null,
    t.unpriced ? el('p', { class: 'hint' }, `A + means some engines give no price: ${US.tokenText(t.unpriced)} tokens are not in the cost, or in a dollar budget.`) : null,
  ] : [el('p', { class: 'muted' }, 'Nothing measured yet. Numbers appear after a teammate\'s first turn in Chat.')]).filter(Boolean),
    ...(r.terminal.length ? [el('p', { class: 'hint' }, `Not measured, because they run in a terminal: ${r.terminal.join(', ')}.`)] : []));
  if (r.skills.length) $('#us-body').append(el('div', { class: 'us-table', id: 'us-skills' }, el('table', {}, el('caption', {}, 'Skills: what is read with every message'), el('thead', {}, el('tr', {}, ['', 'Skills', 'Tokens'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, r.skills.map((x) => el('tr', { title: x.why || '' }, el('th', { scope: 'row' }, x.name), el('td', {}, String(x.skills.length)), el('td', { class: x.tokens > r.skillLimit ? 'perm-reason' : '' }, x.how === 'brief' ? '0' : String(x.tokens))))))),
    el('p', { class: 'hint' }, `Names and one line each, estimated at four characters a token; the aim is under ${r.skillLimit}.${r.skills.some((x) => x.tool) ? ` Claude Code adds about ${Math.max(...r.skills.map((x) => x.tool))} tokens of its own to describe its Skill tool.` : ''}${r.skills.some((x) => x.how === 'brief') ? ` ${r.skills.filter((x) => x.how === 'brief').map((x) => x.name).join(', ')}: Keelfleet puts the fitting skill in the task instead.` : ''}`));
  setText($('#us-budget-now'), r.budget ? `${US.budgetText(r.budget)} used (${Math.round(r.budget.share * 100)}%).` : 'No budget is set.');
  if (form) { $('#us-limit').value = r.budget ? r.budget.limit : ''; $('#us-unit').value = r.budget ? r.budget.unit : t.cost || !t.tokens ? 'usd' : 'tokens'; }
  $('#us-off').hidden = !r.budget;
}
function openUsage(pid = projectId) {
  usageFor = pid; $('#us-err').textContent = ''; $('#us-body').replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
  if (!$('#dlg-usage').open) $('#dlg-usage').showModal(); $('#us-close').focus(); fillUsage(true).catch(oops);
}
const saveBudget = (budget) => api('PATCH', `/api/projects/${usageFor}`, { budget }).then(() => { $('#us-err').textContent = ''; return fillUsage(true); }).catch((e) => { $('#us-err').textContent = e.message; });
$('#btn-usage').onclick = () => openUsage(); $('#us-close').onclick = () => $('#dlg-usage').close();
$('#form-usage').onsubmit = (e) => { e.preventDefault(); saveBudget({ limit: $('#us-limit').value, unit: $('#us-unit').value }); };
$('#us-off').onclick = () => saveBudget(null);

$('#s-task-form').onsubmit = once($('#s-task-form'), () => {
  const list = agents(); const mgr = list.find((a) => S.levels[a.level] && S.levels[a.level].canAssign);
  const who = $('#s-task-agent').value || (mgr ? mgr.id : '');
  const ep = projEpoch; const raw = $('#s-task-title').value;
  return api('POST', '/api/tasks', { projectId, title: raw.trim(), agentId: who || null }).then(() => { if (ep === projEpoch) clearSent($('#s-task-title'), raw); });
});
$('#s-add-agent').onclick = () => openAgentDialog();
