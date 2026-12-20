// The dialogs for a teammate: model, command, role and level, and adding one.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- model per agent: provider → engine → model (no API keys: each CLI signs in on its own) ----------
const M = window.KeelfleetModels;
// What it runs on now: its own model and effort, or its role's (the server works that out).
const runsText = (a) => { const r = a.runs || {}; return `${r.model || 'default model'}${r.effort ? ` · ${r.effort} effort` : ''}`; };
const modelText = (a) => (a.engine === 'custom' ? a.command : `${a.engineLabel || a.engine} · ${runsText(a)}`);
function wireAI(ids, { custom = false } = {}) {
  const prov = $(ids.prov), eng = $(ids.eng), model = $(ids.model), list = $(ids.list), note = $(ids.note);
  const engines = () => Object.entries(S.engines).filter(([k]) => k !== 'shell' || !custom);
  function fillEngines() { eng.replaceChildren(...engines().map(([k, v]) => el('option', { value: k }, v.label)), custom ? el('option', { value: 'custom' }, 'Custom command…') : null); }
  function fillProviders() { prov.replaceChildren(...M.PROVIDERS.filter((p) => S.engines[p.engine]).map((p) => el('option', { value: p.key }, p.label)), el('option', { value: '' }, 'Other (choose the engine)')); }
  function sync() {
    const e = eng.value; const p = M.providerOf(prov.value);
    const takesModel = !!(S.engines[e] && S.engines[e].models);
    model.disabled = !takesModel; if (!takesModel) model.value = '';
    list.replaceChildren(...(p && p.engine === e ? p.models : M.providersFor(e).flatMap((x) => x.models)).map((m) => el('option', { value: m })));
    model.placeholder = takesModel ? `e.g. ${((p && p.engine === e ? p : M.providersFor(e)[0]) || { models: ['default'] }).models[0]}` : 'This engine has no model setting';
    note.textContent = e === 'custom' ? 'A custom command runs as you type it; put any model flag in the command.'
      : `${p && p.engine === e ? p.auth : takesModel ? `${S.engines[e].label} uses its own sign-in.` : ''} Keelfleet never asks for or stores API keys.`.trim();
  }
  prov.addEventListener('change', () => { const p = M.providerOf(prov.value); if (p) { eng.value = p.engine; eng.dispatchEvent(new Event('engine-set')); } model.value = ''; sync(); });
  eng.addEventListener('change', () => { const g = M.guessProvider(eng.value, model.value); prov.value = g ? g.key : ''; model.value = ''; sync(); });
  model.addEventListener('input', () => { const g = M.guessProvider(eng.value, model.value); if (g && g.engine === eng.value) prov.value = g.key; sync(); });
  return {
    fill(engine, m) { fillEngines(); fillProviders(); eng.value = engine; model.value = m || ''; const g = M.guessProvider(engine, m); prov.value = g ? g.key : ''; sync(); },
    check() { return M.checkModel(model.value); },
  };
}
const agAI = wireAI({ prov: '#ag-provider', eng: '#ag-engine', model: '#ag-model', list: '#ag-model-list', note: '#ag-ai-note' }, { custom: true });
const aiAI = wireAI({ prov: '#ai-provider', eng: '#ai-engine', model: '#ai-model', list: '#ai-model-list', note: '#ai-note' });
let aiAgent = null;
$('#ai-close').onclick = $('#ai-cancel').onclick = () => $('#dlg-ai').close();
$('#form-ai').addEventListener('submit', (e) => {
  e.preventDefault(); const bad = aiAI.check(); if (bad) { $('#ai-err').textContent = bad; $('#ai-model').focus(); return; }
  $('#ai-save').disabled = true;
  api('POST', `/api/agents/${aiAgent}/model`, { engine: $('#ai-engine').value, model: $('#ai-model').value.trim() })
    .then(() => $('#dlg-ai').close()).catch((err) => { $('#ai-err').textContent = err.message; $('#ai-save').disabled = false; });
});

// A small dialog that asks for one line of text and runs submit(value). An error from submit stays in the dialog.
let askRun = null;
function askText({ title, label, value = '', ok = 'Save', hint = '', submit }) {
  askRun = submit;
  $('#ask-title').textContent = title; $('#ask-label').textContent = label; $('#ask-hint').textContent = hint;
  $('#ask-input').value = value; $('#ask-err').textContent = ''; $('#ask-ok').textContent = ok; $('#ask-ok').disabled = false;
  $('#dlg-ask').showModal(); $('#ask-input').focus(); $('#ask-input').select();
}
$('#ask-cancel').onclick = () => $('#dlg-ask').close();
$('#dlg-ask').addEventListener('close', () => { askRun = null; });

