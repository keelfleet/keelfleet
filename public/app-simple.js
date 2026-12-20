// The Simple view: the Crew, its drawer, and what the project is doing.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// Team summary: one quiet line under the project name. Only non-zero counts; blocked stands out.
function renderTeamPulse(list) {
  const counts = list.reduce((acc, a) => {
    // A Captain with a question or request of its own is still managing: the project isn't blocked by it (A7).
    const managing = a.level === 'manager' && a.live && S.tasks.some((t) => t.agentId === a.id && t.top && t.status === 'doing');
    const s = a.statusLine ? (a.statusLine.state === 'error' ? 'blocked' : managing && a.statusLine.state === 'blocked' && ['question', 'permission'].includes((a.statusLine.blocker || {}).kind) ? 'working' : a.statusLine.state) : null;
    if (s) acc[s] = (acc[s] || 0) + 1;
    return acc;
  }, {});
  const parts = [['blocked', 'blocked'], ['working', 'working'], ['review', 'in review'], ['idle', 'idle']].filter(([k]) => counts[k]);
  return el('div', { class: 'team-pulse', role: 'group', 'aria-label': 'Team pulse' },
    el('span', {}, `${list.length} teammate${list.length === 1 ? '' : 's'}`),
    ...parts.map(([k, l]) => el('span', { class: k }, el('i', { 'aria-hidden': 'true' }), `${counts[k]} ${l}`)));
}

// ---------- the project's state: finished, and its demo (A21, A23) ----------
const demoAct = (action, body) => api('POST', `/api/projects/${projectId}/demo${action ? `/${action}` : ''}`, body || {}).catch((e) => {
  if (!(e.data && e.data.needsCommand)) return oops(e);
  const c = prompt(`${e.message}\n\nCommand (it must listen on the PORT variable):`, 'npm start'); if (c && c.trim()) return demoAct('', { command: c.trim() });
  return null;
});
let stateSig = '';
function renderProjectState() {
  const p = proj(); const d = p.demo || {}; const g = p.progress || {}; const pin = p.demoPin;
  const done = g.state === 'completed' && p.finished;
  const sig = JSON.stringify([p.id, g.state, p.finished && p.finished.at, d.status, d.at, d.url, d.error, pin && pin.at, (p.running || []).map((x) => [x.pid, x.port])]);
  if (sig === stateSig) return; stateSig = sig;
  const busy = ['asked', 'starting', 'running', 'approval'].includes(d.status);
  const b = $('#s-demo'); b.textContent = { asked: 'Setting up the demo…', starting: 'Starting the demo…', running: 'Demo running', approval: 'Demo needs your OK' }[d.status] || 'Demo'; b.disabled = busy;
  $('#s-state').hidden = !done; setText($('#s-state'), 'Completed');
  const link = (url) => el('a', { href: url, target: '_blank', rel: 'noopener' }, url);
  const pinned = pin && (pin.text || pin.url || pin.examples) ? el('details', { class: 'demo-pin', open: d.status === 'running' ? true : undefined }, el('summary', {}, `Latest demo · ${time(pin.at)}`),
    pin.notes ? el('p', {}, pin.notes) : null, pin.examples ? [el('h4', {}, 'Try these'), el('pre', { class: 'doc' }, pin.examples)] : null,
    pin.text ? (() => { const m = el('div', { class: 'md' }); m.append(KeelChatMd.render(pin.text, document)); return m; })() : null) : null;
  const run = d.status === 'running' ? el('div', { class: 'state-bar demo', role: 'status' }, el('span', {}, el('b', {}, 'Demo running: '), link(d.url)), el('button', { type: 'button', class: 'ghost', id: 's-demo-stop', onclick: () => demoAct('stop') }, 'Stop'))
    : d.status === 'asked' || d.status === 'starting' ? el('div', { class: 'state-bar', role: 'status' }, el('span', {}, d.status === 'asked' ? 'Demo: the Captain is working out how to run it.' : d.installing ? `Demo: installing its packages (${d.installing}).` : 'Demo: starting it from the main branch…'), el('button', { type: 'button', class: 'ghost', onclick: () => demoAct('stop') }, 'Cancel'))
      : d.status === 'failed' || (d.status === 'stopped' && d.error) ? el('div', { class: 'state-bar bad', role: 'status' }, el('span', {}, el('b', {}, 'The demo stopped: '), d.error, d.output ? el('pre', { class: 'doc' }, d.output) : null), el('button', { type: 'button', class: 'ghost', onclick: () => demoAct('', { ask: true }) }, 'Try again')) : null;
  const fin = done ? (() => { const m = el('div', { class: 'md' }); m.append(KeelChatMd.render(p.finished.text, document)); return el('div', { class: 'state-bar done', role: 'status' }, m); })() : null;
  // F8: programs teammates left running.
  const left = (p.running || []).length ? el('div', { class: 'state-bar running', role: 'status' }, el('div', {}, el('b', {}, 'Still running: '), el('ul', { class: 'filelist' }, p.running.map((x) => el('li', {}, el('span', { class: 'mono' }, x.command), el('span', { class: 'muted small' }, ` ${x.port ? `port ${x.port} · ` : ''}started by ${x.agent} `),
    el('button', { type: 'button', class: 'ghost', 'aria-label': `Stop ${x.command.slice(0, 80)}`, onclick: (ev) => { ev.currentTarget.disabled = true; api('POST', `/api/projects/${p.id}/running/${x.pid}/stop`).catch(oops); } }, 'Stop')))))) : null;
  $('#s-banner').replaceChildren(...[fin, run, left, pinned].filter(Boolean));
}

