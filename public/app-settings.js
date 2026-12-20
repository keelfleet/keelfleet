// A project's settings, the dialog for a new project, and the menus in the header.
// One of the dashboard's scripts (see app.js): they share their top-level names.
function engineSelect(current, onPick) {
  const sel = el('select', { 'aria-label': 'AI engine', onchange: (e) => { if (e.target.value && e.target.value !== current) onPick(e.target.value); e.target.value = current || ''; } }, // a cancelled change leaves the old one selected (F11)
    current ? null : el('option', { value: '' }, 'choose…'),
    ...Object.entries(S.engines).filter(([k]) => k !== 'shell').map(([k, v]) => el('option', { value: k }, v.label)));
  sel.value = current || ''; return sel;
}
const switchAgent = (a, e) => { if (confirm(`Switch ${a.name} to ${S.engines[e].label}? It restarts on the new engine and continues from a handoff note, in the same branch.`)) api('POST', `/api/agents/${a.id}/engine`, { engine: e }).catch(oops); };
function teamEngineControl() {
  if (!proj()) return null;
  const limited = agents().filter((a) => a.limitHit);
  return el('div', { class: 'row small muted' }, 'Switch the whole team to',
    engineSelect('', (e) => { if (confirm(`Switch every agent to ${S.engines[e].label}? Each restarts on it and continues from its notes and branch.`)) api('POST', `/api/projects/${projectId}/engine`, { engine: e }).catch(oops); }),
    limited.length ? el('span', { class: 'warn' }, `· ${limited.map((x) => x.name).join(', ')} near usage limit`) : null);
}
const captainHandling = () => (S.prompts || []).filter((x) => x.projectId === projectId && x.routedTo !== 'human');
function policyControl() {
  const p = proj(); if (!p) return null;
  const sel = el('select', { 'aria-label': 'Who answers permission requests', onchange: (e) => api('PATCH', `/api/projects/${projectId}`, { policy: { route: e.target.value } }).catch(oops) },
    el('option', { value: 'captain' }, 'the Captain (manager)'), el('option', { value: 'human' }, 'me'));
  sel.value = (p.policy && p.policy.route) || 'captain';
  const n = captainHandling().length;
  return el('div', { class: 'row small muted' }, 'Agents\' permission requests go to', sel, n ? el('span', {}, `· your team is handling ${n} now`) : null,
    el('span', {}, 'Risky ones (installs, downloads, deletes, anything outside the project) always come to you.'));
}
function buildersControl() {
  const p = proj(); if (!p || !p.git) return null;
  const sel = el('select', { id: 'set-builders', 'aria-label': 'How many teammates may build at once', onchange: (e) => api('PATCH', `/api/projects/${projectId}`, { policy: { builders: Number(e.target.value) } }).catch(oops) }, [1, 2, 3, 4, 5, 6, 7, 8].map((n) => el('option', { value: n }, String(n))));
  sel.value = String((p.policy && p.policy.builders) || 3);
  return el('div', { class: 'row small muted' }, 'Building at the same time: at most', sel, el('span', {}, 'More is faster but costs more. Further tasks wait in line.'));
}
// A list you type in the settings (K2, S03). What you typed and didn't save yet stays when the panel is drawn again (F9).
const listDrafts = {}; // field id -> { pid, text }
function listControl({ id, label, list, send, ...more }) {
  const pid = projectId; const draft = listDrafts[id] && listDrafts[id].pid === pid ? listDrafts[id].text : null; const now = list.join(', ');
  const box = el('input', { id, type: 'text', 'data-draft': `${id}:${pid}`, oninput: () => { listDrafts[id] = box.value === now ? null : { pid, text: box.value }; }, value: now, placeholder: 'none', autocomplete: 'off', spellcheck: 'false', 'aria-label': more.aria });
  box.defaultValue = now; if (draft !== null) box.value = draft;
  const err = el('span', { class: 'err', role: 'alert' });
  const save = () => { err.textContent = ''; const sent = box.value; api('PATCH', `/api/projects/${pid}`, { policy: { [send]: sent } }).then(() => { const d = listDrafts[id]; if (d && d.pid === pid && d.text === sent) listDrafts[id] = null; box.defaultValue = sent; }).catch((e) => { err.textContent = e.message; }); };
  return el('div', { class: 'row small muted' }, label, box, el('button', { type: 'button', class: 'ghost', id: `${id}-save`, onclick: save }, 'Save'), err, el('span', {}, more.help));
}
// K2: the secret variables of yours this project's agents may see. Names only, never values.
function envControl() {
  const p = proj(); if (!p) return null; const kept = p.envKept || [];
  return listControl({ id: 'set-env', label: 'Secret variables agents may see', list: (p.policy && p.policy.envAllow) || [], send: 'envAllow', aria: 'Secret environment variables the agents may see, by name',
    help: `Names from your shell, such as ANTHROPIC_API_KEY when your AI tool signs in with one. Applies at an agent's next start.${kept.length ? ` Kept out now: ${kept.slice(0, 8).join(', ')}${kept.length > 8 ? ` and ${kept.length - 8} more` : ''}.` : ''}` });
}
// S03: sandbox mode, and what it may reach.
function sandboxControl() {
  const p = proj(); if (!p) return null; const on = !!(p.policy && p.policy.sandbox); const can = S.sandbox || {};
  const box = el('input', { type: 'checkbox', id: 'set-sandbox', disabled: !on && !can.ok, onchange: (e) => { const want = e.target.checked; api('PATCH', `/api/projects/${p.id}`, { policy: { sandbox: want } }).catch((x) => { e.target.checked = !want; oops(x); }); } }); box.checked = on;
  return el('div', { class: 'small muted' }, el('label', { class: 'row' }, box, 'Sandbox mode'),
    el('span', {}, !can.ok ? `Not available here: ${can.why || 'unknown'}.` : 'Each agent can change only its own working copy and scratch folder, can\'t read your home folder or its teammates\' copies, and reaches only its AI provider. Running agents start again when you switch, with new conversations.'),
    on ? listControl({ id: 'set-hosts', label: 'Hosts agents may also reach', list: p.policy.sandboxHosts || [], send: 'sandboxHosts', aria: 'Hosts the sandboxed agents may also reach', help: 'Such as registry.npmjs.org for installs, or localhost:5432 for a port on this computer. Applies at an agent\'s next start.' }) : null);
}
// The commands you chose "Always allow" for in this project, each with a way to take it back.
function allowedControl() {
  const list = (proj() && proj().allow) || []; if (!list.length) return null;
  return el('details', { class: 'allowed' }, el('summary', {}, `Always allowed commands (${list.length})`),
    el('ul', { class: 'filelist' }, list.map((r) => el('li', {}, el('span', { class: 'mono' }, r.command.slice(0, 200)), ' ', el('button', { type: 'button', class: 'ghost', 'aria-label': `Stop always allowing ${r.command.slice(0, 60)}`, onclick: () => api('DELETE', `/api/projects/${projectId}/allow/${r.id}`).catch(oops) }, 'Remove')))));
}