// ---------- Edit agent: name, role and level (only you can; no crew command changes them) ----------
let editAgentId = null;
function fillEditAgent(a, preset = {}) {
  editAgentId = a.id;
  $('#ea-title').textContent = `Edit ${a.name}`;
  $('#ea-name').value = a.name;
  $('#ea-role').replaceChildren(...Object.entries(S.roles).map(([k, r]) => el('option', { value: k }, r.label)));
  $('#ea-role').value = a.roleKey;
  $('#ea-level').replaceChildren(...LEVEL_ORDER.filter((k) => S.levels[k]).map((k) => el('option', { value: k }, S.levels[k].label)));
  $('#ea-level').value = preset.level || a.level;
  $('#ea-model').value = a.model || ''; $('#ea-tools').value = a.tools || 'role';
  $('#ea-effort').replaceChildren(el('option', { value: '' }, 'By role'), ...M.EFFORTS.map((x) => el('option', { value: x }, x[0].toUpperCase() + x.slice(1))), el('option', { value: M.CLI_DEFAULT }, 'The CLI\'s own setting'));
  $('#ea-effort').value = a.effort || '';
  fillEngines(a); editAgentHint();
}
// Which of these settings the engine has, and what "by role" means for this teammate.
function editAgentRuns(a) {
  const e = $('#ea-engine').value || a.engine; const moved = e !== a.engine; const eng = S.engines[e] || {};
  const as = { engine: e, roleKey: $('#ea-role').value, level: $('#ea-level').value };
  const role = M.modelFor(as).model; const hard = M.modelFor(as, undefined, 'hard').model; const routine = M.modelFor(as, undefined, 'routine').model; const effort = ['claude', 'codex'].includes(e);
  $('#ea-model').disabled = !eng.models; $('#ea-model').placeholder = eng.models ? (role ? `By role: ${role}${hard !== role ? `, ${hard} for high-risk reviews` : routine !== role ? `, ${routine} for routine steps` : ''}` : 'The CLI\'s own model') : 'Set in the command';
  if (moved && $('#ea-model').dataset.engine !== e) $('#ea-model').value = ''; $('#ea-model').dataset.engine = e;
  $('#ea-model-list').replaceChildren(...[...M.providersFor(e).flatMap((x) => x.models), M.CLI_DEFAULT].map((m) => el('option', { value: m })));
  $('#ea-effort').disabled = !effort; $('#ea-tools-wrap').hidden = e !== 'claude';
  $('#ea-runs').textContent = e === 'custom' ? 'A custom command carries its own model.' : `By role (${S.roles[as.roleKey].label}) it gets ${role || 'the CLI\'s own model'}${effort ? ` at ${M.effortFor(as).effort} effort` : ''}${hard !== role ? `, and ${hard} for work that is high-risk by its content (not its size) or a second look after a FAIL` : ''}${routine !== role ? ` for planning and slicing. Routine steps (handing out work, news, questions, reading a diff, integrating, finishing) run on ${routine}${effort ? ` at ${M.effortFor(as, null, 'routine').effort} effort` : ''} in a short conversation of their own (Chat only)` : ''}.${effort ? ' The Captain can raise the effort of one hard task.' : ` ${eng.label || e} has no effort setting.`}`;
}
// Every engine is listed; the ones that can't run here are greyed out, with the reason.
async function fillEngines(a) {
  const sel = $('#ea-engine'); const custom = a.engine === 'custom' ? [el('option', { value: 'custom' }, 'Custom command')] : [];
  const draw = (st) => {
    const keep = sel.dataset.agent === a.id && sel.value ? sel.value : a.engine;
    sel.replaceChildren(...custom, ...Object.entries(S.engines).filter(([k]) => k !== 'shell').map(([k, v]) => {
      const bad = k !== a.engine && st[k] && !st[k].ok ? st[k].why : ''; return el('option', { value: k, disabled: !!bad || (!st[k] && k !== a.engine) }, `${v.label}${bad ? ` (${bad})` : st[k] || k === a.engine ? '' : ' (checking…)'}`);
    }));
    sel.value = keep; sel.dataset.agent = a.id;
  };
  sel.value = ''; sel.dataset.agent = ''; draw({});
  try { const r = await api('GET', '/api/engines'); if (editAgentId === a.id) { draw(r.engines); editAgentHint(); } } catch { /* the save says what is wrong */ }
}
function editAgentHint() {
  const a = agentById(editAgentId); if (!a) return; editAgentRuns(a);
  const roleChange = $('#ea-level').value !== a.level || $('#ea-role').value !== a.roleKey;
  const e = $('#ea-engine').value;
  if (e && e !== a.engine) { $('#ea-hint').textContent = `${a.name} moves to ${S.engines[e].label}${a.live ? ' once its current turn ends (after half a minute it is interrupted)' : ' the next time it starts'}. It keeps its name, role, tasks, branch and files, and gets a handoff note. Its conversation and model setting stay behind.`; return; }
  $('#ea-hint').textContent = roleChange
    ? `Its role brief is rewritten and the new level's permissions apply at once.${a.live ? ' It restarts on the same conversation to read the new brief.' : ''} Its tasks, reviews, notes, branch and working folder stay as they are.`
    : 'Its notes, branch and working folder stay where they are. It is told its new name.';
}
// promote: open on "Promote someone to Manager": pick the teammate, level preset to Manager.
function openEditAgent(a, { promote = false } = {}) {
  const list = agents();
  if (promote) {
    if (!list.length) { openAgentDialog(); return; }
    $('#ea-who').replaceChildren(...list.map((x) => el('option', { value: x.id }, `${x.name} (${x.roleLabel}, ${x.levelLabel})`)));
    a = a || list.find((x) => x.level === 'lead') || list[0]; $('#ea-who').value = a.id;
  }
  if (!a) return;
  $('#ea-who-wrap').hidden = !promote; $('#ea-err').textContent = ''; $('#ea-save').disabled = false;
  fillEditAgent(a, promote ? { level: 'manager' } : {});
  $('#dlg-edit-agent').showModal(); (promote ? $('#ea-who') : $('#ea-name')).focus();
}
$('#ea-who').onchange = () => { const a = agentById($('#ea-who').value); if (a) fillEditAgent(a, { level: 'manager' }); };
$('#ea-level').onchange = editAgentHint; $('#ea-role').onchange = editAgentHint; $('#ea-engine').onchange = editAgentHint;
$('#ea-cancel').onclick = () => $('#dlg-edit-agent').close(); $('#ea-close').onclick = () => $('#dlg-edit-agent').close();

