// The sidebar with projects, tasks, agents and documents, and opening what is in it.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- project tree (shared sidebar, both views) ----------
// Projects → groups (Tasks, Agents, Docs, Discussions) → the user's folders → items.
// Arrangement rules live in /tree.js (lib/tree.js); this renders them and keeps focus stable.
const T = window.KeelfleetTree;
const EXP_KEY = 'keelfleet-tree-expanded-v1';
const expanded = (() => {
  try { const v = JSON.parse(store.get(EXP_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, b]) => typeof b === 'boolean')) : {}; } catch { return {}; }
})();
const saveExpanded = () => store.set(EXP_KEY, JSON.stringify(expanded)); // write failures are ignored; the in-memory map still works
// Projects are stored by id (as before); groups and folders by their tree key.
const expKey = (key) => (key.startsWith('p:') ? key.slice(2) : key);
const isExpanded = (pid) => (Object.prototype.hasOwnProperty.call(expanded, pid) ? expanded[pid] : pid === projectId);
const isOpenKey = (key, node) => { const k = expKey(key); if (key.startsWith('p:')) return isExpanded(k); return Object.prototype.hasOwnProperty.call(expanded, k) ? expanded[k] : T.openByDefault(node || {}); };
function setExpanded(pid, on) { expanded[pid] = on; saveExpanded(); }
function pruneExpanded() {
  let dirty = false; const has = (pid) => S.projects.some((p) => p.id === pid);
  for (const k of Object.keys(expanded)) { const pid = k.startsWith('n:') ? k.split(':')[1] : k; if (!has(pid)) { delete expanded[k]; dirty = true; } }
  if (dirty) saveExpanded();
}
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const drawerMQ = matchMedia('(max-width: 759px)');
const STAGE = { working: 'Working', idle: 'Idle', blocked: 'Blocked', error: 'Error', stopped: 'Stopped', queued: 'Starting', review: 'In review' };
const agentStage = (a) => { const s = a.plain && a.plain.stage; return STAGE[s] ? s : a.live ? (a.working ? 'working' : 'idle') : 'stopped'; };
const selectedAgentId = () => (view === 'dev' ? (activeTab && activeTab.kind === 'agent' ? activeTab.id : null) : simpleFocus);
const selectedDoc = () => (view === 'dev' && activeTab && activeTab.kind === 'doc' ? activeTab.id : null);
const nodes = new Map(); // tree key -> li, kept across renders so focus and scroll survive updates
let roving = null;
const setText = (n, t) => { if (n.textContent !== t) n.textContent = t; };
const setAttr = (n, k, v) => { if (v === null || v === undefined) { if (n.hasAttribute(k)) n.removeAttribute(k); } else if (n.getAttribute(k) !== v) n.setAttribute(k, v); };
function placeChildren(parent, list) {
  list.forEach((n, i) => { if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] || null); });
  while (parent.children.length > list.length) parent.lastElementChild.remove();
}
const needsLabel = (n) => `${n} ${n === 1 ? 'needs' : 'need'} you`;

// Docs are listed by the server on demand (they live on disk), cached briefly per project.
const docsCache = {}; // pid -> { at, list, loading }
function wantDocs(pid) {
  const c = docsCache[pid];
  if (c && (c.loading || Date.now() - c.at < 30000)) return;
  docsCache[pid] = { at: c ? c.at : 0, list: c ? c.list : null, loading: true };
  api('GET', `/api/projects/${pid}/docs`).then((list) => { docsCache[pid] = { at: Date.now(), list, loading: false }; renderTree(); })
    .catch(() => { docsCache[pid] = { at: Date.now(), list: (c && c.list) || [], loading: false }; });
}

function rowButton(label, aria, onclick) { return el('button', { type: 'button', class: 'icon tact', tabindex: '-1', 'aria-label': aria, title: aria, onclick: (e) => { e.stopPropagation(); onclick(); } }, label); }