// RTK (E13): found on this computer or not; Keelfleet shows the install command and never runs it.
let rtkInfo = null; let rtkAsked = false;
function rtkControl() {
  if (!rtkAsked) { rtkAsked = true; api('GET', '/api/rtk').then((r) => { rtkInfo = r; settingsSig = ''; renderSettings(); }).catch(() => { rtkAsked = false; }); }
  const r = rtkInfo; const set = (on) => api('POST', '/api/rtk', { on }).catch(oops).finally(() => { rtkAsked = false; settingsSig = ''; renderSettings(); });
  const box = el('input', { type: 'checkbox', disabled: !r || (!r.installed && !r.on), onchange: (e) => set(e.target.checked) }); box.checked = !!(r && r.on);
  const link = el('a', { href: 'https://github.com/rtk-ai/rtk', target: '_blank', rel: 'noopener' }, 'About RTK');
  const bad = r ? Object.entries(r.errors || {}) : [];
  return el('div', { class: 'small muted rtk' }, el('label', { class: 'row' }, box, 'Compress command output with RTK'),
    !r ? el('span', {}, 'Looking for rtk…') : r.installed ? el('span', {}, `RTK ${r.version || ''} is installed. It covers shell commands only, not the engines' own file tools. Only Keelfleet's teammates use it, from their next start. `, link)
      : el('span', {}, `${r.other ? 'The rtk on your PATH is another program. ' : 'RTK is not installed. '}To use it, run this yourself: `, el('code', {}, r.install), '. ', link, ' ', el('button', { type: 'button', class: 'ghost', onclick: () => { rtkAsked = false; settingsSig = ''; renderSettings(); } }, 'Check again')),
    bad.length ? el('div', { class: 'err' }, bad.map(([e, why]) => `${(S.engines[e] || {}).label || e}: ${why}`).join(' ')) : null);
}

