// The Developer view: its tabs, and the panes for an agent, the tasks, the memory and the lessons.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- chat (docs/design-chat-view.md): one subscription, shown in the Dev Chat tab or the Crew drawer ----------
const chatEvents = new Map(); // agentId -> events, oldest first
let chatSub = null;
const chats = []; // mounted chat panels
function subscribeChat(agentId) {
  if (chatSub === agentId) return;
  chatSub = agentId; for (const k of [...chatEvents.keys()].slice(0, -12)) if (k !== agentId) chatEvents.delete(k); // P03: opened again, its history is sent again
  if (agentId) wsSend({ type: 'chat-subscribe', agentId });
}
function refreshChats(agentId) { for (const c of chats) if (c.agentId === agentId) c.setEvents(chatEvents.get(agentId) || []); }
function showChat(c, a) { subscribeChat(a.id); c.show(a, chatEvents.get(a.id) || []); }
const switchMode = (a, mode) => api('POST', `/api/agents/${a.id}/mode`, { mode }).catch(oops);
function makeChat(opts = {}) {
  const c = KeelChat.createChat({ api, oops, onAnswer: answerPromptAs, onSwitch: switchMode, onStart: (a) => act(a.id, 'start'),
    onTerminal: (a) => { closeCrewDrawer(); openTab({ kind: 'agent', id: a.id, sub: 'term' }); showSub('term'); }, ...opts });
  chats.push(c); return c;
}
const devChat = makeChat();
$('#sub-chat').append(devChat.node);
$('#open-in').addEventListener('change', () => localStorage.setItem('keelfleet.openIn', $('#open-in').value));

// ---------- terminal (one instance, re-attached per agent) ----------
let termOpened = false; let termAgent = null;
const term = new Terminal({ fontSize: 13, cursorBlink: true, scrollback: 20000, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', theme: { background: '#0c0e12' } });
const fit = new FitAddon.FitAddon(); term.loadAddon(fit);
term.onData((d) => { if (termAgent) for (let i = 0; i < d.length; i += 1e5) wsSend({ type: 'input', data: d.slice(i, i + 1e5) }); }); // a long paste in parts
function fitTerm() {
  if (!termOpened) return;
  const inDrawer = $('#cd-term').contains($('#term-host'));
  if (inDrawer ? $('#crew-drawer').hidden || $('#cd-term').hidden : $('#sub-term').hidden || $('#pane-agent').hidden || $('#dev').hidden) return; try { fit.fit(); wsSend({ type: 'resize', cols: term.cols, rows: term.rows }); } catch { /* hidden */ } }
window.addEventListener('resize', fitTerm);
if (window.ResizeObserver) new ResizeObserver(() => fitTerm()).observe($('#term-host'));
// Message drafts are kept per agent, so a draft typed for one agent is never sent to another.
const drafts = new Map();
$('#send-text').addEventListener('input', () => { if (termAgent) drafts.set(termAgent, $('#send-text').value); });
function attach(agentId) {
  if (agentId !== termAgent) $('#send-text').value = drafts.get(agentId) || '';
  termAgent = agentId; try { if (termOpened && !$('#sub-term').hidden) fit.fit(); } catch { /* hidden */ } wsSend({ type: 'attach', agentId, cols: term.cols, rows: term.rows }); }

// ---------- DEVELOPER VIEW ----------
function renderDev() {
  setText($('#side-proj-name'), proj().name); setAttr($('#side-proj-name'), 'title', proj().name);
  const n = needsYou().count;
  setText(document.querySelector('#d-sections [data-open=inbox] .lbl'), `Needs you${n ? ` (${n})` : ''}`);
  renderTabs(); renderTree(); renderPane(); renderFeeds();
  const live = agents().filter((a) => a.live).length; const needN = needsYou().count;
  $('#statusbar').replaceChildren(el('span', {}, proj().name), el('span', {}, proj().git ? 'git repo' : 'no git: agents share the folder'), el('span', {}, `${live}/${agents().length} agents running`), el('span', {}, needN ? `${needN} need${needN === 1 ? 's' : ''} you` : 'nothing needs you'), el('span', { class: 'spacer' }), el('span', {}, 'Ctrl/⌘+Shift+P: commands'));
}
document.querySelectorAll('#d-sections li').forEach((li) => {
  const go = () => { closeDrawer(false); openTab({ kind: li.dataset.open }); };
  li.addEventListener('click', go); li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
});
$('#d-add-agent').onclick = () => { closeDrawer(false); openAgentDialog(); };
$('#panel-toggle').onclick = () => { $('#panel').classList.toggle('collapsed'); setTimeout(fitTerm, 30); };

const tabKey = (t) => `${t.kind}:${t.id || ''}`;
function openTab(t) {
  if (view !== 'dev') setView('dev');
  if (!tabs.some((x) => tabKey(x) === tabKey(t))) tabs.push(t);
  activeTab = tabs.find((x) => tabKey(x) === tabKey(t));
  if (t.kind === 'agent') {
    const next = t.sub || openIn();
    if (lastPane === tabKey(t) && termAgent === t.id && next !== agentSub) showSub(next);
    agentSub = next;
  }
  inboxSig = '';
  renderDev();
}
function closeTab(t) {
  tabs = tabs.filter((x) => tabKey(x) !== tabKey(t));
  if (activeTab && tabKey(activeTab) === tabKey(t)) activeTab = tabs[tabs.length - 1] || null;
  renderDev();
}
function tabLabel(t) {
  if (t.kind === 'agent') { const a = agentById(t.id); return a ? a.name : 'agent'; }
  if (t.kind === 'doc') return baseName(t.id);
  return { tasks: 'Tasks', inbox: 'Needs you', memory: 'Shared memory', lessons: 'Lessons' }[t.kind];
}
function renderTabs() {
  tabs = tabs.filter((t) => t.kind !== 'agent' || agentById(t.id)?.projectId === projectId);
  if (activeTab && !tabs.includes(activeTab)) activeTab = tabs[0] || null;
  const had = document.activeElement && document.activeElement.dataset.tab;
  $('#tabstrip').replaceChildren(...tabs.map((t) => el('div', { class: `t ${t === activeTab ? 'active' : ''}`, role: 'button', tabindex: '0', 'aria-current': t === activeTab ? 'page' : null, 'data-tab': tabKey(t),
    onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.currentTarget.click(); } }, onclick: () => { activeTab = t; inboxSig = ''; renderDev(); } },
    t.kind === 'agent' ? el('span', { class: `live-dot ${(agentById(t.id) || {}).live ? 'working' : ''}` }) : null, tabLabel(t),
    el('button', { type: 'button', class: 'x', 'aria-label': `Close ${tabLabel(t)}`, onclick: (e) => { e.stopPropagation(); closeTab(t); } }, '×'))));
  if (had) { const n = [...$('#tabstrip').children].find((x) => x.dataset.tab === had); if (n) n.focus(); } // a push redraws the tabs: the keyboard stays where it was (F13)
}

