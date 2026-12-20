// Moved folders, clean-up, undo, the trash, backups, deleting a project, and the merge dialog.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- a project's folder moved: relocate it ----------
function renderMissing() {
  const p = proj(); const on = !!(p && p.missing);
  show('#missing-bar', on);
  if (on) setText($('#missing-text'), `The folder of "${p.name}" is missing: ${p.path}. Its agents can't start until you relocate it.`);
}
$('#missing-fix').onclick = () => { const p = proj(); if (p) relocateProject(p); };

// ---------- clean up: worktrees, branches and logs that removed agents left behind ----------
const dlgCu = $('#dlg-cleanup'); let cuPid = null;
const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
$('#cu-close').onclick = $('#cu-cancel').onclick = () => dlgCu.close();
dlgCu.addEventListener('close', () => { cuPid = null; });

// ---------- undo for deletes: a toast right after, and "Restore deleted…" in the palette for 7 days ----------
let toastTimer = null;
let toastRun = null; // an undo that isn't a restore from Recently deleted
function showUndo(text, undoId, run = null) {
  setText($('#toast-text'), text); toastRun = run;
  $('#toast-undo').hidden = !undoId && !run; $('#toast').dataset.undo = undoId || '';
  show('#toast', true); clearTimeout(toastTimer); toastTimer = setTimeout(hideToast, 15000);
}
function hideToast() { clearTimeout(toastTimer); show('#toast', false); }
$('#toast-close').onclick = hideToast;
$('#toast-undo').onclick = () => { const id = $('#toast').dataset.undo; const run = toastRun; toastRun = null; hideToast(); if (run) run(); else if (id) restoreDeleted(id); };

// ---------- recently deleted: everything in the trash, with Restore and Delete now ----------
const TL = window.KeelfleetTrashList;
const dlgTrash = $('#dlg-trash');
function openTrash() { $('#tr-err').textContent = ''; if (!dlgTrash.open) dlgTrash.showModal(); renderTrash(); }
$('#tr-close').onclick = () => dlgTrash.close();
$('#btn-trash').onclick = openTrash;
$('#ps-trash').onclick = () => { $('#dlg-proj-settings').close(); openTrash(); };

// ---------- backups and restore ----------
const dlgBk = $('#dlg-backups');
async function openBackups() {
  $('#bk-err').textContent = ''; if (!dlgBk.open) dlgBk.showModal();
  const list = await api('GET', '/api/backups').catch((e) => { $('#bk-err').textContent = e.message; return []; });
  $('#bk-list').replaceChildren(...(list.length ? list.map((b) => el('li', { class: 'row' }, el('span', {}, time(b.at)), el('span', { class: 'muted small' }, size(b.size)), el('span', { class: 'spacer' }),
    el('button', { type: 'button', class: 'ghost', onclick: () => restoreState({ backup: b.name }, `the backup from ${time(b.at)}`) }, 'Restore'))) : [el('li', { class: 'muted' }, 'No backups yet.')]));
}
$('#bk-close').onclick = () => dlgBk.close();
$('#bk-now').onclick = () => api('POST', '/api/backups').then(openBackups).catch((e) => { $('#bk-err').textContent = e.message; });
$('#bk-import').onclick = () => $('#bk-file').click();
$('#bk-file').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let st; try { st = JSON.parse(await f.text()); } catch { $('#bk-err').textContent = `${f.name} is not a copy of Keelfleet's state (it isn't JSON).`; return; }
  restoreState({ state: st }, `the copy in ${f.name}`);
};

// Delete project: deletes the folder from disk too, so the name must be typed to confirm.
const dlgDel = $('#dlg-proj-delete');
$('#ps-destroy').onclick = () => {
  const p = S.projects.find((x) => x.id === $('#dlg-proj-settings').dataset.pid); if (!p) return;
  dlgDel.dataset.pid = p.id;
  $('#pd-name').textContent = p.name; $('#pd-path').textContent = p.path;
  $('#pd-confirm').value = ''; $('#pd-err').textContent = ''; $('#pd-ok').disabled = true;
  dlgDel.showModal(); $('#pd-confirm').focus();
};
$('#pd-cancel').onclick = () => dlgDel.close();