const containerItems = new Map(); // container tree key -> item keys (local) in the order shown
function visibleAncestor(key) {
  let n = key && nodes.get(key);
  while (n && n.closest('ul[role=group][hidden]')) n = n.dataset.parent ? nodes.get(n.dataset.parent) : null;
  return n || null;
}
const visibleItems = () => [...$('#tree').querySelectorAll('li[data-key]')].filter((li) => !li.closest('ul[role=group][hidden]'));
function focusItem(li) {
  roving = li.dataset.key; for (const n of nodes.values()) setAttr(n, 'tabindex', n === li ? '0' : '-1');
  li.focus({ preventScroll: true }); li.firstElementChild.scrollIntoView({ block: 'nearest' });
}
function toggleKey(key, on) {
  const li = nodes.get(key); const k = expKey(key);
  const cur = li ? li.getAttribute('aria-expanded') === 'true' : false;
  setExpanded(k, on === undefined ? !cur : on); renderTree();
}
function activate(key) {
  const li = nodes.get(key); if (!li) return;
  if (key.startsWith('p:')) { if (selectProject(key.slice(2))) closeDrawer(true); return; }
  const pid = li.dataset.pid; const local = li.dataset.local || '';
  if (local.startsWith('g:') || local.startsWith('f:')) { if (li.hasAttribute('aria-expanded')) toggleKey(key); return; }
  const target = T.openTarget(local); if (!target) return;
  if (target.kind === 'agent') {
    const a = agentById(target.id);
    if (!a || a.projectId !== pid) { // vanished or moved: never substitute another agent
      if (pid && selectProject(pid)) { const p = nodes.get(`p:${pid}`); if (p) focusItem(p); }
      return;
    }
    selectProject(a.projectId); closeDrawer(false);
    if (view === 'dev') openTab({ kind: 'agent', id: target.id }); else focusMate(target.id);
    return;
  }
  if (!selectProject(pid)) return;
  closeDrawer(false);
  if (target.kind === 'task') openTaskDialog(target.id);
  else if (target.kind === 'doc') openDoc(target.path);
  else if (target.kind === 'discussion') openDiscussion(target.id);
}

// Folders: add inside a group, rename, delete (its items go back to the group).
const treeOp = (pid, body) => api('POST', `/api/projects/${pid}/tree`, body);
function newFolder(li) {
  const group = li.dataset.group; const pid = li.dataset.pid;
  const name = prompt(`New folder in ${(T.GROUPS.find((g) => g.key === group) || {}).label || 'this group'}:`); if (!name || !name.trim()) return;
  treeOp(pid, { op: 'folder.add', group, name }).then(() => { setExpanded(`n:${pid}:g:${group}`, true); renderTree(); }).catch(oops);
}
function renameFolder(li) {
  const cur = li.querySelector('.tname').textContent;
  const name = prompt('Rename folder:', cur); if (!name || !name.trim() || name.trim() === cur) return;
  treeOp(li.dataset.pid, { op: 'folder.rename', id: li.dataset.folder, name }).catch(oops);
}
function removeFolder(li) {
  if (!confirm(`Delete the folder "${li.querySelector('.tname').textContent}"? Its items move back to the group; nothing else is deleted.`)) return;
  treeOp(li.dataset.pid, { op: 'folder.remove', id: li.dataset.folder }).catch(oops);
}

// Drag and drop: items move within their own group, into a folder, back to the group, or before another item.
const TREE_MIME = 'application/x-keelfleet-tree';
let treeDrag = null; // { pid, local, group }
function onTreeDragStart(e, li) {
  treeDrag = { pid: li.dataset.pid, local: li.dataset.local, group: li.dataset.group };
  e.dataTransfer.setData(TREE_MIME, li.dataset.local); e.dataTransfer.effectAllowed = 'move';
  li.firstElementChild.classList.add('dragging');
}
function onTreeDragEnd() { treeDrag = null; document.querySelectorAll('#tree .dragging, #tree .drop-on').forEach((n) => n.classList.remove('dragging', 'drop-on')); }
function dropPlan(li) {
  if (!treeDrag || li.dataset.pid !== treeDrag.pid || li.dataset.group !== treeDrag.group || li.dataset.local === treeDrag.local) return null;
  const local = li.dataset.local;
  if (local.startsWith('g:') || local.startsWith('f:')) return { op: 'move', item: treeDrag.local, to: local, shown: (containerItems.get(li.dataset.key) || []).filter((k) => k !== treeDrag.local) }; // at the end
  const containerKey = li.dataset.parent; const container = nodes.get(containerKey);
  const to = container ? container.dataset.local : `g:${treeDrag.group}`;
  const shown = (containerItems.get(containerKey) || []).filter((k) => k !== treeDrag.local);
  return { op: 'move', item: treeDrag.local, to, shown, index: Math.max(0, shown.indexOf(local)) };
}
function onTreeDragOver(e, li) { if (dropPlan(li)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; li.firstElementChild.classList.add('drop-on'); } }
function onTreeDrop(e, li) {
  const plan = dropPlan(li); e.preventDefault(); li.firstElementChild.classList.remove('drop-on');
  const pid = treeDrag && treeDrag.pid; onTreeDragEnd();
  if (plan) treeOp(pid, plan).catch(oops);
}
// Keyboard reorder: Alt+Up / Alt+Down moves an item within its folder or group.
function nudge(li, d) {
  const containerKey = li.dataset.parent; const shown = containerItems.get(containerKey) || [];
  const i = shown.indexOf(li.dataset.local); const j = i + d;
  if (i < 0 || j < 0 || j >= shown.length) return;
  const container = nodes.get(containerKey);
  treeOp(li.dataset.pid, { op: 'move', item: li.dataset.local, to: container.dataset.local, shown: shown.filter((k) => k !== li.dataset.local), index: j }).catch(oops);
}