// ---------- usage (E1, E2, E11) ----------
function renderSimple() {
  const list = agents();
  setText($('#s-title'), proj().name);
  renderProjectState();
  renderNeeds(list);
  renderSettings();
  renderCrew(list);

  const team = $('#s-team');
  // M4: rebuild the team cards only when what they show changed (relative times refresh every 10 s).
  const teamSig = JSON.stringify([projectId, simpleFocus, list.map((a) => ({ ...a, lastOutputAt: 0, tail: '', changes: null })),
    S.tasks.filter((t) => t.projectId === projectId).map((t) => [t.id, t.agentId, t.status, t.doneAt]), Math.floor(Date.now() / 10000)]);
  const teamSame = teamSig === teamSigLast; teamSigLast = teamSig;
  // Remember focus by agent and action, so a state refresh keeps keyboard users on the same card control.
  const ae = document.activeElement; const host = ae && ae.closest ? ae.closest('#s-team .mate') : null;
  const refocus = host ? { id: host.dataset.agentId, act: ae === host ? null : ae.dataset.act } : null;
  if (!teamSame) team.replaceChildren();
  $('#s-pulse').replaceChildren(...(list.length ? [renderTeamPulse(list)] : []));
  const allPaused = list.length > 0 && list.every((a) => a.paused);
  const pa = $('#s-pause-all'); pa.hidden = !list.length; pa.textContent = allPaused ? 'Resume all' : 'Pause all'; pa.dataset.pause = allPaused ? '0' : '1';
  renderBoard();
  if ($('#dlg-task').open) renderTaskComments();
  if (simpleFocus && !list.some((a) => a.id === simpleFocus)) simpleFocus = null;
  if (!teamSame && !list.length) team.append(el('div', { class: 'empty-card' }, el('div', { class: 'empty-icon', 'aria-hidden': 'true' }, '◉'),
    el('div', {}, el('b', {}, 'No teammates yet'), el('p', { class: 'muted' }, 'A good first team is a Manager (the Captain) and a Developer. Add QA or a Researcher later.')),
    el('div', { class: 'row' }, el('button', { onclick: () => openAgentDialog() }, '+ Add a teammate'))));
  const stageIdx = { stopped: -1, idle: 1, working: 1, blocked: 1, review: 2, queued: 0, error: 0 };
  for (const a of teamSame ? [] : list) {
    const st = a.plain || { stage: 'stopped', text: '' }; const stg = agentStage(a);
    const hasTask = S.tasks.some((t) => t.agentId === a.id && t.status !== 'done');
    const doneRecently = S.tasks.some((t) => t.agentId === a.id && t.status === 'done' && Date.now() - (t.doneAt || 0) < 3600e3);
    let idx = hasTask ? Math.max(stageIdx[st.stage] ?? 0, 0) : (doneRecently ? 3 : -1);
    if (hasTask && st.stage === 'stopped') idx = 1;
    const steps = ['Assigned', 'Working', 'Review', 'Done'];
    team.append(droppable(el('div', { class: `mate${a.id === simpleFocus ? ' target' : ''}${stg === 'blocked' || stg === 'error' ? ' is-blocked' : ''}`, 'data-agent-id': a.id, tabindex: '-1', 'aria-label': `${a.name}, ${a.roleLabel}` },
      el('div', { class: 'mate-top' },
        el('div', { class: 'avatar', 'aria-hidden': 'true' }, initials(a.name)),
        el('div', {}, el('div', { class: 'mate-name' }, a.name),
          el('div', { class: 'mate-sub' }, el('span', { class: `tag ${a.level}` }, a.levelLabel), el('span', { class: 'muted small' }, a.roleLabel),
            el('span', { class: `live-dot ${stg}` }), el('span', { class: 'muted small' }, STAGE[stg])),
          el('div', { class: 'mate-model', title: a.engine === 'custom' ? 'Custom command' : 'AI engine and model' }, modelText(a)),
          a.usage && a.usage.tokens ? el('div', { class: 'mate-model mate-usage', title: 'Used so far: tokens and estimated cost' }, US.text(a.usage)) : null)),
      statusLineEl(a),
      el('div', { class: 'plain' }, st.text),
      el('div', { class: 'steps' }, steps.map((s, i) => el('div', { class: `step ${['', '', 'review', 'done'][i]} ${i <= idx ? 'on' : ''}` }))),
      el('div', { class: 'step-labels' }, steps.map((s) => el('span', {}, s))),
      el('div', { class: 'row' },
        el('button', { class: 'ghost', 'data-act': 'details', onclick: () => openSimpleAgent(a.id) }, 'Details'),
        a.live ? el('button', { class: 'ghost', 'data-act': 'message', onclick: () => askMessage(a) }, 'Message')
          : stg === 'queued' ? null // already starting: no Resume, the server queue starts it
            : a.paused ? el('button', { class: 'ghost', 'data-act': 'unpause', onclick: () => act(a.id, 'unpause') }, 'Unpause')
              : el('button', { class: 'ghost', 'data-act': 'start', onclick: () => act(a.id, 'start') }, stg === 'error' || a.status === 'error' ? 'Retry' : 'Resume'),
        a.live || a.queued ? el('button', { class: 'ghost', 'data-act': 'pause', title: 'Stop it and keep it stopped; it gets no new work until unpaused', onclick: () => act(a.id, 'pause') }, 'Pause') : null)), (t) => { const up = C.dropOnAgent(t, a.id); if (up) patchTask(t.id, up); }));
  }
  if (refocus && !teamSame) {
    const c = team.querySelector(`.mate[data-agent-id="${CSS.escape(refocus.id)}"]`);
    const b = c && refocus.act ? c.querySelector(`[data-act="${refocus.act}"]`) : null;
    if (b || c) (b || c).focus({ preventScroll: true }); // falls back to the card if that action is gone (e.g. Pause after a stop)
  }
  const away = S.agents.filter((a) => a.shared && a.projectId !== projectId);
  $('#s-shared').hidden = !away.length;
  $('#s-shared-list').replaceChildren(...away.map((a) => {
    const where = (S.projects.find((p) => p.id === a.projectId) || {}).name || 'another project';
    return el('div', { class: 'shared-mate' }, el('span', { class: 'avatar sm', 'aria-hidden': 'true' }, initials(a.name)),
      el('span', {}, el('b', {}, a.name), el('span', { class: 'muted small' }, ` ${a.roleLabel} · in ${where}`)),
      el('button', { class: 'ghost', title: `Move ${a.name} into ${proj().name}`, onclick: () => moveAgentTo(a, projectId) }, 'Bring here'));
  }));
  const sel = $('#s-task-agent'); const keep = sel.value;
  const mgr = list.find((a) => S.levels[a.level] && S.levels[a.level].canAssign);
  sel.replaceChildren(el('option', { value: '' }, mgr ? `Let ${mgr.name} decide` : 'Choose who…'), ...list.map((a) => el('option', { value: a.id, disabled: !!a.paused }, `${a.name} (${a.roleLabel})${a.paused ? ', paused' : ''}`)));
  sel.value = keep;
  renderFeeds();
}