// ---------- usage (E1, E2, E11) ----------
function renderSettings() {
  const sig = projectId + ((proj().policy || {}).route) + ((proj().policy || {}).builders || '') + ((proj().policy || {}).envAllow || []).join() + '/' + [(proj().policy || {}).sandbox, (S.sandbox || {}).ok, ...((proj().policy || {}).sandboxHosts || [])].join() + '/' + (proj().envKept || []).join() + (proj().allow || []).map((r) => r.id).join() + captainHandling().length + agents().map((x) => x.engine + (x.limitHit ? '!' : '')).join() + Object.keys(S.engines).join();
  if (sig === settingsSig) return; settingsSig = sig;
  DR.keep($('#s-settings-body'), () => $('#s-settings-body').replaceChildren(...[policyControl(), buildersControl(), teamEngineControl(), envControl(), sandboxControl(), allowedControl(), rtkControl()].filter(Boolean)), document.activeElement);
}

// ---------- dialogs ----------
const dlgP = $('#dlg-project'), dlgA = $('#dlg-agent');
// New project: a blank one (folder + git repo created by Keelfleet) or an existing folder.
function projectMode() { return (new FormData($('#form-project'))).get('mode') || 'new'; }
function syncProjectDlg() {
  const isNew = projectMode() === 'new';
  $('#pj-path-text').textContent = isNew ? 'Location (optional)' : 'Folder path';
  $('#pj-path').placeholder = isNew ? (S.projectsDir || '~/keelfleet-projects') : '~/code/my-repo';
  $('#pj-path').required = !isNew; $('#pj-name').required = isNew;
  $('#pj-name').placeholder = isNew ? 'e.g. Checkout redesign' : 'Optional: the folder name is used';
  $('#pj-ok').textContent = isNew ? 'Create project' : 'Open folder';
  const where = ($('#pj-path').value.trim() || S.projectsDir || '~/keelfleet-projects').replace(/\/$/, '');
  $('#pj-hint').textContent = isNew ? `Keelfleet creates ${where}/<name> with a git repo and a first commit, so each teammate can work on its own branch.` : 'Ideally a git repo: each teammate then gets its own branch and working copy.';
}
function openProjectDlg(mode = 'new') {
  $('#err-project').textContent = ''; $('#form-project').reset();
  $(`#form-project input[name=mode][value=${mode}]`).checked = true; syncProjectDlg();
  dlgP.showModal(); (mode === 'new' ? $('#pj-name') : $('#pj-path')).focus();
}
$('#form-project').addEventListener('change', syncProjectDlg);
$('#pj-path').addEventListener('input', syncProjectDlg);
$('#btn-add-project').onclick = () => openProjectDlg(); $('#btn-add-project-2').onclick = () => openProjectDlg();
$('#form-project').addEventListener('submit', (e) => {
  if (e.submitter && e.submitter.value === 'cancel') return;
  e.preventDefault(); const f = new FormData(e.target); const isNew = f.get('mode') === 'new';
  const name = String(f.get('name') || '').trim(); const where = String(f.get('path') || '').trim();
  if (isNew && !name) { $('#err-project').textContent = 'Give the project a name.'; $('#pj-name').focus(); return; }
  if (!isNew && !where) { $('#err-project').textContent = 'Enter the folder path.'; $('#pj-path').focus(); return; }
  createProject(isNew ? { create: true, name, path: where || undefined } : { path: where, name: name || undefined })
    .then(() => dlgP.close()).catch((err) => { $('#err-project').textContent = err.message; });
});
// Selects the new project once both the response and a state snapshot with it have arrived.
function createProject(body) { return api('POST', '/api/projects', body).then(adoptProject); }
function adoptProject(p) { closeDrawer(); if (S.projects.some((x) => x.id === p.id)) selectProject(p.id); else pendingProject = p.id; return p; }