function renderPane() {
  const kind = activeTab ? activeTab.kind : null;
  for (const p of ['agent', 'tasks', 'inbox', 'memory', 'lessons', 'doc']) show(`#pane-${p}`, kind === p);
  show('#welcome', !kind);
  const key = activeTab ? tabKey(activeTab) : null;
  const changed = key !== lastPane; lastPane = key;
  if (kind === 'agent') renderAgentPane(activeTab.id, changed);
  else if (kind === 'tasks') renderTasks();
  else if (kind === 'inbox') { const att = needsYou(); const items = [...att.urgent, ...att.later]; const sig = needsSigOf(items) + ((proj().policy || {}).route) + captainHandling().length + agents().map((x) => x.engine + (x.limitHit ? '!' : '')).join(); if (sig !== inboxSig || changed) { inboxSig = sig; DR.keep($('#pane-inbox'), () => $('#pane-inbox').replaceChildren(el('h3', {}, 'Needs you'), policyControl(), teamEngineControl(), items.length ? el('div', { class: 'card-list' }, items.map((i) => attentionCard(i, true)).filter(Boolean)) : el('p', { class: 'muted' }, 'Nothing needs you right now.')), document.activeElement); } }
  else if (kind === 'memory' && changed) loadMemory();
  else if (kind === 'lessons') { const ls = inboxItems().filter((i) => i.kind === 'lesson').map((i) => i.id).join(); if (changed || ls !== lessonsSig) { lessonsSig = ls; renderLessons(); } } // F10: an answered lesson leaves
  else if (kind === 'doc' && changed) loadDoc(activeTab.id);
}