// ---------- Crew view (Simple): the team by rank, lines only for live problems, chat in a side drawer ----------
const crewUI = KeelCrewUI.create({ onOpen: (a) => openCrewDrawer(a.id), onYou: () => { const h = $('#s-needs-h'); h.setAttribute('tabindex', '-1'); h.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' }); h.focus({ preventScroll: true }); } });
$('#s-crew-main').append(crewUI.node, crewUI.legend);
function setTeamLayout(v) {
  teamLayout = v; store.set('keelfleet-team-layout', v);
  document.querySelectorAll('.layout-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layout === v)));
  if (S && proj()) renderSimple();
}
let crewModel = null;
function renderCrew(list) {
  const crew = teamLayout === 'crew';
  show('#s-crew', crew); show('#s-team', !crew); show('#s-cards-actions', !crew || !list.length);
  if (!crew) return;
  const now = Date.now() + (clockSkew || 0);
  crewModel = KeelCrew.computeCrew({ agents: list, now,
    prompts: S.prompts.filter((p) => p.projectId === projectId), tasks: projectTasks(),
    questions: S.questions.filter((q) => q.projectId === projectId && q.status === 'open'), merges: S.merges.filter((m) => m.projectId === projectId) });
  crewUI.render(crewModel, new Map(list.map((a) => [a.id, a])));
  // The Captain's side panel: message it, pause or resume everyone, add a teammate, and its queue.
  const cap = list.find((a) => a.id === crewModel.captainId);
  show('#cs-msg', !!cap); show('#cs-none', !cap); show('#cs-promote', !cap && list.length > 0);
  if (cap) $('#cs-text').placeholder = cap.live ? `Tell ${cap.name} what you want done. New work goes on the task board.` : `${cap.name} is stopped: it reads your message when it starts`;
  const anyPaused = list.some((a) => a.paused); const anyActive = list.some((a) => !a.paused);
  $('#cs-pause').disabled = !anyActive; $('#cs-resume').disabled = !anyPaused;
  const q = crewModel.queue; const qn = $('#cs-qn'); qn.hidden = !q.length; setText(qn, String(q.length));
  const sig = JSON.stringify(q.map((x) => [x.agentId, x.text, x.late, x.since && Math.floor((now - x.since) / 60000)]));
  if (sig !== $('#cs-queue').dataset.sig) {
    $('#cs-queue').dataset.sig = sig;
    $('#cs-queue').replaceChildren(...(q.length ? q.map((x) => el('li', { class: x.late ? 'late' : '' },
      el('button', { type: 'button', class: 'linkish', onclick: () => openCrewDrawer(x.agentId) }, x.text),
      x.since ? el('span', { class: 'age' }, KeelCrew.ago(now - x.since)) : null))
      : [el('li', { class: 'muted' }, cap ? 'Nothing is waiting on the Captain.' : 'No Captain yet.')]));
  }
  if (crewDrawerAgent) renderCrewDrawer();
}
$('#cs-msg').addEventListener('submit', once($('#cs-msg'), () => {
  const cap = crewModel && agentById(crewModel.captainId); const raw = $('#cs-text').value; const text = raw.trim();
  if (!cap || !text) return null;
  return api('POST', `/api/agents/${cap.id}/send`, { text }).then((r) => { clearSent($('#cs-text'), raw); if (r.task) showUndo(`On the board: "${r.task.title}".`, null, () => api('DELETE', `/api/tasks/${r.task.id}`).catch(oops)); });
}));
$('#cs-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('#cs-msg').requestSubmit(); } });
$('#cs-pause').onclick = () => { if (confirm('Pause every teammate? They stop, and get no new work until resumed.')) api('POST', `/api/projects/${projectId}/pause`, { paused: true }).catch(oops); };
$('#cs-resume').onclick = () => api('POST', `/api/projects/${projectId}/pause`, { paused: false }).catch(oops);
$('#cs-add').onclick = () => openAgentDialog();
$('#cs-promote').onclick = () => openEditAgent(null, { promote: true });
$('#cs-add-captain').onclick = () => openAgentDialog({ captain: true });
$('#s-demo').onclick = () => demoAct('');

// The drawer: one agent's Chat, Terminal, Changes and Notes, over the right side of the Simple view.
let crewDrawerAgent = null; let crewDrawerTab = 'chat'; let crewDrawerOpener = null;
const crewChat = makeChat({ compact: true });
$('#cd-chat').append(crewChat.node);
function openCrewDrawer(id, tab) {
  const a = agentById(id); if (!a) return;
  if (!crewDrawerAgent) crewDrawerOpener = document.activeElement;
  crewDrawerAgent = id;
  show('#crew-drawer', true); document.body.classList.add('crew-drawer-open');
  showCrewTab(tab || (a.chatCapable || a.modeNow === 'chat' ? 'chat' : 'term'));
  renderCrewDrawer();
}
function closeCrewDrawer() {
  if (!crewDrawerAgent) return;
  crewDrawerAgent = null;
  if ($('#cd-term').contains($('#term-host'))) $('#sub-term').prepend($('#term-host'));
  show('#crew-drawer', false); document.body.classList.remove('crew-drawer-open');
  if (crewDrawerOpener && crewDrawerOpener.isConnected) crewDrawerOpener.focus({ preventScroll: true });
  else { const c = document.querySelector('.crew-card'); if (c) c.focus({ preventScroll: true }); }
}
function showCrewTab(tab) {
  crewDrawerTab = tab;
  const a = agentById(crewDrawerAgent); if (!a) return;
  document.querySelectorAll('#cd-tabs button').forEach((b) => { const on = b.dataset.cd === tab; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
  for (const t of ['chat', 'term', 'changes', 'notes']) show(`#cd-${t}`, t === tab);
  if (tab !== 'term' && $('#cd-term').contains($('#term-host'))) $('#sub-term').prepend($('#term-host'));
  if (tab === 'chat') { showChat(crewChat, a); setTimeout(() => crewChat.focus(), 30); }
  if (tab === 'term') {
    $('#cd-term').append($('#term-host'));
    if (!termOpened) { term.open($('#term')); termOpened = true; }
    attach(a.id);
    setTimeout(() => { fitTerm(); term.focus(); }, 40);
  }
  if (tab === 'changes') {
    const c = a.changes;
    $('#cd-changes').replaceChildren(
      c && c.files && c.files.length ? el('ul', { class: 'filelist' }, c.files.slice(0, 60).map((f) => el('li', {}, el('span', { class: `fs ${f.status}` }, f.status), f.path)))
        : el('p', { class: 'muted' }, a.isolate ? 'No file changes yet.' : `${a.name} works directly in the project folder.`),
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'ghost', onclick: () => { const id = a.id; closeCrewDrawer(); setView('dev'); openAgentChanges(id); } }, 'See the diff in the Developer view')));
  }
  if (tab === 'notes') {
    const ep = projEpoch; setText($('#cd-notes-text'), 'Loading…');
    api('GET', `/api/agents/${a.id}/notes`).then((r) => { if (ep === projEpoch && crewDrawerAgent === a.id) setText($('#cd-notes-text'), r.text || 'No notes yet.'); }).catch(oops);
  }
}
document.querySelectorAll('#cd-tabs button').forEach((b) => {
  b.addEventListener('click', () => showCrewTab(b.dataset.cd));
  b.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const all = [...document.querySelectorAll('#cd-tabs button')]; const i = all.indexOf(b);
    const next = all[(i + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]; showCrewTab(next.dataset.cd); next.focus();
  });
});
$('#cd-close').onclick = () => closeCrewDrawer();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && crewDrawerAgent && !$('dialog[open]') && !(document.activeElement && document.activeElement.closest('#cd-term'))) { e.preventDefault(); closeCrewDrawer(); } });
$('#s-pause-all').onclick = () => {
  const pause = $('#s-pause-all').dataset.pause === '1';
  if (pause && !confirm('Pause every teammate? They stop, and get no new work until resumed.')) return;
  api('POST', `/api/projects/${projectId}/pause`, { paused: pause }).catch(oops);
};

function plainEvent(e) { return e.text; }
function renderFeeds() {
  if (!proj()) return;
  const evs = S.events.filter((e) => !e.projectId || e.projectId === projectId).slice(-150).reverse();
  if (view === 'simple') {
    const items = evs.filter((e) => !['memory'].includes(e.kind) || /edited/.test(e.text)).slice(0, 40);
    $('#s-feed').replaceChildren(...(items.length ? items.map((e) => el('li', {}, el('time', {}, time(e.at)), el('span', {}, plainEvent(e)))) : [el('li', { class: 'muted feed-empty' }, 'Nothing has happened yet. What your team does shows up here.')]));
  } else {
    $('#d-feed').replaceChildren(...evs.slice(0, 120).map((e) => el('li', {}, el('time', {}, time(e.at)), el('span', {}, `[${e.kind}] ${e.text}`))));
  }
}

$('#as-close').onclick = () => $('#dlg-agent-simple').close();