// Project settings: rename, review routing, remove.
function openProjectSettings() {
  const p = proj(); if (!p) return;
  setText($('#ps-name-text'), p.name); $('#ps-path').textContent = p.path;
  $('#ps-route').value = (p.policy && p.policy.route) || 'captain';
  $('#ps-err').textContent = ''; $('#ps-save').disabled = false;
  $('#dlg-proj-settings').dataset.pid = p.id;
  $('#dlg-proj-settings').showModal(); $('#ps-rename').focus();
}
$('#btn-proj-settings').onclick = openProjectSettings;
const settingsProject = () => S.projects.find((x) => x.id === $('#dlg-proj-settings').dataset.pid);
$('#ps-relocate').onclick = () => { const p = settingsProject(); if (p) { $('#dlg-proj-settings').close(); relocateProject(p); } };
$('#ps-cleanup').onclick = () => { const p = settingsProject(); if (p) { $('#dlg-proj-settings').close(); openCleanup(p.id); } };
$('#ps-backups').onclick = () => { $('#dlg-proj-settings').close(); openBackups(); };
$('#ps-close').onclick = () => $('#dlg-proj-settings').close();
$('#ps-rename').onclick = () => { const p = settingsProject(); if (p) { $('#dlg-proj-settings').close(); renameProject(p); } };
$('#form-proj-settings').addEventListener('submit', (e) => {
  e.preventDefault(); const pid = $('#dlg-proj-settings').dataset.pid;
  $('#ps-save').disabled = true;
  api('PATCH', `/api/projects/${pid}`, { policy: { route: $('#ps-route').value } })
    .then(() => $('#dlg-proj-settings').close()).catch((err) => { $('#ps-err').textContent = err.message; $('#ps-save').disabled = false; });
});
// L7: shared teammates of a project being removed move to a project you pick, and stay stopped there.
// Returns { moveSharedTo } (empty when there is nothing to ask), or null when you cancel.
function sharedDestination(p) {
  const mates = S.agents.filter((a) => a.projectId === p.id && a.shared); const others = S.projects.filter((x) => x.id !== p.id);
  if (!mates.length || !others.length) return {};
  const names = mates.map((a) => a.name).join(', ');
  if (others.length === 1) return confirm(`${names} ${mates.length > 1 ? 'are' : 'is'} shared and will move to "${others[0].name}", stopped. OK?`) ? { moveSharedTo: others[0].id } : null;
  const pick = prompt(`${names} ${mates.length > 1 ? 'are' : 'is'} shared. Move to which project? They stay stopped there.\n${others.map((x, i) => `${i + 1}. ${x.name}`).join('\n')}`, '1');
  if (pick === null) return null;
  const dest = others[Number(pick) - 1]; if (!dest) { alert('Pick one of the numbers.'); return null; }
  return { moveSharedTo: dest.id };
}