// ---------- Rename project: the display name only (never the folder, .keelfleet or any branch) ----------
let roleTouched = false, levelTouched = false, inferTimer = null;
// captain: the empty project's "Add a Captain": the same dialog, filled in (A16).
function openAgentDialog({ captain = false } = {}) {
  $('#form-agent').reset(); $('#err-agent').textContent = ''; roleTouched = false; levelTouched = false; sharedTouched = false;
  $('#ag-role').replaceChildren(...Object.entries(S.roles).map(([k, r]) => el('option', { value: k }, r.label)));
  $('#ag-level').replaceChildren(...Object.entries(S.levels).map(([k, l]) => el('option', { value: k }, l.label)));
  agAI.fill('claude', ''); $('#ag-cmd-wrap').hidden = true; $('#ag-model-wrap').hidden = false;
  $('#ag-role').value = captain ? 'manager' : 'general'; $('#ag-level').value = captain ? 'manager' : 'member';
  if (captain) { $('#ag-name').value = 'Captain'; $('#ag-purpose').value = 'Plan the work, assign it and review it'; roleTouched = true; levelTouched = true; $('#ag-shared').checked = true; }
  updateHint(); dlgA.showModal();
}
function updateHint() {
  const l = S.levels[$('#ag-level').value] || {};
  $('#ag-hint').textContent = `${l.label || ''} level: ${l.canAssign ? 'can assign work to teammates and approve their tasks.' : 'does assigned work; finished tasks go to review.'}`;
}
function inferRole() {
  clearTimeout(inferTimer);
  inferTimer = setTimeout(() => {
    if (roleTouched) return;
    api('GET', `/api/roles/infer?name=${encodeURIComponent($('#ag-name').value)}&purpose=${encodeURIComponent($('#ag-purpose').value)}`).then((r) => {
      $('#ag-role').value = r.roleKey; if (!levelTouched) $('#ag-level').value = r.level; updateHint();
    }).catch(() => {});
  }, 250);
}
$('#ag-name').addEventListener('input', inferRole); $('#ag-purpose').addEventListener('input', inferRole);
$('#ag-role').addEventListener('change', () => { roleTouched = true; if (!levelTouched) $('#ag-level').value = S.roles[$('#ag-role').value].level; updateHint(); });
$('#ag-level').addEventListener('change', () => { if (!sharedTouched) $('#ag-shared').checked = $('#ag-level').value === 'manager'; });
let sharedTouched = false; $('#ag-shared').addEventListener('change', () => { sharedTouched = true; });
$('#ag-level').addEventListener('change', () => { levelTouched = true; updateHint(); });
for (const ev of ['change', 'engine-set']) $('#ag-engine').addEventListener(ev, (e) => { $('#ag-cmd-wrap').hidden = e.target.value !== 'custom'; $('#ag-model-wrap').hidden = e.target.value === 'custom'; });
$('#form-agent').addEventListener('submit', (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault(); const f = new FormData(e.target);
  const badModel = agAI.check(); if (badModel) { $('#err-agent').textContent = badModel; $('#ag-model').focus(); return; }
  api('POST', '/api/agents', { model: String(f.get('model') || '').trim(), projectId, name: f.get('name'), purpose: f.get('purpose'), roleKey: f.get('roleKey'), level: f.get('level'), engine: f.get('engine'), command: f.get('command'), isolate: f.get('isolate') === 'on', shared: f.get('shared') === 'on', task: f.get('task') || undefined })
    .then((a) => { dlgA.close(); if (view === 'dev') openTab({ kind: 'agent', id: a.id }); }).catch((err) => { $('#err-agent').textContent = err.message; });
});

$('#btn-bell').onclick = () => { simpleFocus = null; $('.mate.target')?.classList.remove('target'); renderTree(); if (view === 'dev') openTab({ kind: 'inbox' }); else { if (view !== 'simple') setView('simple'); const w = $('#s-needs-wrap'); if (!w.hidden) w.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth' }); else alert('Nothing needs you right now.'); } };