$('#tree').addEventListener('focusin', (e) => { const li = e.target.closest('li[data-key]'); if (li && li === e.target) { roving = li.dataset.key; for (const n of nodes.values()) setAttr(n, 'tabindex', n === li ? '0' : '-1'); } });

// ---------- opening docs and discussions from the tree ----------
const baseName = (p) => String(p).split('/').pop();
// Developer view: a tab (memory and lessons open their editors). Simple view: a reading dialog.
function openDoc(path) {
  if (view === 'dev') {
    if (path === '.keelfleet/memory.md') return openTab({ kind: 'memory' });
    if (path === '.keelfleet/lessons.md') return openTab({ kind: 'lessons' });
    return openTab({ kind: 'doc', id: path });
  }
  const pre = el('pre', { class: 'doc' }, 'Loading…');
  const edit = path === '.keelfleet/memory.md' ? el('button', { class: 'ghost', onclick: () => { $('#dlg-view').close(); setView('dev'); openTab({ kind: 'memory' }); } }, 'Edit shared memory') : null;
  showViewer(baseName(path), path, [edit ? el('div', { class: 'row' }, edit) : null, pre]);
  const ep = projEpoch;
  api('GET', `/api/projects/${projectId}/doc?path=${encodeURIComponent(path)}`).then((d) => { if (ep === projEpoch) pre.textContent = d.text || '(empty)'; }).catch((e) => { pre.textContent = e.message; });
}
async function loadDoc(path) {
  const box = $('#pane-doc'); const ep = projEpoch;
  box.replaceChildren(el('div', { class: 'muted mono small' }, path), el('pre', { class: 'doc' }, 'Loading…'));
  try { const d = await api('GET', `/api/projects/${projectId}/doc?path=${encodeURIComponent(path)}`); if (ep === projEpoch && activeTab && activeTab.id === path) box.lastElementChild.textContent = d.text || '(empty)'; }
  catch (e) { if (ep === projEpoch) box.lastElementChild.textContent = e.message; }
}
function openDiscussion(id) {
  const q = S.questions.find((x) => x.id === id); if (!q) return;
  const body = [el('div', { class: 'muted small' }, `${q.agentName} asked · ${time(q.at)}`), el('p', { class: 'what' }, q.text)];
  if (q.status === 'open') {
    const input = el('textarea', { rows: 3, placeholder: 'Type your answer', 'aria-label': 'Your answer' });
    const err = el('div', { class: 'err', role: 'alert' });
    body.push(el('form', { onsubmit: (e) => { e.preventDefault(); const t = input.value.trim(); if (!t) return; api('POST', `/api/questions/${q.id}/answer`, { text: t }).then(() => $('#dlg-view').close()).catch((x) => { err.textContent = x.message; }); } },
      input, err, el('div', { class: 'row end' }, el('button', {}, 'Answer'))));
  } else body.push(el('div', { class: 'muted small' }, `You answered${q.answeredAt ? ` · ${time(q.answeredAt)}` : ''}`), el('p', {}, q.answer || ''));
  showViewer(`Question from ${q.agentName}`, q.status === 'open' ? 'Waiting for your answer' : 'Answered', body);
}
function showViewer(title, sub, body) {
  $('#vw-title').textContent = title; $('#vw-sub').textContent = sub || '';
  $('#vw-body').replaceChildren(...[].concat(body));
  if (!$('#dlg-view').open) $('#dlg-view').showModal();
}
$('#vw-close').onclick = () => $('#dlg-view').close();

// Below 760px the sidebar is a drawer opened from the header.
let drawerOpener = null;
const drawerOpen = () => $('#sidebar').classList.contains('open');
function openDrawer() {
  drawerOpener = $('#btn-projects'); $('#sidebar').classList.add('open'); show('#scrim', true); $('#btn-projects').setAttribute('aria-expanded', 'true');
  if (nodes.has(roving)) focusItem(nodes.get(roving)); else $('#btn-add-project').focus();
}
function closeDrawer(restore = true) {
  if (!drawerOpen()) return;
  $('#sidebar').classList.remove('open'); show('#scrim', false); $('#btn-projects').setAttribute('aria-expanded', 'false');
  if (restore && drawerOpener && drawerOpener.isConnected) drawerOpener.focus();
  setTimeout(fitTerm, 30);
}
$('#btn-projects').onclick = () => (drawerOpen() ? closeDrawer() : openDrawer());
$('#scrim').onclick = () => closeDrawer();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawerOpen() && !$('dialog[open]')) { e.preventDefault(); closeDrawer(); } });
drawerMQ.addEventListener('change', () => { closeDrawer(false); setTimeout(fitTerm, 30); });

function focusMate(id) {
  simpleFocus = id; renderTree();
  $('.mate.target')?.classList.remove('target');
  const card = document.querySelector(`.mate[data-agent-id="${CSS.escape(id)}"]`); if (!card) return;
  card.classList.add('target');
  card.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' });
  card.focus({ preventScroll: true });
}