// Shared teammates: mark shared, move between projects.
function moveAgentTo(a, pid) {
  const to = S.projects.find((p) => p.id === pid); if (!to) return Promise.resolve();
  if (!confirm(`Move ${a.name} to "${to.name}"? Its open tasks here go back to the board, and it starts fresh in "${to.name}".`)) return Promise.resolve();
  return api('POST', `/api/agents/${a.id}/move`, { projectId: pid }).catch(oops);
}
function sharedControls(a) {
  const others = S.projects.filter((p) => p.id !== a.projectId);
  const box = el('input', { type: 'checkbox', checked: a.shared ? true : undefined, onchange: (e) => api('POST', `/api/agents/${a.id}/share`, { shared: e.target.checked }).catch(oops) });
  const move = a.shared && others.length ? el('select', { 'aria-label': `Move ${a.name} to project`, onchange: (e) => { const v = e.target.value; e.target.value = ''; if (v) moveAgentTo(a, v); } },
    el('option', { value: '' }, 'Move to project…'), ...others.map((p) => el('option', { value: p.id }, p.name))) : null;
  return el('div', { class: 'row small' }, el('label', { class: 'check', title: 'A shared teammate can be moved between your projects' }, box, ' Shared'), move);
}

// Merge decision dialog. Cancel, Escape and the backdrop only close it and send nothing.
// The confirm button sends exactly one request per opening; a failure re-enables it for an explicit retry.
const dlgM = $('#dlg-merge');
let mergeAsk = null; // { id, action, sending }
function openMergeDialog(m, action) {
  const p = S.projects.find((x) => x.id === m.projectId);
  const where = p ? `the ${p.name} project` : 'this project';
  mergeAsk = { id: m.id, sig: m.tip || '', action, sending: false };
  $('#mg-title').textContent = action === 'approve' ? `Merge ${m.agentName}'s work?` : `Decline merging ${m.agentName}'s work?`;
  $('#mg-desc').textContent = m.title || '';
  const who = S.agents.find((x) => x.id === m.agentId);
  const base = who && who.baseBranch && who.baseBranch !== 'HEAD' ? who.baseBranch : null;
  $('#mg-dest').textContent = action === 'approve'
    ? `Pick the branch of ${where} to merge into${base ? ` (${m.agentName} started from ${base})` : ''}. A branch that isn't checked out is merged without switching your folder.`
    : `${m.requestedBy} will be told the merge was declined, with your reason if you give one.`;
  const sel = $('#mg-into'); $('#mg-into-wrap').hidden = action !== 'approve'; sel.replaceChildren(); sel.disabled = true;
  if (action === 'approve') {
    api('GET', `/api/agents/${m.agentId}/merge-options`).then((o) => {
      if (!mergeAsk || mergeAsk.id !== m.id || !o.branches || !o.branches.length) return;
      sel.replaceChildren(...o.branches.map((b) => el('option', { value: b }, branchLabel(b, o)))); sel.value = o.target; sel.disabled = false;
    }).catch(() => {});
  }
  $('#mg-note-wrap').hidden = action !== 'decline'; $('#mg-note').value = '';
  $('#err-merge').textContent = '';
  const ok = $('#mg-ok'); ok.disabled = false; ok.className = action === 'approve' ? '' : 'danger';
  ok.textContent = action === 'approve' ? 'Merge' : 'Decline merge';
  dlgM.showModal(); $('#mg-title').focus(); // focus the heading, so a stray Enter never confirms
}
$('#form-merge').addEventListener('submit', (e) => e.preventDefault());
$('#mg-cancel').onclick = () => dlgM.close();
dlgM.addEventListener('click', (e) => { // backdrop click: outside the dialog box
  if (e.target !== dlgM) return; const r = dlgM.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dlgM.close();
});
dlgM.addEventListener('close', () => { if (!dlgM.open) mergeAsk = null; });
