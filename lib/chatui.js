// The Chat view of an agent: messages, tool calls (collapsed), permission cards with Approve/Deny, and an
// input. Used by the Developer view's Chat tab and the Crew view's side drawer. buildView is pure (tested);
// createChat builds DOM with textContent only. Agent text goes through KeelChatMd (safe Markdown).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./chatmd'));
  else root.KeelChat = factory(root.KeelChatMd);
}(typeof self !== 'undefined' ? self : this, (MD) => {
  // Events (oldest first, updates already applied) -> the items the chat shows.
  function buildView(events) {
    const items = [];
    const tools = new Map();
    for (const e of events || []) {
      if (e.type === 'message') {
        if (e.role === 'keelfleet') items.push({ kind: 'brief', id: e.id, at: e.at, text: e.text, summary: firstLine(e.text) });
        else items.push({ kind: 'msg', id: e.id, at: e.at, role: e.role, text: e.text });
      } else if (e.type === 'tool_call') {
        const t = { kind: 'tool', id: e.id, at: e.at, toolId: e.toolId, name: e.name, title: e.title, input: e.input, files: e.files || [], state: 'running', result: '' };
        items.push(t); if (e.toolId) tools.set(e.toolId, t);
      } else if (e.type === 'tool_result') {
        const t = e.toolId && tools.get(e.toolId);
        const state = e.denied ? 'denied' : e.ok ? 'ok' : 'failed';
        if (t) Object.assign(t, { state, result: e.text || '', exitCode: e.exitCode });
        else if (!e.ok) items.push({ kind: 'tool', id: e.id, at: e.at, title: e.denied ? 'Denied' : 'A tool failed', state, result: e.text || '', files: [] });
      } else if (e.type === 'permission_request') items.push({ kind: 'perm', ...e });
      else if (e.type === 'status') items.push({ kind: 'status', id: e.id, at: e.at, text: e.text || e.state });
      else if (e.type === 'error') items.push({ kind: 'error', id: e.id, at: e.at, text: e.text, fatal: !!e.fatal });
    }
    // A tool still "running" when a later turn ended (stopped, interrupted) is shown as not finished.
    return items;
  }
  const firstLine = (t) => { const l = String(t || '').split('\n').find((x) => x.trim()) || ''; return l.length > 110 ? `${l.slice(0, 109)}…` : l; };
  // Apply one event to a list: an event with a known id replaces the old copy (a permission that was answered).
  function applyEvent(list, e) {
    const i = list.findIndex((x) => x.id === e.id);
    if (i >= 0) list[i] = e; else list.push(e);
    if (list.length > 500) list.splice(0, list.length - 500);
    return list;
  }
  // What the banner over the chat says for this agent (null: nothing).
  function banner(a) {
    if (!a) return null;
    const terminalOnly = !a.chatCapable && !a.chatWhy;
    if (terminalOnly) return { kind: 'info', text: `${a.engineLabel || 'This engine'} runs in a terminal only: Keelfleet doesn't support a chat mode for it yet.`, action: 'terminal' };
    if (a.chatWhy) return { kind: 'info', text: a.chatWhy, action: 'terminal' };
    if (a.modeNow === 'terminal') {
      const why = a.chatFallback ? ` Chat stopped earlier: ${a.chatFallback.why}.` : '';
      return { kind: a.chatFallback ? 'warn' : 'info', text: `${a.name} runs in its terminal.${why} Switch to Chat to keep the same conversation here.`, action: 'switch' };
    }
    if (!a.live) return { kind: 'info', text: a.status === 'error' ? `${a.name} couldn't start: ${a.lastError || 'unknown error'}` : `${a.name} is stopped.`, action: 'start' };
    return null;
  }
  // The words on a permission card, the same in the chat and in Needs you (pure, tested).
  function permFacts(p) {
    const reasons = (p.reasons || []).join('; ');
    return {
      badge: p.risk === 'high' ? 'High risk' : p.risk === 'low' ? 'Low risk' : '',
      why: (p.why || p.detail) && (p.why || p.detail) !== p.command && (p.why || p.detail) !== p.title ? p.why || p.detail : '',
      reason: p.risk === 'high' && reasons ? `Only you can answer it: it ${reasons}.` : reasons && p.routedTo === 'human' ? `${reasons[0].toUpperCase()}${reasons.slice(1)}.` : '',
      who: !p.routedTo || p.routedTo === 'human' ? 'Waiting for you.' : `${p.routedTo === 'captain' ? 'The Captain' : p.approver || p.approverName || 'Its lead'} is handling this; you can still answer.`,
    };
  }
  // Everything a permission card shows that can change while it is open (F8).
  const permSig = (events) => events.filter((e) => e.type === 'permission_request').map((e) => [e.id, e.status, e.routedTo, e.approver || e.approverName, e.stuck, e.risk, e.reasons, e.why, e.answer, e.by]);
  const PERM_STATE = { open: 'Waiting', answered: 'Answered', closed: 'Closed' };

  function createChat({ api, onAnswer = null, oops = () => {}, onTerminal = () => {}, onSwitch = () => {}, onStart = () => {}, compact = false }) {
    const doc = document;
    const h = (tag, attrs, ...kids) => {
      const n = doc.createElement(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
        else if (k === 'class') n.className = v;
        else n.setAttribute(k, v === true ? '' : String(v));
      }
      for (const k of kids.flat()) if (k != null && k !== false) n.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
      return n;
    };
    let agent = null; let events = []; let sig = '';
    const log = h('div', { class: 'chat-log', role: 'log', 'aria-live': 'polite', 'aria-label': 'Chat messages', tabindex: '0' });
    const bannerBox = h('div', { class: 'chat-banner', hidden: true });
    const input = h('textarea', { rows: '2', placeholder: 'Message this agent…', 'aria-label': 'Message' });
    const sendBtn = h('button', { type: 'submit', class: 'primary' }, 'Send');
    const stopBtn = h('button', { type: 'button', class: 'ghost', title: 'Stop what it is doing now (keeps the conversation)', hidden: true }, 'Stop');
    const working = h('div', { class: 'chat-working', hidden: true }, h('span', { class: 'dot' }), h('span', {}, 'Working…'));
    const form = h('form', { class: 'chat-input' }, input, h('div', { class: 'chat-buttons' }, stopBtn, sendBtn));
    const node = h('div', { class: `chat${compact ? ' compact' : ''}` }, bannerBox, log, working, form);
    const drafts = new Map();

    input.addEventListener('input', () => { if (agent) drafts.set(agent.id, input.value); });
    const sending = new Set(); // agents with a message on its way: Enter again must not send it twice (F6)
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const to = agent && agent.id; const raw = input.value; const text = raw.trim(); if (!text || !to || sending.has(to)) return;
      sending.add(to); sendBtn.disabled = true;
      // Only what was sent is cleared, and only for that agent: you may have typed on, or opened another chat (F7).
      api('POST', `/api/agents/${to}/send`, { text }).then(() => { if (drafts.get(to) === raw) drafts.delete(to); if (agent && agent.id === to && input.value === raw) input.value = ''; })
        .catch(oops).finally(() => { sending.delete(to); if (agent) sendBtn.disabled = sending.has(agent.id); if (agent && agent.id === to) input.focus(); });
    });
    stopBtn.addEventListener('click', () => agent && api('POST', `/api/agents/${agent.id}/interrupt`).catch(oops));

    const answer = (p, option) => onAnswer ? onAnswer(p.promptId, option) : api('POST', `/api/prompts/${p.promptId}/answer`, { option }).catch(oops);
    // F7: a long command is loaded whole; Approve waits for it.
    const whole = new Map();
    function permCommand(it) {
      const pre = h('pre', { class: 'perm-t mono', tabindex: '0' }, whole.get(it.promptId) || it.command || it.title);
      if (!it.long || whole.has(it.promptId) || it.status !== 'open') return pre;
      const note = h('div', { class: 'perm-d', role: 'status' }, 'Loading the whole command…');
      api('GET', `/api/prompts/${it.promptId}/command`).then((r) => {
        whole.set(it.promptId, r.command); pre.textContent = r.command; note.textContent = `The whole command: ${it.long.lines} line${it.long.lines === 1 ? '' : 's'}.`;
        const card = note.closest && note.closest('.perm'); if (card) card.querySelectorAll('button[data-whole]').forEach((b) => { b.disabled = false; });
      }).catch((e) => { note.textContent = `Keelfleet couldn't load the whole command, so it can't be approved here: ${e.message}`; });
      return h('div', {}, note, pre);
    }
    function item(it) {
      if (it.kind === 'msg') {
        const body = h('div', { class: 'md' }); body.appendChild(MD.render(it.text, doc));
        return h('div', { class: `msg ${it.role === 'you' ? 'u' : 'a'}` }, body);
      }
      if (it.kind === 'brief') return h('details', { class: 'brief', 'data-id': it.id }, h('summary', {}, h('span', { class: 'who' }, 'Keelfleet'), ` ${it.summary}`), h('pre', {}, it.text));
      if (it.kind === 'tool') {
        const mark = { running: '…', ok: '✓', failed: '✗', denied: '⊘' }[it.state];
        return h('details', { class: `tool ${it.state}`, 'data-id': it.id },
          h('summary', {}, h('span', { class: 'mark', 'aria-label': it.state }, mark), h('span', { class: 'title' }, it.title || it.name || 'tool'),
            it.files && it.files.length ? h('span', { class: 'files' }, it.files.join(', ')) : null),
          it.input ? h('pre', { class: 'in' }, it.input) : null,
          it.result ? h('pre', { class: 'out' }, it.result) : null);
      }
      if (it.kind === 'perm') {
        const open = it.status === 'open';
        if (it.auto) return h('div', { class: 'status-line auto', title: it.command || it.title }, `${it.answer === 'Denied' ? 'Denied' : 'Allowed'} by ${it.by}: ${it.title}`);
        const c = permFacts(it);
        return h('div', { class: `perm ${it.status} risk-${it.risk || 'low'}`, role: 'group', 'aria-label': `Permission request: ${it.title}` },
          h('div', { class: 'perm-h' }, h('span', { class: 'lbl' }, 'Permission'), c.badge ? h('span', { class: `risk-badge ${it.risk}` }, c.badge) : null, h('span', { class: 'state' }, open ? 'Needs an answer' : PERM_STATE[it.status] || it.status)),
          permCommand(it),
          c.why ? h('div', { class: 'perm-d' }, h('b', {}, 'Why: '), c.why) : null,
          open && c.reason ? h('div', { class: it.risk === 'high' ? 'perm-warn' : 'perm-d' }, c.reason) : null,
          it.stuck ? h('div', { class: 'perm-warn' }, `Stuck: ${it.stuck}.`) : null,
          h('div', { class: 'perm-who' }, open ? c.who : it.status === 'answered' ? `${it.answer} by ${it.by}${it.answerWhy ? `: ${it.answerWhy}` : ''}` : `Closed${it.closedWhy ? `: ${it.closedWhy}` : ''}`),
          open ? h('div', { class: 'perm-b' },
            it.always ? h('button', { class: 'ghost', type: 'button', title: 'Allow it now, and this exact command in this project from now on', onclick: () => answer(it, 'always') }, 'Always allow this command') : null,
            h('button', { class: 'ghost', type: 'button', onclick: () => answer(it, 'deny') }, 'Deny'), h('button', { class: 'primary', type: 'button', 'data-whole': '1', disabled: it.long && !whole.has(it.promptId), onclick: () => answer(it, '1') }, 'Approve')) : null);
      }
      if (it.kind === 'status') return h('div', { class: 'status-line' }, it.text);
      if (it.kind === 'error') return h('div', { class: `chat-err${it.fatal ? ' fatal' : ''}`, role: it.fatal ? 'alert' : null }, it.text);
      return null;
    }
    function renderBanner() {
      const b = banner(agent);
      bannerBox.hidden = !b; bannerBox.replaceChildren();
      if (!b) return;
      bannerBox.className = `chat-banner ${b.kind}`;
      const btn = b.action === 'switch' ? h('button', { type: 'button', class: 'primary', onclick: () => onSwitch(agent, 'chat') }, 'Switch to Chat')
        : b.action === 'terminal' ? h('button', { type: 'button', class: 'ghost', onclick: () => onTerminal(agent) }, 'Open the terminal')
          : b.action === 'start' ? h('button', { type: 'button', class: 'ghost', onclick: () => onStart(agent) }, agent.status === 'error' ? 'Retry' : 'Resume') : null;
      bannerBox.append(h('span', {}, b.text), btn);
    }
    function render() {
      if (!agent) return;
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
      const items = buildView(events);
      const next = JSON.stringify([agent.modeNow, agent.live, agent.chatCapable, agent.chatWhy, agent.chatFallback, agent.status, events.length, events.at(-1) && events.at(-1).id, permSig(events)]);
      renderBanner();
      const inChat = agent.modeNow === 'chat';
      working.hidden = !(agent.live && agent.working && inChat);
      stopBtn.hidden = !(agent.live && inChat);
      working.lastChild.textContent = agent.flag ? `Working… (${agent.flag.text})` : 'Working…';
      input.placeholder = agent.live ? (inChat ? `Message ${agent.name}…  (Enter sends, Shift+Enter for a new line)` : `Message ${agent.name} (typed into its terminal)`) : `${agent.name} is stopped: it reads your message when it starts`;
      if (next === sig) return;
      sig = next;
      const opened = new Set([...log.querySelectorAll('details[open]')].map((n) => n.getAttribute('data-id')));
      log.replaceChildren(...(items.length ? items.map(item).filter(Boolean) : [h('div', { class: 'chat-empty' }, inChat ? `No messages yet. ${agent.name}'s replies, tool calls and permission requests show here.` : 'No chat yet.')]));
      for (const n of log.querySelectorAll('details')) if (opened.has(n.getAttribute('data-id'))) n.setAttribute('open', '');
      if (nearBottom) log.scrollTop = log.scrollHeight;
    }
    return {
      node,
      // Show an agent (its live state from the snapshot) and its chat events.
      show(a, evs) {
        const changed = !agent || !a || agent.id !== a.id;
        agent = a; events = (evs || []).slice(); if (changed) { sig = ''; input.value = (a && drafts.get(a.id)) || ''; sendBtn.disabled = !!a && sending.has(a.id); }
        render();
        if (changed) log.scrollTop = log.scrollHeight;
      },
      update(a) { if (a && agent && a.id === agent.id) { agent = a; render(); } },
      setEvents(evs) { events = (evs || []).slice(); render(); },
      focus() { if (!input.disabled) input.focus(); },
      get agentId() { return agent && agent.id; },
    };
  }
  return { buildView, applyEvent, banner, permFacts, permSig, createChat };
}));
