/* Keelfleet dashboard: vanilla JS, no build step. Two views over the same state:
   Simple (plain-language team view) and Developer (IDE-style).
   The app-*.js files are ordinary scripts on the same page, so they share their top-level names. They load first; this one has
   the shared state, the connection and the drawing of it all, and starts the page. Code here keeps its indent: tests match its text. */
  // ---------- state ----------
  let S = { projects: [], agents: [], tasks: [], events: [], lessons: [], questions: [], engines: {}, roles: {}, levels: {} };
  let projectId = store.get('keelfleet-project');
  // The two views. A saved value that isn't one of them (for example "undefined" from an old bug) falls back to Simple.
  const VIEWS = ['simple', 'dev'];
  const viewOf = (v) => (VIEWS.includes(v) ? v : 'simple');
  let view = viewOf(store.get('keelfleet-view'));
  if (store.get('keelfleet-view') !== view) store.set('keelfleet-view', view); // repair a bad saved value
  let tabs = []; let activeTab = null; let agentSub = 'term';
  const proj = () => S.projects.find((p) => p.id === projectId);
  // Every list of teammates is in rank order (lib/rank.js): managers, leads and reviewers, members, juniors.
  const agents = () => KeelRank.sort(S.agents.filter((a) => a.projectId === projectId));
  const agentById = (id) => S.agents.find((a) => a.id === id);

  // ---------- status line (one per agent card; duration ticks locally, in the server's clock) ----------
  let clockSkew = 0;

  // ---------- websocket ----------
  let ws = null;
  function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`, ['keelfleet', `key.${TOKEN}`]);
    let opened = false;
    ws.onopen = () => { opened = true; $('#conn').textContent = 'connected'; $('#conn').className = 'pill ok'; if (termAgent) attach(termAgent); if (chatSub) wsSend({ type: 'chat-subscribe', agentId: chatSub }); };
    const used = TOKEN;
    ws.onclose = (e) => {
      if (e.code === 4001 && TOKEN !== used) return void setTimeout(connect, 100); // this tab just changed the token
      $('#conn').textContent = e.code === 4001 ? 'bad token' : 'reconnecting…'; $('#conn').className = 'pill bad';
      if (e.code === 4001) askToken('This tab\'s access token no longer works (it may have been changed).');
      else if (opened) setTimeout(connect, 1500);
      else api('GET', '/api/state').then(() => setTimeout(connect, 1500), (x) => { if (x.message === 'bad token') { $('#conn').textContent = 'bad token'; askToken('This tab\'s access token no longer works (it may have been changed).'); } else setTimeout(connect, 1500); }); // a refused connection doesn't say why
    };
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.type === 'state') { S = { ...msg.state, tasks: msg.state.tasks || (S && S.tasks) || [], events: msg.state.events || (S && S.events) || [] }; /* events arrive one by one, tasks when they changed */ if (S.serverNow) clockSkew = S.serverNow - Date.now(); renderAll(); checkNotify(); renderTrash(); }
      else if (msg.type === 'event') { S.events.push(msg.event); if (S.events.length > 2000) S.events.splice(0, 1000); renderFeeds(); }
      else if (msg.type === 'chat-history') { chatEvents.set(msg.agentId, msg.events || []); refreshChats(msg.agentId); }
      else if (msg.type === 'chat') { const list = chatEvents.get(msg.agentId); if (list) { KeelChat.applyEvent(list, msg.event); if (list.length > 1000) list.splice(0, 500); refreshChats(msg.agentId); } }
      else if (msg.type === 'scrollback' && msg.agentId === termAgent) { term.reset(); term.write(msg.data); }
      else if (msg.type === 'data' && msg.agentId === termAgent) term.write(msg.data);
      else if (msg.type === 'exit' && msg.agentId === termAgent) term.write(`\r\n\x1b[2m[agent exited ${msg.exitCode}]\x1b[0m\r\n`);
    };
  }
  const wsSend = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));

  // ---------- chat (docs/design-chat-view.md): one subscription, shown in the Dev Chat tab or the Crew drawer ----------
  // "Open agents in": which tab an agent opens on in the Developer view (Terminal unless you choose Chat).
  const openIn = () => (localStorage.getItem('keelfleet.openIn') === 'chat' ? 'chat' : 'term');
  $('#open-in').value = openIn();

  // ---------- top-level render ----------
  function renderAll() {
    // A just-added project is selected once both the POST response and a state snapshot containing it have arrived (either order).
    if (pendingProject && S.projects.some((p) => p.id === pendingProject)) { const id = pendingProject; pendingProject = null; selectProject(id); return; }
    if (!proj() && !browsing) { const fallback = S.projects[0] ? S.projects[0].id : null; if (fallback !== projectId) { scopeTo(fallback); if (fallback) store.set('keelfleet-project', fallback); } }
    pruneExpanded();
    renderProjectSwitch();
    if (proj() && !Object.hasOwn(expanded, projectId)) expanded[projectId] = true;
    // The bell counts what needs you, and shows a number only when something does.
    const n = proj() ? needsYou().count : 0; const bc = $('#bell-count');
    bc.hidden = !n; setText(bc, String(n)); $('#btn-bell').classList.toggle('has', !!n);
    $('#btn-bell').setAttribute('aria-label', n ? `Needs you: ${n} waiting` : 'Needs you: nothing right now'); $('#btn-bell').disabled = !proj();
    document.querySelectorAll('.view-seg button').forEach((b) => {
      const selected = b.dataset.view === view;
      b.classList.toggle('on', selected);
      b.setAttribute('aria-checked', String(selected));
    });
    show('#empty', !proj()); if (!proj()) renderProjectList(); show('#simple', !!proj() && view === 'simple'); show('#dev', !!proj() && view === 'dev'); show('#side-dev', !!proj() && view === 'dev');
    if (!proj() || view !== 'dev') renderTree();
    renderMissing();
    if (!proj()) return;
    renderUsageButton(); skillsView.button(); if ($('#dlg-usage').open && usageSig() !== usageShown) fillUsage().catch(() => {}); // F15: only when the numbers moved
    if (view === 'simple') renderSimple(); else renderDev();
  }
  function setView(v) {
    if (!VIEWS.includes(v)) return; // only Simple or Developer; anything else is ignored
    view = v; store.set('keelfleet-view', v); if (v !== 'simple') closeCrewDrawer(); renderAll(); if (v === 'dev') setTimeout(fitTerm, 30);
  }
  // Only the header's view switch changes the view; the team's Crew/Cards switch has its own handler (data-layout).
  document.querySelectorAll('.view-seg button[data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

  // Switch the whole UI to another project. Clears project-scoped client state only when the project actually changes.
  let projEpoch = 0; let pendingProject = null; let memoryBase = ''; let memoryLoaded = false; let lessonsDraft = null; // unsaved edits (F9)
  // True while the project list is shown on purpose (after deleting a project): no project is auto-selected.
  let browsing = false;
  function showProjectList() { browsing = true; scopeTo(null); store.set('keelfleet-project', ''); renderAll(); }
  function renderProjectList() {
    const list = $('#empty-projects'); const any = S.projects.length > 0;
    $('#empty-title').textContent = any ? 'Pick a project' : 'Add a project to start';
    list.hidden = !any;
    list.replaceChildren(...S.projects.map((p) => el('li', {}, el('button', { type: 'button', onclick: () => selectProject(p.id) },
      el('span', { class: 'name' }, p.name), el('span', { class: 'path' }, p.path)))));
  }
  function scopeTo(id) {
    projectId = id; projEpoch++;
    $('#simple').scrollTop = 0;
    tabs = []; activeTab = null; lastPane = null; needsSig = ''; settingsSig = ''; inboxSig = ''; teamSigLast = ''; devBoardSig = ''; simpleFocus = null;
    if (termAgent) { termAgent = null; if (termOpened) term.reset(); }
    drafts.clear();
    for (const sel of ['#s-task-agent', '#s-task-title', '#send-text', '#memory-text', '#cs-text', '#tk-comment']) $(sel).value = '';
    memoryBase = ''; memoryLoaded = false; lessonsDraft = null; $('#pane-lessons').replaceChildren();
    for (const sel of ['#notes-text', '#notes-path', '#memory-path', '#memory-status', '#sub-role', '#pane-tasks']) $(sel).replaceChildren();
    delete $('#pane-tasks').dataset.built;
    $('#btn-save-memory').disabled = true;
  }
  function selectProject(id) {
    if (!S.projects.some((p) => p.id === id)) return false;
    browsing = false;
    setExpanded(id, true);
    if (id !== projectId) { scopeTo(id); store.set('keelfleet-project', id); }
    renderAll();
    return true;
  }

  // ---------- project tree (shared sidebar, both views) ----------
  let simpleFocus = null; // agent card highlighted in Simple

  // Every item a project's tree shows, by group, with what its row displays.
  function treeItems(p) {
    const members = KeelRank.sort(S.agents.filter((a) => a.projectId === p.id));
    const am = Object.fromEntries(members.map((a) => [a.id, a]));
    const tasks = S.tasks.filter((t) => t.projectId === p.id && t.status !== 'cancelled');
    const done = tasks.filter((t) => t.status === 'done').sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, 30);
    return {
      tasks: [...tasks.filter((t) => t.status !== 'done'), ...done].map((t) => { const v = C.cardView(t, am); return { key: `t:${t.id}`, kind: 'task', id: t.id, label: v.title, sub: `${v.status} · ${v.assignee}`, mark: `prio-${v.priority}`, aria: v.label }; }),
      agents: members.map((a) => ({ key: `a:${a.id}`, kind: 'agent', id: a.id, a })),
      docs: ((docsCache[p.id] && docsCache[p.id].list) || []).map((d) => ({ key: `d:${d.path}`, kind: 'doc', path: d.path, label: d.label, sub: d.path, mark: 'doc' })),
      discussions: S.questions.filter((q) => q.projectId === p.id).map((q) => ({ key: `q:${q.id}`, kind: 'discussion', id: q.id, label: q.text, sub: `${q.agentName} · ${q.status === 'open' ? 'waiting for you' : 'answered'}`, mark: q.status === 'open' ? 'open' : 'closed' })),
    };
  }

  // One li per tree key; its inner structure depends on what kind of row it is.
  function treeNode(key, kind) {
    let li = nodes.get(key); if (li) return li;
    const row = el('div', { class: 'trow', onclick: () => activate(key) });
    li = el('li', { role: 'treeitem', class: `tk-${kind}${kind === 'project' ? ' tp' : kind === 'agent' ? ' ta' : ''}`, tabindex: '-1', 'data-key': key }, row);
    const chev = () => el('span', { class: 'chev', 'aria-hidden': 'true', onclick: (e) => { if (!li.hasAttribute('aria-expanded')) return; e.stopPropagation(); toggleKey(key); } });
    if (kind === 'project') {
      // Rename a project from the sidebar: double-click or right-click its row (F2 from the keyboard).
      const renameHere = (e) => { e.preventDefault(); e.stopPropagation(); renameProject(S.projects.find((p) => p.id === li.dataset.pid)); };
      row.addEventListener('dblclick', renameHere); row.addEventListener('contextmenu', renameHere);
      row.append(chev(), el('div', { class: 'tbody' }, el('div', { class: 'tline' }, el('span', { class: 'tname' })), el('div', { class: 'tmeta' }, el('span', { class: 'tcount' }), el('span', { class: 'tempty' }, 'No agents'), el('span', { class: 'tflag' }))));
      li.append(el('ul', { role: 'group' }));
    } else if (kind === 'group' || kind === 'folder') {
      row.append(chev(), el('span', { class: 'ticon', 'aria-hidden': 'true' }), el('div', { class: 'tbody' }, el('div', { class: 'tline' }, el('span', { class: 'tname' }), el('span', { class: 'tcount' }))));
      const acts = el('span', { class: 'tacts' });
      if (kind === 'group') acts.append(rowButton('+', 'New folder', () => newFolder(li)));
      else acts.append(rowButton('✎', 'Rename folder', () => renameFolder(li)), rowButton('✕', 'Delete folder', () => removeFolder(li)));
      row.append(acts);
      li.append(el('ul', { role: 'group' }));
    } else if (kind === 'agent') {
      row.append(el('span', { class: 'tdot', 'aria-hidden': 'true' }),
        el('div', { class: 'tbody' }, el('div', { class: 'tline' }, el('span', { class: 'tname' })), el('div', { class: 'tsub' }, el('span', { class: 'trole' }), el('span', { class: 'tstage' })), el('div', { class: 'tdetail' })));
    } else {
      row.append(el('span', { class: 'tmark', 'aria-hidden': 'true' }), el('div', { class: 'tbody' }, el('div', { class: 'tline' }, el('span', { class: 'tname' })), el('div', { class: 'tsub' }, el('span', { class: 'tpath' }))));
    }
    if (!['project', 'group', 'folder'].includes(kind)) { row.draggable = true; row.addEventListener('dragstart', (e) => onTreeDragStart(e, li)); row.addEventListener('dragend', onTreeDragEnd); }
    if (kind !== 'project') { row.addEventListener('dragover', (e) => onTreeDragOver(e, li)); row.addEventListener('dragleave', (e) => { if (!row.contains(e.relatedTarget)) row.classList.remove('drop-on'); }); row.addEventListener('drop', (e) => onTreeDrop(e, li)); }
    if (kind === 'folder') row.addEventListener('dblclick', (e) => { e.stopPropagation(); renameFolder(li); });
    nodes.set(key, li); return li;
  }

  function renderTree() {
    const ul = $('#tree');
    const focusedLi = ul.contains(document.activeElement) ? document.activeElement.closest('li[data-key]') : null;
    const focusedKey = focusedLi && focusedLi.dataset.key; const focusedParent = focusedLi && focusedLi.dataset.parent;
    const keep = new Set(); const sel = selectedAgentId(); const selDoc = selectedDoc();
    containerItems.clear();
    // Render one level of a project's tree under `group` (an ul[role=group]).
    function level(pid, list, group, parentKey, depth) {
      placeChildren(group, list.map((n) => {
        const key = `n:${pid}:${n.key}`; keep.add(key);
        const li = treeNode(key, n.kind); const row = li.firstElementChild;
        Object.assign(li.dataset, { parent: parentKey, pid, local: n.key });
        if (n.group) li.dataset.group = n.group; else if (n.kind !== 'group' && n.kind !== 'folder') li.dataset.group = T.groupOfItem(n.key);
        li.style.setProperty('--depth', depth);
        if (n.kind === 'group' || n.kind === 'folder') {
          if (n.kind === 'folder') li.dataset.folder = n.id;
          const open = n.children.length > 0 && isOpenKey(key, n);
          setText(row.querySelector('.chev'), n.children.length ? (open ? '▾' : '▸') : '');
          setText(row.querySelector('.ticon'), n.kind === 'group' ? n.icon : '▭');
          setText(row.querySelector('.tname'), n.label);
          setText(row.querySelector('.tcount'), n.group === 'docs' && n.kind === 'group' && !(docsCache[pid] && docsCache[pid].list) ? '…' : String(n.count));
          setAttr(row, 'title', n.kind === 'folder' ? `${n.label} (double-click or F2 to rename)` : n.label);
          setAttr(li, 'aria-label', `${n.label}, ${n.count} item${n.count === 1 ? '' : 's'}${n.kind === 'folder' ? ', folder' : ''}`);
          setAttr(li, 'aria-expanded', n.children.length ? String(open) : null);
          const sub = li.lastElementChild;
          if (!open && sub.contains(document.activeElement)) li.focus({ preventScroll: true });
          sub.hidden = !open;
          containerItems.set(key, n.children.filter((c) => c.kind !== 'folder').map((c) => c.key));
          level(pid, n.children, sub, key, depth + 1);
          if (n.group === 'docs' && open) wantDocs(pid);
        } else if (n.kind === 'agent') {
          const a = n.a; const stg = agentStage(a);
          const dot = row.querySelector('.tdot'); if (dot.className !== `tdot ${stg}`) dot.className = `tdot ${stg}`;
          const sub = `${a.roleLabel || 'Agent'} · ${STAGE[stg]}`; const detail = (a.plain && a.plain.text) || '';
          setText(row.querySelector('.tname'), a.name); setText(row.querySelector('.trole'), a.roleLabel || 'Agent');
          setText(row.querySelector('.tstage'), ' · ' + STAGE[stg]); setText(row.querySelector('.tdetail'), detail);
          setAttr(row, 'title', [a.name, sub, detail].filter(Boolean).join('\n'));
          setAttr(li, 'aria-label', `${a.name}, ${a.roleLabel || 'Agent'}, ${STAGE[stg]}`);
          setAttr(li, 'aria-description', detail || null);
          setAttr(li, 'aria-selected', String(a.id === sel)); li.classList.toggle('selected', a.id === sel);
        } else {
          const m = row.querySelector('.tmark'); if (m.className !== `tmark ${n.mark}`) m.className = `tmark ${n.mark}`;
          setText(row.querySelector('.tname'), n.label); setText(row.querySelector('.tpath'), n.sub || '');
          setAttr(row, 'title', [n.label, n.sub].filter(Boolean).join('\n'));
          setAttr(li, 'aria-label', n.aria || `${n.label}${n.sub ? `, ${n.sub}` : ''}`);
          const on = n.kind === 'doc' && pid === projectId && n.path === selDoc;
          setAttr(li, 'aria-selected', n.kind === 'doc' ? String(on) : null); li.classList.toggle('selected', on);
        }
        return li;
      }));
    }
    const projLis = S.projects.map((p) => {
      const key = `p:${p.id}`; keep.add(key);
      const li = treeNode(key, 'project'); const row = li.firstElementChild; const group = li.lastElementChild;
      li.dataset.pid = p.id;
      const members = S.agents.filter((a) => a.projectId === p.id);
      const live = members.filter((a) => a.live).length; const need = inboxItems(p.id).length;
      const open = isExpanded(p.id);
      setText(row.querySelector('.chev'), open ? '▾' : '▸');
      setText(row.querySelector('.tname'), p.name); setAttr(row, 'title', `${p.name}\n${p.path}`);
      setText(row.querySelector('.tcount'), `${live}/${members.length} running`);
      const flag = row.querySelector('.tflag');
      row.querySelector('.tempty').hidden = members.length > 0;
      const flagText = p.missing ? '⚠ folder missing' : need ? `⚑ ${needsLabel(need)}` : '';
      flag.hidden = !flagText;
      setText(flag, flagText);
      setAttr(flag, 'class', flagText ? 'tflag badge hot' : 'tflag');
      setAttr(li, 'aria-label', [p.name, p.missing ? 'folder missing' : '', `${live} of ${members.length} running`, members.length ? '' : 'no agents', need ? needsLabel(need) : ''].filter(Boolean).join(', '));
      setAttr(li, 'aria-expanded', String(open));
      setAttr(li, 'aria-current', p.id === projectId ? 'true' : null);
      li.classList.toggle('current', p.id === projectId);
      if (!open && group.contains(document.activeElement)) li.focus({ preventScroll: true }); // never hide focus
      group.hidden = !open;
      if (p.id === projectId) wantDocs(p.id);
      level(p.id, T.build(treeItems(p), p.tree), group, key, 1);
      return li;
    });
    placeChildren(ul, projLis);
    if (focusedLi && keep.has(focusedKey) && !focusedLi.closest('[hidden]') && document.activeElement !== focusedLi) focusedLi.focus({ preventScroll: true });
    ul.hidden = !S.projects.length;
    for (const k of [...nodes.keys()]) if (!keep.has(k)) nodes.delete(k);
    // Focus recovery when the focused row was removed: nearest surviving ancestor, else + Project.
    if (focusedKey && !keep.has(focusedKey)) { const par = visibleAncestor(focusedParent); (par || $('#btn-add-project')).focus({ preventScroll: true }); }
    if (!roving || !nodes.has(roving) || nodes.get(roving).closest('ul[role=group][hidden]')) {
      const r = roving && nodes.get(roving); const par = r && visibleAncestor(r.dataset.parent);
      roving = par ? par.dataset.key : projectId && nodes.has(`p:${projectId}`) ? `p:${projectId}` : (projLis[0] && projLis[0].dataset.key) || null;
    }
    for (const [k, n] of nodes) setAttr(n, 'tabindex', k === roving ? '0' : '-1');
  }

  $('#tree').addEventListener('keydown', (e) => {
    const li = e.target.closest('li[data-key]'); if (!li || li !== e.target || e.ctrlKey || e.metaKey) return;
    if (e.key === 'F2' && li.classList.contains('tk-project')) { e.preventDefault(); renameProject(S.projects.find((p) => p.id === li.dataset.pid)); return; }
    const local = li.dataset.local || ''; const isItem = local && !local.startsWith('g:') && !local.startsWith('f:');
    if (e.altKey) { if (isItem && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); nudge(li, e.key === 'ArrowUp' ? -1 : 1); } return; }
    const items = visibleItems(); const i = items.indexOf(li); const key = li.dataset.key;
    const exp = li.getAttribute('aria-expanded');
    let to = null;
    if (e.key === 'ArrowDown') to = items[i + 1];
    else if (e.key === 'ArrowUp') to = items[i - 1];
    else if (e.key === 'Home') to = items[0];
    else if (e.key === 'End') to = items[items.length - 1];
    else if (e.key === 'ArrowRight') { if (exp === 'false') toggleKey(key, true); else if (exp === 'true') to = li.querySelector('ul[role=group] > li'); }
    else if (e.key === 'ArrowLeft') { if (exp === 'true') toggleKey(key, false); else if (li.dataset.parent) to = nodes.get(li.dataset.parent); }
    else if (e.key === 'Enter' || e.key === ' ') activate(key);
    else if ((e.key === 'n' || e.key === 'N') && (local.startsWith('g:') || local.startsWith('f:'))) newFolder(li);
    else if (e.key === 'F2' && local.startsWith('f:')) renameFolder(li);
    else if (e.key === 'Delete' && local.startsWith('f:')) removeFolder(li);
    else return;
    e.preventDefault();
    if (to) focusItem(to);
  });

  // ---------- task search and filters (lib/taskfilter.js): one filter per project, shared by both views ----------
  function renderBoard() {
    const all = projectTasks(); const f = curFilter(); const on = TF.isActive(f);
    $('#s-board-empty').hidden = all.length > 0;
    const list = TF.filterTasks(all, f, agentMap());
    syncFilterControls('s', list.length, all.length);
    const cols = C.board(list, agentMap());
    // Done: the most recently finished first; older ones on request, or all of them while searching.
    const byId = Object.fromEntries(list.map((t) => [t.id, t]));
    const done = TF.doneColumn(cols.done.map((v) => ({ ...byId[v.id], v })), { showAll: showAllDone || on });
    cols.done = done.shown.map((x) => x.v);
    const sig = JSON.stringify([cols, done.hidden, showAllDone, on]);
    if (dragTask) { boardSig = 'stale'; return; } // never rebuild under a card being dragged
    if (sig === boardSig) return; boardSig = sig;
    $('#s-board').replaceChildren(...C.COLUMNS.map((c) => droppable(
      el('section', { class: `board-col col-${c.key}`, 'data-column': c.key, 'aria-label': `${c.label}, ${cols[c.key].length} task${cols[c.key].length === 1 ? '' : 's'}` },
        el('h4', {}, c.label, el('span', { class: 'muted small' }, ` ${cols[c.key].length + (c.key === 'done' ? done.hidden : 0)}`)),
        ...(cols[c.key].length ? cols[c.key].map(taskCard) : [el('div', { class: 'muted small col-empty' }, on ? 'No matches' : 'Nothing here')]),
        c.key === 'done' && done.hidden ? el('button', { type: 'button', class: 'ghost small-btn', onclick: () => { showAllDone = true; boardSig = ''; renderBoard(); } }, `Show ${done.hidden} older`) : null,
        c.key === 'done' && showAllDone && !on && cols.done.length > TF.DONE_LIMIT ? el('button', { type: 'button', class: 'ghost small-btn', onclick: () => { showAllDone = false; boardSig = ''; renderBoard(); } }, 'Show fewer') : null),
      (t) => { const v = C.cardView(t, agentMap()); const up = C.dropOnColumn(v, c.key); if (up) patchTask(t.id, up); })));
  }

  $('#tk-delete').onclick = async () => {
    if (!dlgTaskId || !confirm('Delete this task? You can undo it.')) return;
    const t = S.tasks.find((x) => x.id === dlgTaskId);
    try { const r = await api('DELETE', `/api/tasks/${dlgTaskId}`); $('#dlg-task').close(); showUndo(`Deleted "${t ? t.title : 'the task'}".`, r.undo); } catch (err) { $('#tk-err').textContent = err.message; }
  };

  let teamSigLast = '', devBoardSig = '';
  let needsSig = ''; let settingsSig = '';

  // ---------- usage (E1, E2, E11) ----------
  let usageFor = null; let usageShown = '';

  // ---------- Crew view (Simple): the team by rank, lines only for live problems, chat in a side drawer ----------
  let teamLayout = store.get('keelfleet-team-layout') === 'cards' ? 'cards' : 'crew';
  document.querySelectorAll('.layout-seg button').forEach((b) => b.addEventListener('click', () => setTeamLayout(b.dataset.layout)));
  setTeamLayout(teamLayout);

  function renderCrewDrawer() {
    const a = agentById(crewDrawerAgent);
    if (!a || a.projectId !== projectId) { closeCrewDrawer(); return; }
    const n = crewModel && crewModel.nodes[a.id];
    setText($('#cd-avatar'), initials(a.name)); setText($('#cd-name'), a.name);
    setText($('#cd-sub'), `${a.roleLabel} · ${modelText(a)}${a.modeNow === 'chat' ? ' · chat' : ' · terminal'}${a.usage && a.usage.tokens ? ` · ${US.text(a.usage)}` : a.modeNow === 'chat' ? '' : ' · usage isn\'t measured in a terminal'}`);
    $('#cd-status').className = `cd-status ${n ? n.state : ''}`; setText($('#cd-status'), n ? n.text : (a.plain || {}).text || '');
    // Everything the card's Details offers, from the drawer: Details, Edit agent, start or stop it.
    const run = a.paused ? 'unpause' : a.live || a.queued ? 'running' : a.status === 'error' ? 'retry' : 'start';
    const sig = `${a.id}|${run}`;
    if ($('#cd-actions').dataset.sig !== sig) {
      $('#cd-actions').dataset.sig = sig;
      $('#cd-actions').replaceChildren(
        el('button', { type: 'button', class: 'ghost', 'data-act': 'details', onclick: () => openSimpleAgent(a.id) }, 'Details'),
        el('button', { type: 'button', class: 'ghost', 'data-act': 'edit', onclick: () => openEditAgent(agentById(a.id)) }, 'Edit agent…'),
        run === 'unpause' ? el('button', { type: 'button', 'data-act': 'unpause', onclick: () => act(a.id, 'unpause') }, 'Unpause')
          : run === 'running' ? null
            : el('button', { type: 'button', 'data-act': 'start', onclick: () => act(a.id, 'start') }, run === 'retry' ? 'Retry' : 'Resume'),
        run === 'running' ? el('button', { type: 'button', class: 'ghost', 'data-act': 'stop', title: 'Stop it now; Resume starts it again on the same conversation', onclick: () => act(a.id, 'stop') }, 'Stop') : null);
    }
    if (crewDrawerTab === 'chat') { if (crewChat.agentId !== a.id) showChat(crewChat, a); else crewChat.update(a); }
  }

  async function openSimpleAgent(id) {
    const a = agentById(id); if (!a) return;
    $('#as-title').textContent = `${a.name}: ${a.roleLabel}`;
    const body = $('#as-body'); body.replaceChildren(el('div', { class: 'muted' }, 'Loading…'));
    $('#dlg-agent-simple').showModal();
    const ep = projEpoch;
    let notes, ch;
    try { [notes, ch] = await Promise.all([api('GET', `/api/agents/${id}/notes`), a.isolate ? api('GET', `/api/agents/${id}/changes`).catch(() => null) : null]); }
    catch (e) { if (ep === projEpoch) body.replaceChildren(el('div', { class: 'err', role: 'alert' }, `Couldn't load ${a.name}'s details: ${e.message}`)); return; } // L8
    if (ep !== projEpoch) return;
    const evs = S.events.filter((e) => e.agentId === id).slice(-20).reverse();
    body.replaceChildren(
      el('div', { class: 'plain' }, a.plain ? a.plain.text : ''),
      el('div', { class: 'kv' }, el('div', {}, 'Name'), el('span', { class: 'row', style: 'margin:0' }, a.name, el('button', { class: 'ghost', onclick: () => { $('#dlg-agent-simple').close(); openEditAgent(a); } }, 'Edit agent…')),
        el('div', {}, 'Level'), el('div', {}, a.levelLabel), el('div', {}, 'Focus'), el('div', {}, a.purpose || 'As assigned'),
        el('div', {}, a.engine === 'custom' ? 'Command' : 'AI'), el('span', { class: 'row', style: 'margin:0' }, modelText(a), el('button', { class: 'ghost', onclick: () => { $('#dlg-agent-simple').close(); openAISettings(a.id); } }, 'Change…')),
        el('div', {}, 'Projects'), el('div', {}, sharedControls(a))),
      el('h4', {}, 'What it changed'),
      ch && ch.files.length ? el('ul', { class: 'filelist' }, ch.files.slice(0, 30).map((f) => el('li', {}, el('span', { class: `fs ${f.status}` }, f.status), f.path))) : el('div', { class: 'muted' }, 'No file changes yet.'),
      el('h4', {}, 'Recent activity'), el('ul', { class: 'feed' }, evs.map((e) => el('li', {}, el('time', {}, time(e.at)), el('span', {}, e.text)))),
      el('h4', {}, 'Its notes'), el('pre', { class: 'doc' }, notes.text));
  }

  // ---------- DEVELOPER VIEW ----------
  let lastPane = null; let inboxSig = ''; let lessonsSig = '';

  // ----- agent pane -----
  function renderAgentPane(id, changed) {
    const a = agentById(id); if (!a) return;
    if (changed || termAgent !== id) {
      if (!termOpened) { term.open($('#term')); termOpened = true; }
      attach(id);
      showSub(agentSub, true);
    }
    if (agentSub === 'chat') { if (devChat.agentId !== id) showChat(devChat, a); else devChat.update(a); }
    const c = a.changes; $('#changes-count').textContent = c && c.files.length ? c.files.length : '';
    $('#agent-actions').replaceChildren(
      el('span', { class: 'muted small' }, `${a.roleLabel} · ${a.levelLabel}${a.branch ? ` · ${a.branch}` : ''}`),
      a.live ? el('button', { class: 'ghost', onclick: () => act(a.id, 'checkpoint') }, 'Checkpoint') : null,
      a.chatCapable ? el('button', { class: 'ghost', title: a.modeNow === 'chat' ? 'Run it in an interactive terminal instead; it resumes the same conversation' : 'Run it in chat mode; it resumes the same conversation', onclick: () => switchMode(a, a.modeNow === 'chat' ? 'terminal' : 'chat') }, a.modeNow === 'chat' ? 'Switch to Terminal' : 'Switch to Chat') : null,
      el('button', { class: 'ghost', onclick: () => openEditAgent(a) }, 'Edit agent…'),
      a.engine !== 'custom' ? el('button', { class: 'ghost', title: 'Change the AI engine or model; it continues from its notes and branch', onclick: () => openAISettings(a.id) }, `AI: ${modelText(a)}`)
        : el('button', { class: 'ghost', title: 'Change the command this teammate runs', onclick: () => openAISettings(a.id) }, `Command: ${a.command.length > 40 ? a.command.slice(0, 40) + '…' : a.command}`),
      sharedControls(a),
      a.live ? el('button', { class: 'ghost', onclick: () => act(a.id, 'stop') }, 'Stop')
        : agentStage(a) === 'queued' ? el('span', { class: 'muted' }, 'Starting')
          : el('button', { class: 'ghost', onclick: () => act(a.id, 'start') }, agentStage(a) === 'error' ? 'Retry' : 'Resume'),
      el('button', { class: 'danger', onclick: () => {
        if (!confirm(`Remove ${a.name}? Its notes stay on disk.`)) return;
        const deleteWork = !!a.isolate && confirm(`Also delete ${a.name}'s worktree and branch ${a.branch || ''}? Unmerged work on it is lost. Cancel keeps them.`);
        api('POST', `/api/agents/${a.id}/remove`, { deleteWork }).catch(oops);
      } }, 'Remove'));
  }

  async function loadChanges(id) {
    if (agentById(id)?.projectId !== projectId) return;
    const ep = projEpoch;
    const box = $('#sub-changes'); box.replaceChildren(el('div', { class: 'muted' }, 'Loading changes…'));
    const a = agentById(id);
    try {
      const [c, o] = await Promise.all([api('GET', `/api/agents/${id}/changes`), api('GET', `/api/agents/${id}/merge-options`).catch(() => null)]);
      if (ep !== projEpoch || !activeTab || activeTab.id !== id) return;
      if (c.note) { box.replaceChildren(el('p', { class: 'muted' }, c.note)); return; }
      const diffEl = el('div', { class: 'diff' });
      for (const line of (c.diff || '').split('\n')) {
        const cls = line.startsWith('diff --git') ? 'file' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') && !line.startsWith('+++') ? 'add' : line.startsWith('-') && !line.startsWith('---') ? 'del' : '';
        diffEl.append(cls ? el('span', { class: cls }, line) : document.createTextNode(line + '\n'));
      }
      box.replaceChildren(
        el('div', { class: 'row' }, el('b', {}, `${c.branch}`), el('span', { class: 'muted' }, `compared with ${c.base}`), el('span', { class: 'spacer' }),
          el('button', { class: 'ghost', onclick: () => loadChanges(id) }, 'Refresh')),
        o && o.branches && o.branches.length ? mergeControls(a, id, o, c.tip) : null,
        c.uncommitted ? el('p', { class: 'muted' }, `⚠ ${c.uncommitted} uncommitted change(s). The agent needs to commit before you can merge.`) : null,
        el('h4', {}, `Commits (${c.commits.length})`), c.commits.length ? el('ul', { class: 'filelist' }, c.commits.map((x) => el('li', {}, x))) : el('div', { class: 'muted small' }, 'No commits yet.'),
        el('h4', {}, `Files (${c.files.length})`), el('ul', { class: 'filelist' }, c.files.map((f) => el('li', {}, el('span', { class: `fs ${f.status}` }, f.status), f.path))),
        el('h4', {}, 'Diff'), c.diff ? diffEl : el('div', { class: 'muted small' }, 'No differences.'));
    } catch (e) { if (ep === projEpoch && activeTab && activeTab.id === id) box.replaceChildren(el('p', { class: 'err' }, e.message)); }
  }

  function mergeControls(a, id, o, tip) {
    const into = el('select', { 'aria-label': 'Branch to merge into' }, o.branches.map((b) => el('option', { value: b }, branchLabel(b, o)))); into.value = o.target || o.branches[0];
    const remote = o.remotes.length > 1 ? el('select', { 'aria-label': 'Remote to push to' }, o.remotes.map((r) => el('option', { value: r.name }, r.name))) : null;
    const status = el('span', { class: 'muted small', 'aria-live': 'polite' });
    return el('div', { class: 'row merge-row' }, el('span', {}, 'Merge into'), into,
      el('button', { onclick: () => mergeFromChanges(a, id, into.value, o, tip) }, 'Merge'),
      o.remotes.length ? [el('span', { class: 'muted' }, 'or'), remote, el('button', { class: 'ghost', onclick: () => pushForReview(a, id, { remote: remote ? remote.value : o.remotes[0].name, base: into.value }, status) }, 'Push and open a pull request')]
        : el('span', { class: 'muted small' }, 'Add a git remote to push and open pull requests.'),
      status);
  }
  async function mergeFromChanges(a, id, into, o, tip) {
    const away = o && into !== o.current ? ` Your project folder stays on ${o.current}.` : '';
    if (!confirm(`Merge ${a ? a.name : 'this agent'}'s branch into ${into}?${away}`)) return;
    const go = (more) => api('POST', `/api/agents/${id}/merge`, { into, tip, ...more }); // S06: the commit this page shows
    try { await go().catch((e) => { if (!(e.data && e.data.needsConfirm)) throw e; return confirm(e.message) ? go({ confirm: true }) : null; }); } catch (e) { oops(e); }
    loadChanges(id);
  }
  async function pushForReview(a, id, { remote, base }, status) {
    if (!confirm(`Push ${a.name}'s branch to ${remote}? Its commits become visible to anyone who can see that remote.`)) return;
    status.replaceChildren('Pushing…');
    try {
      const r = await api('POST', `/api/agents/${id}/push`, { remote, base });
      // A link, not window.open: after the push, a pop-up would be blocked.
      status.replaceChildren(`Pushed ${r.branch} to ${r.remote}. `, r.prUrl ? el('a', { href: r.prUrl, target: '_blank', rel: 'noopener noreferrer' }, `Open the pull request into ${r.base} ↗`) : 'Open a pull request on your git host.');
    } catch (e) { status.replaceChildren(el('span', { class: 'err' }, e.message)); }
  }

  // ----- tasks pane -----
  function renderTasks() {
    const box = $('#pane-tasks');
    if (!box.dataset.built) {
      box.dataset.built = '1';
      const title = el('input', { placeholder: 'New task', 'aria-label': 'New task', id: 'dt-title', required: true });
      const who = el('select', { id: 'dt-agent', 'aria-label': 'Who does it' });
      const detail = el('input', { placeholder: 'Details / definition of done (optional)', 'aria-label': 'Details or definition of done (optional)', id: 'dt-detail' });
      const tools = el('div', { class: 'board-tools', role: 'search', 'aria-label': 'Search and filter tasks' },
        el('input', { type: 'search', id: 'dt-tf-q', placeholder: 'Search tasks, finished ones too', 'aria-label': 'Search tasks' }),
        el('select', { id: 'dt-tf-who', 'aria-label': 'Assigned to' }), el('select', { id: 'dt-tf-priority', 'aria-label': 'Priority' }), el('select', { id: 'dt-tf-status', 'aria-label': 'Status' }),
        el('button', { type: 'button', class: 'ghost', id: 'dt-tf-clear', hidden: true }, 'Clear'), el('span', { class: 'muted small', id: 'dt-tf-count', 'aria-live': 'polite' }));
      const form = el('form', { class: 'row' }, title, detail, who, el('button', {}, 'Add'));
      form.onsubmit = once(form, () => { const was = [title.value, detail.value]; return api('POST', '/api/tasks', { projectId, title: title.value.trim(), detail: detail.value.trim(), agentId: who.value || null }).then(() => { clearSent(title, was[0]); clearSent(detail, was[1]); }); });
      box.append(el('h3', {}, 'Tasks'), tools, form,
        el('div', { class: 'kanban', id: 'dt-kanban' }));
      wireFilterControls('dt');
    }
    const who = $('#dt-agent'); const keep = who.value;
    who.replaceChildren(el('option', { value: '' }, 'Unassigned'), ...agents().map((a) => el('option', { value: a.id }, a.name))); who.value = keep;
    const allTasks = S.tasks.filter((t) => t.projectId === projectId);
    const tasks = TF.filterTasks(allTasks, curFilter(), agentMap());
    syncFilterControls('dt', tasks.length, allTasks.length);
    // M4: rebuild only when something on the board changed, and never under an open dropdown or a focused button.
    const kb = $('#dt-kanban');
    const sig = JSON.stringify([projectId, tasks, agents().map((x) => [x.id, x.name])]);
    if (kb.contains(document.activeElement) && document.activeElement !== kb) { devBoardSig = 'stale'; if (!kb.dataset.waits) { kb.dataset.waits = '1'; kb.addEventListener('focusout', () => { delete kb.dataset.waits; setTimeout(renderTasks, 0); }, { once: true }); } return; }
    if (sig === devBoardSig) return; devBoardSig = sig;
    kb.replaceChildren(...C.devColumns(tasks).map(({ status: k, label, tasks: list }) => el('div', { class: `col col-${k}` }, el('h4', {}, `${label} (${list.length})`),
      list.map((t) => {
        const a = agentById(t.agentId);
        const sel = el('select', { 'aria-label': `Who does ${t.title}`, onchange: (e) => e.target.value && api('PATCH', `/api/tasks/${t.id}`, { agentId: e.target.value }).catch(oops) },
          el('option', { value: '' }, a ? a.name : 'Assign…'), ...agents().filter((x) => x.id !== t.agentId).map((x) => el('option', { value: x.id }, x.name)));
        return el('div', { class: 'tcard' }, el('div', { class: 't' }, t.title), el('div', { class: 'muted small' }, `${t.id} · by ${t.createdBy || 'You'}`),
          t.detail ? el('div', { class: 'd' }, t.detail) : null, t.summary ? el('div', { class: 'd' }, `Summary: ${t.summary}`) : null,
          t.owns ? el('div', { class: 'd' }, 'Owns ', el('span', { class: 'mono' }, t.owns.join(', '))) : null, (t.clashes || []).length ? el('div', { class: 'd perm-reason' }, C.cardView(t).clash) : null,
          C.cardView(t).skills ? el('div', { class: 'd' }, C.cardView(t).skills) : null,
          t.risk ? el('div', { class: `d risk ${t.risk.level}`, title: t.risk.reasons.join('; ') }, `${riskName(t.risk.level)}: ${t.risk.reasons.join('; ')}`) : null,
          t.stage ? el('div', { class: 'd' }, `Waiting for: ${{ checks: 'the risk check', reviewer: `review by ${(agentById(t.reviewerId) || {}).name || 'one reviewer'}`, lead: 'tech lead review', integrate: 'the other slices', integrated: 'the review of all slices together', manager: t.route && t.route.includes('human') ? 'Captain, then you' : 'Captain\'s final approval', human: 'you', merge: 'you to merge it into the main branch' }[t.stage] || t.stage}${(t.approvals || []).length ? ` · approved so far by ${t.approvals.map((x) => x.by).join(', ')}` : ''}`) : null,
          (t.comments || []).length ? el('div', { class: 'd' }, (t.comments || []).slice(-4).map((c) => el('div', {}, `💬 ${c.by}: ${c.text.slice(0, 200)}`))) : null, t.reviewNote ? el('div', { class: 'd' }, `Sent back: ${t.reviewNote}`) : null,
          el('div', { class: 'row' }, k !== 'done' ? sel : el('span', { class: 'muted small' }, a ? a.name : ''),
            k === 'review' ? el('button', { class: 'good', onclick: () => approveNow(t) }, 'Approve') : null,
            k === 'review' ? el('button', { class: 'ghost', onclick: () => { const r = prompt('What needs fixing?'); if (r !== null) api('PATCH', `/api/tasks/${t.id}`, { status: 'doing', note: r }).catch(oops); } }, 'Send back') : null,
            el('button', { class: 'icon', title: 'Delete', 'aria-label': `Delete task ${t.title}`, onclick: () => { if (confirm(`Delete "${t.title}"?${a && !['done', 'cancelled'].includes(t.status) ? ` ${a.name} will be told to stop working on it.` : ''} You can undo it.`)) api('DELETE', `/api/tasks/${t.id}`).then((r) => showUndo(`Deleted "${t.title}".`, r.undo)).catch(oops); } }, '✕')));
      }))));
  }

  // ---------- header menus (project picker, "⋯"): menu buttons with arrow keys, Esc, and click-outside ----------
  function menuButton(btn, menu, { fill = () => {}, focusItem = (items) => items[0] } = {}) {
    const items = () => [...menu.querySelectorAll('[role^="menuitem"]')].filter((x) => !x.hidden && !x.disabled);
    const isOpen = () => !menu.hidden;
    function open(focusLast) {
      fill(); menu.hidden = false; btn.setAttribute('aria-expanded', 'true');
      const list = items(); const f = focusLast ? list[list.length - 1] : focusItem(list); if (f) f.focus();
    }
    function close(restore = true) { if (!isOpen()) return; menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); if (restore) btn.focus(); }
    btn.addEventListener('click', () => (isOpen() ? close() : open()));
    btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(e.key === 'ArrowUp'); } });
    menu.addEventListener('keydown', (e) => {
      const list = items(); const i = list.indexOf(document.activeElement);
      const go = (j) => { e.preventDefault(); list[(j + list.length) % list.length].focus(); };
      if (e.key === 'ArrowDown') go(i + 1); else if (e.key === 'ArrowUp') go(i - 1);
      else if (e.key === 'Home') go(0); else if (e.key === 'End') go(list.length - 1);
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Tab') close(false);
    });
    menu.addEventListener('click', (e) => { if (e.target.closest('[role^="menuitem"]')) close(); });
    document.addEventListener('pointerdown', (e) => { if (isOpen() && !menu.contains(e.target) && !btn.contains(e.target)) close(false); });
    return { open, close };
  }
  menuButton($('#btn-more'), $('#more-menu'));
  for (const b of $('#more-menu').querySelectorAll('[role^="menuitem"]')) b.tabIndex = -1;
  // The project picker: a compact button sized to the project's name, and a menu with "+ New project".
  // Header project switcher (the tree does the same; this is quicker on small screens).
  function renderProjectSwitch() {
    $('#proj-pick').hidden = !S.projects.length; $('#btn-proj-settings').hidden = !proj();
    const name = proj() ? proj().name : 'Choose a project';
    setText($('#proj-name'), name); $('#project-switch').title = `Project: ${name}. Switch, rename, or start a new project`;
    const title = proj() ? `${proj().name} · Keelfleet` : 'Keelfleet'; if (document.title !== title) document.title = title;
    $('#project-switch').setAttribute('aria-label', `Project: ${name}`);
  }
  function fillProjectMenu() {
    $('#proj-menu').replaceChildren(
      ...S.projects.map((p) => el('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(p.id === projectId), title: p.name, tabindex: '-1', onclick: () => selectProject(p.id) },
        el('span', { class: 'mi-check', 'aria-hidden': 'true' }, p.id === projectId ? '✓' : ''), el('span', { class: 'mi-label' }, p.name))),
      el('div', { role: 'separator' }),
      proj() ? el('button', { type: 'button', role: 'menuitem', tabindex: '-1', onclick: () => renameProject() }, el('span', { class: 'mi-check', 'aria-hidden': 'true' }, '✎'), el('span', { class: 'mi-label' }, 'Rename project…')) : null,
      el('button', { type: 'button', role: 'menuitem', tabindex: '-1', onclick: () => openProjectDlg() }, el('span', { class: 'mi-check', 'aria-hidden': 'true' }, '+'), el('span', { class: 'mi-label' }, 'New project')));
  }
  menuButton($('#project-switch'), $('#proj-menu'), { fill: fillProjectMenu, focusItem: (list) => list.find((x) => x.getAttribute('aria-checked') === 'true') || list[0] });

  $('#ps-delete').onclick = () => {
    const pid = $('#dlg-proj-settings').dataset.pid; const p = S.projects.find((x) => x.id === pid); if (!p) return;
    if (!confirm(`Remove "${p.name}" from Keelfleet? Its agents stop. The folder ${p.path}, its branches and notes stay on disk.`)) return;
    const dest = sharedDestination(p); if (!dest) return;
    const removeWork = !p.missing && S.agents.some((a) => a.projectId === p.id && a.isolate && !(a.shared && dest.moveSharedTo))
      && confirm(`Also delete the worktrees and branches of its agents? Unmerged work on them is lost. Cancel keeps them.`);
    api('DELETE', `/api/projects/${pid}`, { ...dest, removeWork })
      .then((r) => { showUndo(`Removed "${p.name}" from Keelfleet.`, r.undo); return r; }).then(() => $('#dlg-proj-settings').close()).catch((err) => { $('#ps-err').textContent = err.message; });
  };

  // ---------- a project's folder moved: relocate it ----------
  const relocateProject = (p) => askText({ title: `Relocate "${p.name}"`, label: 'Its folder is now at', value: p.path, ok: 'Relocate',
    hint: p.missing ? `Keelfleet can't find ${p.path}. Give the folder's new place; its agents' working folders move with it.`
      : 'Point the project at its folder\'s new place. Its agents\' working folders move with it, and running agents restart there.',
    submit: (dir) => api('POST', `/api/projects/${p.id}/relocate`, { path: dir }) });

  // ---------- clean up: worktrees, branches and logs that removed agents left behind ----------
  async function openCleanup(pid, err = '') {
    cuPid = pid; const box = $('#cu-body'); box.replaceChildren(el('div', { class: 'muted' }, 'Looking…'));
    $('#cu-err').textContent = err; $('#cu-ok').disabled = true;
    if (!dlgCu.open) dlgCu.showModal();
    let l; try { l = await api('GET', `/api/projects/${pid}/leftovers`); } catch (e) { $('#cu-err').textContent = e.message; return; }
    if (cuPid !== pid || !dlgCu.open) return;
    const item = (kind, value, label, note, checked) => el('label', { class: 'check' }, el('input', { type: 'checkbox', 'data-kind': kind, value, checked: checked ? true : undefined }), ' ', el('span', { class: 'mono' }, label), note ? el('span', { class: 'muted small' }, ` · ${note}`) : null);
    const sec = (title, list) => (list.length ? [el('h4', {}, title), ...list] : []);
    // Anything holding work that isn't merged starts unticked.
    const wts = l.worktrees.map((w) => item('worktrees', w.path, w.path, [w.branch, w.uncommitted === null ? '⚠ git can\'t tell whether it has uncommitted changes: look before you delete it' : w.uncommitted ? `⚠ ${w.uncommitted} uncommitted change(s), lost if deleted` : ''].filter(Boolean).join(' · '), w.uncommitted === 0));
    const brs = l.branches.map((b) => item('branches', b.name, b.name, b.merged ? 'merged' : '⚠ not merged: its commits are lost if deleted', b.merged));
    const logs = l.logs.files ? [item('logs', 'all', `${l.logs.files} terminal log file(s) of removed agents (${size(l.logs.bytes)})`, 'from every project', true)] : [];
    const all = [...sec('Worktrees no agent uses', wts), ...sec('Agent branches no agent uses', brs), ...sec('Old terminal logs', logs)];
    box.replaceChildren(...(all.length ? all : [el('p', { class: 'muted' }, 'Nothing to clean up.')]));
    $('#cu-ok').disabled = !all.length;
  }
  $('#form-cleanup').addEventListener('submit', (e) => {
    e.preventDefault(); const pid = cuPid; if (!pid || $('#cu-ok').disabled) return;
    const picked = (k) => [...$('#cu-body').querySelectorAll(`input[data-kind="${k}"]:checked`)].map((x) => x.value);
    const body = { worktrees: picked('worktrees'), branches: picked('branches'), logs: picked('logs').length > 0 };
    if (!body.worktrees.length && !body.branches.length && !body.logs) { $('#cu-err').textContent = 'Nothing is selected.'; return; }
    $('#cu-ok').disabled = true; $('#cu-err').textContent = '';
    api('POST', `/api/projects/${pid}/cleanup`, body)
      .then((r) => { if (cuPid !== pid) return; if (r.errors && r.errors.length) openCleanup(pid, `Some items could not be deleted: ${r.errors.join('; ')}`); else dlgCu.close(); })
      .catch((err) => { if (cuPid === pid) { $('#cu-err').textContent = err.message; $('#cu-ok').disabled = false; } });
  });

  // ---------- browser notifications when something needs you (lib/notify.js) ----------
  const notifyOn = () => canNotify() && store.get('keelfleet-notify') === 'on' && Notification.permission === 'granted';
  function checkNotify() {
    const items = S.projects.flatMap((p) => inboxItems(p.id).map((i) => ({ ...i, projectId: p.id, projectName: p.name })));
    const { fresh, seen } = NT.diff(notifySeen, items);
    notifySeen = seen;
    if (!fresh.length || !notifyOn() || (document.visibilityState === 'visible' && document.hasFocus())) return;
    for (const m of NT.messages(fresh)) {
      try {
        const n = new Notification(m.title, { body: m.body, tag: m.tag });
        n.onclick = () => { window.focus(); if (m.projectId) selectProject(m.projectId); $('#btn-bell').click(); n.close(); };
      } catch { /* the browser refused: nothing else to do */ }
    }
  }
  async function toggleNotify() {
    if (!canNotify()) return alert('This browser can\'t show notifications.');
    if (notifyOn()) { store.set('keelfleet-notify', 'off'); return renderNotifyButton(); }
    const perm = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (perm !== 'granted') { renderNotifyButton(); return alert('Notifications are blocked for this page. Allow them in your browser\'s site settings, then try again.'); }
    store.set('keelfleet-notify', 'on'); renderNotifyButton();
    showUndo('Notifications are on: you\'ll get one when an agent is blocked or waits for your approval while this tab is in the background.');
  }
  $('#btn-notify').onclick = toggleNotify;
  renderNotifyButton();

  // ---------- undo for deletes: a toast right after, and "Restore deleted…" in the palette for 7 days ----------
  function restoreDeleted(id) {
    return api('POST', `/api/trash/${id}/restore`).then((r) => {
      if (r.kind === 'project' && r.projectId) { pendingProject = r.projectId; if (selectProject(r.projectId)) pendingProject = null; }
      return r;
    }).catch(oops);
  }

  // ---------- recently deleted: everything in the trash, with Restore and Delete now ----------
  function renderTrash() {
    const label = TL.entry(S.trash); const b = $('#btn-trash');
    setText(b, label); b.hidden = !label;
    if (!dlgTrash.open) return;
    const rows = TL.rows(S.trash, S.projects, Date.now() + clockSkew);
    $('#tr-list').replaceChildren(...(rows.length ? rows.map((r) => el('li', { 'data-trash-id': r.id },
      el('span', { 'aria-hidden': 'true' }, r.kind === 'task' ? '☐' : '📁'),
      el('div', { class: 'tr-main' },
        el('div', { class: 'tr-label', title: r.label }, r.kind === 'task' ? r.label : `Project "${r.label}"`),
        el('div', { class: 'muted small' }, [r.where, r.kept].filter(Boolean).join(' · ')),
        r.blocked ? el('div', { class: 'muted small' }, r.blocked) : null),
      el('button', { type: 'button', disabled: !!r.blocked, onclick: () => { $('#tr-err').textContent = ''; restoreDeleted(r.id).then((ok) => { if (ok && r.kind === 'project') dlgTrash.close(); }); } }, 'Restore'),
      el('button', { type: 'button', class: 'ghost', onclick: () => deleteForGood(r) }, 'Delete now'))) : [el('li', { class: 'muted' }, 'Nothing deleted in the last 7 days.')]));
  }
  function deleteForGood(r) {
    if (!confirm(`Delete ${r.kind === 'task' ? `"${r.label}"` : `project "${r.label}"`} for good? This can't be undone.${r.kind === 'project' ? ' Its folder stays on disk.' : ''}`)) return;
    api('DELETE', `/api/trash/${r.id}`).catch((e) => { $('#tr-err').textContent = e.message; });
  }

  // ---------- backups and restore ----------
  function restoreState(body, what) {
    if (!confirm(`Restore ${what}? Every agent stops, and Keelfleet's projects, teams, tasks and recently deleted items are replaced by that copy, with the folders it names: restore only one that you made. The current state is saved as a backup first, so you can come back to it.`)) return;
    $('#bk-err').textContent = 'Restoring…';
    return api('POST', '/api/restore', body)
      .then((r) => { $('#bk-err').textContent = ''; dlgBk.close(); showUndo(`Restored ${what}.${r.safety ? ' The state from before is in Backups.' : ''}`); })
      .catch((e) => { $('#bk-err').textContent = e.message; });
  }
  $('#bk-export').onclick = async () => {
    try {
      const r = await fetch('/api/export', { headers: { 'x-keelfleet-token': TOKEN } });
      if (!r.ok) throw new Error(`Couldn't download a copy (HTTP ${r.status}).`);
      const url = URL.createObjectURL(await r.blob());
      const name = ((r.headers.get('content-disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'keelfleet-state.json';
      const a = el('a', { href: url, download: name }); document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { $('#bk-err').textContent = e.message; }
  };

  $('#pd-confirm').addEventListener('input', () => {
    const p = S.projects.find((x) => x.id === dlgDel.dataset.pid);
    $('#pd-ok').disabled = !p || $('#pd-confirm').value !== p.name;
  });
  $('#form-proj-delete').addEventListener('submit', (e) => {
    e.preventDefault();
    const pid = dlgDel.dataset.pid; const p = S.projects.find((x) => x.id === pid);
    if (!p || $('#pd-confirm').value !== p.name) return;
    const dest = sharedDestination(p); if (!dest) return;
    $('#pd-ok').disabled = true; $('#pd-err').textContent = '';
    const wasBrowsing = browsing; browsing = true; // the state update can arrive before the reply
    api('DELETE', `/api/projects/${pid}`, { deleteFiles: true, confirmName: $('#pd-confirm').value, ...dest })
      .then((r) => {
        dlgDel.close(); $('#dlg-proj-settings').close();
        showProjectList();
        if (r && r.error) alert(`"${p.name}" was removed from Keelfleet, but its folder could not be deleted: ${r.error}`);
      })
      .catch((err) => { browsing = wasBrowsing; $('#pd-err').textContent = err.message; $('#pd-ok').disabled = false; });
  });

  $('#mg-ok').onclick = () => {
    const ask = mergeAsk; if (!dlgM.open || !ask || ask.sending) return;
    ask.sending = true; $('#mg-ok').disabled = true; $('#err-merge').textContent = '';
    const chosen = !$('#mg-into').disabled && $('#mg-into').value;
    const body = ask.action === 'decline' ? { note: $('#mg-note').value.trim() } : { sig: ask.sig, ...(ask.into || chosen ? { into: ask.into || chosen } : {}) };
    api('POST', `/api/merges/${ask.id}/${ask.action}`, body)
      .then(() => { if (mergeAsk === ask) { mergeAsk = null; dlgM.close(); } })
      .catch((err) => {
        if (mergeAsk !== ask) return;
        if (/HTTP 404/.test(err.message)) { $('#err-merge').textContent = 'This merge request is no longer open.'; return; } // keep the button disabled
        ask.sending = false; $('#mg-ok').disabled = false; $('#err-merge').textContent = err.message;
        if (err.data && err.data.canInto) { ask.into = err.data.canInto; $('#mg-ok').textContent = `Merge into ${err.data.canInto}`; }
      });
  };

  // ---------- model per agent: provider → engine → model (no API keys: each CLI signs in on its own) ----------
  // A custom teammate's command is edited in its own small dialog (the AI settings are for AI engines).
  function openAISettings(id) {
    const a = agentById(id); if (!a) return;
    if (a.engine === 'custom') return editCommand(a);
    aiAgent = a.id; aiAI.fill(a.engine, a.model);
    $('#ai-title').textContent = `${a.name}: AI settings`; $('#ai-err').textContent = ''; $('#ai-save').disabled = false;
    $('#ai-restart').textContent = a.live ? `${a.name} is running: it restarts to apply the change, and continues from its notes and branch.` : '';
    $('#dlg-ai').showModal(); $('#ai-provider').focus();
  }

  $('#form-ask').addEventListener('submit', (e) => {
    e.preventDefault(); const run = askRun; if (!run || $('#ask-ok').disabled) return;
    $('#ask-ok').disabled = true; $('#ask-err').textContent = '';
    Promise.resolve().then(() => run($('#ask-input').value.trim()))
      .then(() => { if (askRun === run) $('#dlg-ask').close(); })
      .catch((err) => { if (askRun === run) { $('#ask-err').textContent = err.message; $('#ask-ok').disabled = false; } });
  });

  // ---------- Edit agent: name, role and level (only you can; no crew command changes them) ----------
  // The server asks before promoting anyone to Manager or demoting the only Manager (409 needsConfirm).
  const LEVEL_ORDER = ['manager', 'lead', 'member', 'junior'];
  $('#form-edit-agent').addEventListener('submit', async (e) => {
    e.preventDefault(); const a = agentById(editAgentId); if (!a || $('#ea-save').disabled) return;
    const body = { name: $('#ea-name').value.trim(), roleKey: $('#ea-role').value, level: $('#ea-level').value };
    if ($('#ea-engine').value && $('#ea-engine').value !== a.engine) body.engine = $('#ea-engine').value;
    const runs = { model: $('#ea-model').value.trim(), effort: $('#ea-effort').value, tools: $('#ea-tools').value };
    if (!$('#ea-model').disabled && (body.engine || runs.model !== (a.model || ''))) body.model = runs.model;
    if (!$('#ea-effort').disabled && runs.effort !== (a.effort || '')) body.effort = runs.effort;
    if (!$('#ea-tools-wrap').hidden && runs.tools !== (a.tools || 'role')) body.tools = runs.tools;
    if (!body.name) { $('#ea-err').textContent = 'A name is required.'; return; }
    $('#ea-save').disabled = true; $('#ea-err').textContent = '';
    try {
      try { await api('POST', `/api/agents/${a.id}/edit`, body); }
      catch (err) {
        if (!(err.status === 409 && err.data && err.data.needsConfirm)) throw err;
        if (!confirm(err.message)) { $('#ea-save').disabled = false; return; }
        await api('POST', `/api/agents/${a.id}/edit`, { ...body, confirm: true });
      }
      $('#dlg-edit-agent').close();
    } catch (err) { $('#ea-err').textContent = err.message; $('#ea-save').disabled = false; }
  });

  // ---------- Rename project: the display name only (never the folder, .keelfleet or any branch) ----------
  const renameProject = (p = proj()) => p && askText({ title: `Rename ${p.name}`, label: 'Project name', value: p.name, ok: 'Rename',
    hint: `Only the name shown in Keelfleet changes. The folder (${p.path}), its .keelfleet data and every agent's branch stay as they are.`,
    submit: (name) => api('PATCH', `/api/projects/${p.id}`, { name }) });
  const editCommand = (a) => askText({ title: `${a.name}: command`, label: 'Command', value: a.command, ok: 'Save',
    hint: a.live ? `${a.name} is running: it restarts on the new command.` : 'It runs as you type it, in its working folder, the next time it starts.',
    submit: (command) => api('POST', `/api/agents/${a.id}/command`, { command }) });

  // ---------- command palette ----------
  let palItems = [], palSel = 0;
  function commands() {
    const list = [
      { label: 'New agent / teammate', run: () => openAgentDialog() },
      ...(proj() ? [{ label: 'Show a demo', run: () => demoAct('') }, ...(agents().some((a) => a.level === 'manager') ? [] : [{ label: 'Add a Captain', run: () => openAgentDialog({ captain: true }) }])] : []),
      { label: 'New blank project…', run: () => openProjectDlg('new') },
      { label: 'Open an existing folder as a project…', run: () => openProjectDlg('open') },
      { label: 'Project settings…', run: openProjectSettings },
      { label: 'Relocate project (its folder moved)…', run: () => { const p = proj(); if (p) relocateProject(p); } },
      { label: 'Clean up leftover worktrees, branches and logs…', run: () => { if (proj()) openCleanup(projectId); } },
      { label: 'Backups and restore…', run: openBackups },
      { label: `Recently deleted (${(S.trash || []).length})…`, run: openTrash },
      ...(canNotify() ? [{ label: notifyOn() ? 'Turn notifications off' : 'Notify me when something needs me', run: toggleNotify }] : []),
      ...(S.trash || []).slice().reverse().map((x) => ({ label: `Restore deleted ${x.kind}: ${x.label}`, hint: ago(x.at), run: () => restoreDeleted(x.id) })),
      { label: 'Take the guided tour', run: startTourUI },
      { label: 'Show the welcome screen', run: () => openWelcome(0) },
      { label: 'Load the sample project', run: () => loadSample() },
      ...(proj() ? [{ label: `Rename project: ${proj().name}…`, hint: 'display name only', run: () => renameProject() }] : []),
      ...[['simple', 'Simple'], ['dev', 'Developer']].filter(([v]) => v !== view).map(([v, l]) => ({ label: `Switch to ${l} view`, run: () => setView(v) })),
      { label: `Switch to ${document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'} theme`, run: () => $('#theme-toggle').click() },
      { label: 'Open Inbox', run: () => openTab({ kind: 'inbox' }) },
      { label: 'Open Tasks', run: () => openTab({ kind: 'tasks' }) },
      { label: 'Open Shared memory', run: () => openTab({ kind: 'memory' }) },
      { label: 'Open Lessons and playbooks', run: () => openTab({ kind: 'lessons' }) },
      ...Object.entries(S.engines).filter(([k]) => k !== 'shell').map(([k, v]) => ({ label: `Switch whole team to ${v.label}`, run: () => api('POST', `/api/projects/${projectId}/engine`, { engine: k }).catch(oops) })),
      { label: 'Change the access token…', run: rotateToken },
      { label: 'Checkpoint all running agents', run: () => agents().filter((a) => a.live).forEach((a) => act(a.id, 'checkpoint')) },
      { label: 'New task…', run: () => { const t = prompt('Task:'); if (t) api('POST', '/api/tasks', { projectId, title: t }).catch(oops); } },
    ];
    for (const a of agents()) {
      list.push({ label: `Open ${a.name}`, hint: a.roleLabel, run: () => openTab({ kind: 'agent', id: a.id }) });
      list.push({ label: `Show changes: ${a.name}`, hint: 'diff', run: () => openAgentChanges(a.id) });
      list.push(a.engine !== 'custom' ? { label: `AI settings: ${a.name}`, hint: modelText(a), run: () => openAISettings(a.id) } : { label: `Edit command: ${a.name}`, hint: a.command, run: () => editCommand(a) });
      list.push({ label: `Edit agent: ${a.name}…`, hint: 'name, role, level, engine, model, effort', run: () => openEditAgent(a) });
      list.push({ label: `${a.live ? 'Stop' : 'Resume'} ${a.name}`, run: () => act(a.id, a.live ? 'stop' : 'start') });
      if (a.isolate) list.push({ label: `Merge or push ${a.name}'s branch…`, hint: 'changes', run: () => { if (view !== 'dev') setView('dev'); openAgentChanges(a.id); } });
    }
    for (const p of S.projects) if (p.id !== projectId) list.push({ label: `Switch project: ${p.name}`, run: () => selectProject(p.id) });
    return list;
  }
  function openPalette() { if (!proj()) return openProjectDlg(); $('#palette-input').value = ''; palSel = 0; renderPalette(); $('#dlg-palette').showModal(); $('#palette-input').focus(); }
  function renderPalette() {
    const q = $('#palette-input').value.toLowerCase().trim();
    palItems = commands().filter((c) => !q || q.split(/\s+/).every((w) => c.label.toLowerCase().includes(w)));
    palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
    $('#palette-list').replaceChildren(...palItems.map((c, i) => el('li', { class: i === palSel ? 'sel' : '', onclick: () => runPal(i) }, el('span', {}, c.label), c.hint ? el('span', { class: 'k' }, c.hint) : null)));
  }
  function runPal(i) { const c = palItems[i]; $('#dlg-palette').close(); if (c) setTimeout(c.run, 0); }
  $('#palette-input').addEventListener('input', () => { palSel = 0; renderPalette(); });
  $('#palette-input').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { palSel = Math.min(palSel + 1, palItems.length - 1); renderPalette(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { palSel = Math.max(palSel - 1, 0); renderPalette(); e.preventDefault(); }
    else if (e.key === 'Enter') { runPal(palSel); e.preventDefault(); }
  });
  $('#btn-palette').onclick = openPalette;
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); openPalette(); }
    // Ctrl+K belongs to the terminal while you type there (F16).
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.shiftKey && !(e.ctrlKey && !e.metaKey && e.target.closest && e.target.closest('#term'))) { e.preventDefault(); openPalette(); }
  }, true);

  // ---------- access token (M10) ----------
  function askToken(why) {
    $('#tok-err').textContent = why || ''; $('#tok-input').value = '';
    if (!$('#dlg-token').open) $('#dlg-token').showModal();
    $('#tok-input').focus();
  }
  $('#form-token').onsubmit = (e) => {
    e.preventDefault();
    const t = AX.tokenFromInput($('#tok-input').value);
    if (!t) { $('#tok-err').textContent = 'That isn\'t a Keelfleet link or token.'; return; }
    signIn(t).then(() => location.reload(), (x) => { $('#tok-err').textContent = x.status === 401 ? 'That access token doesn\'t work.' : x.message; });
  };
  $('#dlg-token').addEventListener('cancel', (e) => e.preventDefault()); // nothing works without it
  async function rotateToken() {
    if (!confirm('Make a new access token? Other open tabs and the old link stop working; this tab switches to the new token.')) return;
    try {
      const r = await api('POST', '/api/token/rotate');
      TOKEN = r.key; store.set('keelfleet-key', TOKEN);
      alert(`Done. The new link is ${location.origin}/#token=${r.token}\nIt is also in the token file in Keelfleet's data folder.`);
    } catch (e) { oops(e); }
  }

  // ---------- boot ----------
  setInterval(() => { if (proj() && view === 'simple') renderSimple(); }, 10000);
  const boot = () => signInFirst().then(() => api('GET', '/api/state')).then((s) => { S = s; renderAll(); connect(); if (OB.shouldShow({ seen: !!store.get(OB.STORAGE_KEY), projects: S.projects.length })) openWelcome(0); })
    .catch((e) => {
      $('#conn').textContent = e.message === 'bad token' ? 'bad token' : e.message; $('#conn').className = 'pill bad'; show('#empty', false);
      if (e.message === 'bad token') askToken(TOKEN ? 'That access token doesn\'t work.' : ''); else setTimeout(boot, 3000); // F17
    });
  boot();
