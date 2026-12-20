// Routes for the Captain's team proposals and the cost warnings.
const RISK = require('./risk');
const TEAMPLAN = require('./teamplan');
const { P, A, teamOf, now, ENGINES } = require('./server-state');
const { app } = require('./server-app');
const { pushState, logEvent } = require('./server-push');
const { tell } = require('./server-mail');
const { budgetBlock } = require('./server-usage');
const { acceptGrowth } = require('./server-slices');
const { createAgent } = require('./server-agents');

// { accept: true, roles? } starts the team as proposed, or with the roles you changed; { accept: false, note? } sends it back.
app.post('/api/projects/:id/cost-warnings/:wid/dismiss', (req, res) => {
  const p = P(req.params.id); const w = p && (p.costWarnings || []).find((x) => x.id === req.params.wid); if (!w) return res.status(404).json({ error: 'That warning is gone.' });
  w.status = 'dismissed'; pushState(); res.json({ ok: true });
});
app.post('/api/projects/:id/plans/:planId', (req, res) => {
  const p = P(req.params.id); if (!p) return res.status(404).end();
  const x = (p.teamPlans || []).find((y) => y.id === req.params.planId); if (!x) return res.status(404).json({ error: 'That proposal is gone.' });
  if (x.status !== 'open') return res.status(409).json({ error: 'That proposal was already answered.' });
  const b = req.body || {}; const cap = A(x.by) || RISK.captainOf(teamOf(p.id)); const note = String(b.note || '').trim().slice(0, 2000);
  if (!b.accept) {
    Object.assign(x, { status: 'declined', note, decidedAt: now() });
    if (cap && x.kind === 'grow') tell(cap, `The human said no to ${x.roles[0].name} joining${note ? `: ${note}` : ''}. Go on with the team you have.`);
    else if (cap) tell(cap, `The human did not accept your plan${note ? `: ${note}` : ''}. ${note ? 'Change it and run crew propose again.' : 'Ask what they want instead (crew ask).'}`, false, { step: 'lead' });
    logEvent('plan', `You ${x.kind === 'grow' ? `said no to ${x.roles[0].name} joining` : 'sent the team plan back'}${note ? `: ${note}` : ''}`, { projectId: p.id }); pushState(); return res.json({ ok: true });
  }
  const broke = budgetBlock(p); if (broke) return res.status(409).json({ error: broke });
  if (x.kind === 'grow') return acceptGrowth(p, x, cap, res);
  const r = TEAMPLAN.parseRoles(b.roles !== undefined ? b.roles : x.roles.map((y) => `${y.name}:${y.roleKey}`).join(', '), teamOf(p.id)); if (r.error) return res.status(400).json({ error: r.error });
  const engine = cap && cap.engine !== 'custom' && ENGINES[cap.engine] ? cap.engine : 'claude';
  // They start with their first task, so an idle teammate costs nothing.
  const added = r.roles.filter((y) => !y.have).map((y) => createAgent(p, { name: y.name, roleKey: y.roleKey, engine, mode: cap && cap.mode === 'terminal' ? 'terminal' : undefined }));
  Object.assign(x, { status: 'accepted', roles: r.roles, changed: b.roles !== undefined, note, decidedAt: now() });
  logEvent('plan', `You accepted the team plan: ${TEAMPLAN.rolesText(r.roles)}`, { projectId: p.id });
  if (cap) tell(cap, `The human accepted your plan${x.changed ? ', with a different team' : ''}. Team: ${r.roles.map((y) => y.name).join(', ')}.${note ? ` Their note: ${note}` : ''} Give out the first tasks with crew task add, then end your turn. A teammate starts when it gets a task.`, false, { step: 'lead' });
  pushState(); res.json({ ok: true, added: added.map((a) => a.id) });
});