// ----- agent pane -----
function showSub(which, force) {
  agentSub = which;
  document.querySelectorAll('#agent-subtabs button').forEach((b) => b.classList.toggle('active', b.dataset.sub === which));
  for (const s of ['chat', 'term', 'changes', 'notes', 'role']) show(`#sub-${s}`, s === which);
  const id = activeTab && activeTab.id;
  if (which === 'chat' && agentById(id)) { showChat(devChat, agentById(id)); setTimeout(() => devChat.focus(), 20); }
  if (which === 'term') setTimeout(() => { if (view === 'dev' && termAgent === id && activeTab?.id === id && agentSub === 'term' && !drawerOpen()) { fitTerm(); term.focus(); } }, 20);
  if (which === 'changes') loadChanges(id);
  const ep = projEpoch;
  if (which === 'notes') $('#notes-path').textContent = $('#notes-text').textContent = '';
  if (which === 'notes') api('GET', `/api/agents/${id}/notes`).then((n) => { if (ep !== projEpoch || !activeTab || activeTab.id !== id) return; $('#notes-path').textContent = n.path; $('#notes-text').textContent = n.text; }).catch(oops);
  if (which === 'role') renderRole(id);
}
document.querySelectorAll('#agent-subtabs button').forEach((b) => b.addEventListener('click', () => showSub(b.dataset.sub)));
function openAgentChanges(id) { openTab({ kind: 'agent', id, sub: 'changes' }); showSub('changes'); }

async function renderRole(id) {
  const a = agentById(id); const box = $('#sub-role'); if (box.dataset.agent !== id) box.replaceChildren(el('div', { class: 'muted' }, 'Loading…')); box.dataset.agent = id;
  const ep = projEpoch; const n = await api('GET', `/api/agents/${id}/notes`).catch(() => null);
  if (ep !== projEpoch || a?.projectId !== projectId || !activeTab || activeTab.id !== id) return; // F12
  const role = el('select', { 'aria-label': 'Role' }, Object.entries(S.roles).map(([k, r]) => el('option', { value: k }, r.label))); role.value = a.roleKey;
  const level = el('select', { 'aria-label': 'Level' }, Object.entries(S.levels).map(([k, l]) => el('option', { value: k }, l.label))); level.value = a.level;
  const purpose = el('input', { 'aria-label': 'What it focuses on', value: a.purpose || '', placeholder: 'What should it focus on?' });
  box.replaceChildren(
    el('h3', {}, `${a.name}'s role`),
    el('div', { class: 'row' }, role, level, purpose, el('button', { onclick: () => api('POST', `/api/agents/${id}/role`, { roleKey: role.value, level: level.value, purpose: purpose.value }).then(() => renderRole(id)).catch(oops) }, 'Update role')),
    el('p', { class: 'muted small' }, 'Levels are enforced by Keelfleet: only managers and leads can assign work to other agents or approve it, and nobody can approve their own task.'),
    n ? el('div', { class: 'muted mono small' }, n.rolePath) : null, n ? el('pre', { class: 'doc' }, n.role) : null);
}

$('#send-form').onsubmit = once($('#send-form'), () => {
  const t = $('#send-text').value.trim(); if (!t || !termAgent) return null;
  const target = termAgent; const sent = $('#send-text').value; const ep = projEpoch;
  // On success clear only the draft that was sent: a newer edit, or another agent's draft, is kept.
  return api('POST', `/api/agents/${target}/send`, { text: t }).then(() => {
    if (ep !== projEpoch) return;
    if (drafts.get(target) === sent) drafts.delete(target);
    if (target === termAgent) clearSent($('#send-text'), sent);
  });
});
// Where the work goes: merge into a branch you pick (the start branch first; one that isn't checked out is merged
// without switching your folder), or push the branch and open a pull request on GitHub, GitLab or Bitbucket.
const branchLabel = (b, o) => (b === o.current ? `${b} (checked out)` : b === o.base ? `${b} (started from)` : b);
function act(id, action) { return api('POST', `/api/agents/${id}/${action}`).catch(oops); }

// ----- memory and lessons -----
// Saving sends the text as it was loaded (base), so lines agents added meanwhile are kept. If the file
// was changed some other way, the save is refused: your draft stays, and Reload shows the latest text.
function saveShared(url, box, base, onSaved, status) {
  const sent = box.value;
  return api('PUT', url, { text: sent, base: base() }).then((r) => {
    if (r.merged && box.value !== sent) return status('Saved as it was when you pressed Save. Your team added lines meanwhile, and you typed on: press Save again.');
    if (r.merged) { box.value = r.text; box.dispatchEvent(new Event('input')); }
    onSaved(r.text);
    status(r.merged ? 'Saved. Lines your team added meanwhile were kept below your edits.' : 'Saved.');
  }).catch((e) => {
    if (e.status !== 409) return oops(e);
    const latest = e.data.text;
    status(el('span', {}, 'Changed by your team since you opened it. Your edits are still here; nothing was saved. ',
      el('button', { class: 'ghost', onclick: () => { if (box.value === base() || confirm('Replace your edits with the latest version?')) { box.value = latest; box.dispatchEvent(new Event('input')); onSaved(latest); status('Reloaded the latest version.'); } } }, 'Reload')));
  });
}
async function loadMemory() {
  if (memoryLoaded && $('#memory-text').value !== memoryBase) { $('#memory-status').textContent = 'Not saved yet.'; return; } // F9: coming back to the tab keeps what you typed
  const ep = projEpoch; const m = await api('GET', `/api/projects/${projectId}/memory`).catch(oops); if (!m || ep !== projEpoch) return;
  $('#btn-save-memory').disabled = false;
  $('#memory-path').textContent = m.path; $('#memory-text').value = m.text; memoryBase = $('#memory-text').value; memoryLoaded = true; $('#memory-status').textContent = '';
}
$('#btn-save-memory').onclick = () => {
  const ep = projEpoch;
  const status = (x) => { if (ep === projEpoch) $('#memory-status').replaceChildren(x === 'Saved.' ? 'Saved. Agents see it the next time they read memory.' : x); };
  saveShared(`/api/projects/${projectId}/memory`, $('#memory-text'), () => memoryBase, (t) => { memoryBase = t; }, status);
};

async function renderLessons() {
  const box = $('#pane-lessons'); if (!box.querySelector('h3')) box.replaceChildren(el('div', { class: 'muted' }, 'Loading…')); // drawn again: what you type stays until then
  const ep = projEpoch; const pl = await api('GET', `/api/projects/${projectId}/lessons`).catch(oops); if (!pl || ep !== projEpoch) return;
  const pending = inboxItems().filter((i) => i.kind === 'lesson');
  const roleSel = el('select', { 'aria-label': 'Playbook of which role', 'data-draft': 'playbook' }, Object.entries(S.roles).map(([k, r]) => el('option', { value: k }, r.label)));
  const pbText = el('pre', { class: 'doc' }); const pbPath = el('div', { class: 'muted mono small' });
  const loadPb = () => api('GET', `/api/playbooks/${roleSel.value}`).then((p) => { pbText.textContent = p.text; pbPath.textContent = p.path; });
  roleSel.onchange = loadPb;
  const projText = el('textarea', { 'aria-label': 'Project lessons', rows: 10, spellcheck: 'false', 'data-draft': `lessons:${projectId}` }); projText.defaultValue = lessonsDraft ? lessonsDraft.text : pl.text; let lessonsBase = lessonsDraft ? lessonsDraft.base : pl.text;
  projText.addEventListener('input', () => { lessonsDraft = projText.value === lessonsBase ? null : { text: projText.value, base: lessonsBase }; });
  const lessonsStatus = el('span', { class: 'muted small', role: 'status' });
  DR.keep(box, () => box.replaceChildren(
    el('h3', {}, 'How Keelfleet learns'),
    el('p', { class: 'muted' }, 'Agents propose lessons with crew learn. Approved lessons go either to a role playbook (every future agent in that role, in any project, reads it) or to this project\'s lessons file (in the repo, so the whole team gets it). Nothing is shared outside your machine.'),
    el('h4', {}, `Waiting for approval (${pending.length})`), pending.length ? el('div', { class: 'card-list' }, pending.map((i) => inboxCard(i, true))) : el('p', { class: 'muted small' }, 'None.'),
    el('h4', {}, 'Role playbooks'), el('div', { class: 'row' }, roleSel), pbPath, pbText,
    el('h4', {}, 'Project lessons'), el('div', { class: 'muted mono small' }, pl.path), projText,
    el('div', { class: 'row' }, el('button', { onclick: () => saveShared(`/api/projects/${projectId}/lessons`, projText, () => lessonsBase, (t) => { lessonsBase = t; projText.defaultValue = t; if (lessonsDraft) lessonsDraft = lessonsDraft.text === t ? null : { text: lessonsDraft.text, base: t }; }, (x) => lessonsStatus.replaceChildren(x)) }, 'Save project lessons'), lessonsStatus)), document.activeElement);
  loadPb();
}
