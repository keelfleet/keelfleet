// What needs you: the cards for questions, permission requests, reviews, plans, merges and lessons, in both views.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// A15: what you just answered leaves Needs you at once, before the server's next state arrives. If the answer
// didn't go through, it comes back.
const settled = new Set();
function settle(ids, request) {
  for (const i of ids) settled.add(i);
  needsSig = ''; renderAll();
  return request.catch((e) => { for (const i of ids) settled.delete(i); needsSig = ''; renderAll(); oops(e); });
}
const answerPromptAs = (pid, option) => {
  const x = (S.prompts || []).find((y) => y.id === pid);
  const same = x ? S.prompts.filter((y) => y.key === x.key && y.projectId === x.projectId && y.routedTo === x.routedTo).map((y) => y.id) : [pid];
  return settle(same, api('POST', `/api/prompts/${pid}/answer`, { option }));
};
// Approve a finished task. An open FAIL asks first; a top-level task can be merged in the same press.
async function approveNow(t, merge = false) {
  const body = { status: 'done', sig: t.sig, ...(merge ? { merge: true } : {}) };
  const go = (extra) => api('PATCH', `/api/tasks/${t.id}`, { ...body, ...extra });
  settled.add(t.id); needsSig = ''; renderAll();
  try { await go({}); } catch (e) {
    if (e.status === 409 && e.data && e.data.needsConfirm) { if (confirm(e.message)) { try { await go({ confirm: true }); } catch (e2) { oops(e2); } } } else oops(e);
  } finally { settled.delete(t.id); needsSig = ''; renderAll(); }
}
// Everything that needs the human in one project (defaults to the current one). Also drives the tree's per-project badge.
function inboxItems(pid = projectId) {
  const mine = (x) => x.projectId === pid;
  const pr = (S.prompts || []).filter((x) => mine(x) && x.routedTo === 'human' && !settled.has(x.id));
  const seen = new Set(); const prompts = [];
  for (const x of pr) { const k = x.key + '|' + x.routedTo; if (seen.has(k)) continue; seen.add(k); prompts.push({ kind: 'prompt', id: x.id, at: x.at, x, group: pr.filter((y) => y.key === x.key && y.routedTo === x.routedTo) }); }
  const errs = S.agents.filter((a) => mine(a) && a.status === 'error').map((a) => ({ kind: 'error', id: a.id, at: a.lastStartedAt || 0, x: a }));
  const lim = S.agents.filter((x) => mine(x) && x.limitHit && x.live).map((x) => ({ kind: 'limit', id: 'lim' + x.id, at: 0, x }));
  const merges = (S.merges || []).filter((x) => mine(x) && x.status === 'open' && !settled.has(x.id)).map((x) => ({ kind: 'merge', id: x.id, at: x.at, x }));
  const P0 = S.projects.find((p) => p.id === pid); const demo = P0 && P0.demo && P0.demo.status === 'approval' ? [{ kind: 'demo', id: `demo:${P0.demo.at}`, at: P0.demo.at, x: P0 }] : [];
  const q = S.questions.filter((x) => mine(x) && x.status === 'open').map((x) => ({ kind: 'question', id: x.id, at: x.at, x }));
  const r = S.tasks.filter((x) => mine(x) && x.status === 'review' && (x.stage === 'human' || !x.stage) && !(x.checks || []).length && !settled.has(x.id)).map((x) => ({ kind: 'review', id: x.id, at: x.reviewRequestedAt || x.createdAt, x }));
  const l = S.lessons.filter((x) => mine(x) && x.status === 'pending').map((x) => ({ kind: 'lesson', id: x.id, at: x.at, x }));
  const stop = P0 && P0.budget && P0.budget.stopped; const budget = stop ? [{ kind: 'budget', id: `budget:${stop.at}`, at: stop.at, x: P0 }] : [];
  const plans = ((P0 && P0.teamPlans) || []).filter((x) => x.status === 'open' && !settled.has(x.id)).map((x) => ({ kind: 'plan', id: x.id, at: x.at, x }));
  const costs = ((P0 && P0.costWarnings) || []).filter((x) => x.status === 'open' && !settled.has(x.id)).map((x) => ({ kind: 'cost', id: x.id, at: x.at, x }));
  return [...budget, ...costs, ...prompts, ...plans, ...demo, ...errs, ...lim, ...merges, ...q, ...r, ...l].sort((a, b) => a.at - b.at);
}

// ---------- inbox cards (shared by both views) ----------
// F7: a long command is kept whole on the server; the card loads it and only then offers Approve.
const wholeCommands = new Map();
function commandBox(x) {
  const pre = el('pre', { class: 'perm-cmd mono', tabindex: '0' }, x.command); if (!x.long) return { box: pre, whole: true };
  const have = wholeCommands.get(x.id); const size = `The whole command: ${x.long.lines.toLocaleString()} line${x.long.lines === 1 ? '' : 's'}, ${x.long.chars.toLocaleString()} characters.`;
  if (have) { pre.textContent = have; return { box: el('div', {}, el('div', { class: 'muted small' }, size), pre), whole: true }; }
  const note = el('div', { class: 'muted small', role: 'status' }, 'Loading the whole command…');
  api('GET', `/api/prompts/${x.id}/command`).then((r) => {
    wholeCommands.set(x.id, r.command); if (wholeCommands.size > 50) wholeCommands.delete(wholeCommands.keys().next().value);
    pre.textContent = r.command; note.textContent = size; const card = note.closest('.permcard'); if (card) card.querySelectorAll('button[data-whole]').forEach((b) => { b.disabled = false; });
  }).catch((e) => { note.textContent = `Keelfleet couldn't load the whole command, so it can't be approved here: ${e.message}`; });
  return { box: el('div', {}, note, pre), whole: false };
}
function inboxCard(item, dark) {
  const cls = dark ? 'icard' : 'need';
  if (item.kind === 'prompt') {
    const x = item.x; const n = item.group.length;
    const who = n > 1 ? `${n} agents (${item.group.map((g) => g.agentName).join(', ')})` : x.agentName;
    if (x.kind === 'login') return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, `${who} needs you to sign in again`), el('div', { class: 'what' }, x.question),
      el('div', { class: 'muted small' }, 'Open a terminal, run the tool once (e.g. claude, then /login), then press Retry or Resume on the agent.')));
    // A14: what it wants to run, why, how risky it is, and the answer. One card for chat and terminal agents.
    const f = KeelChat.permFacts(x); const cmd = x.command ? commandBox(x) : null;
    const ans = (option) => answerPromptAs(x.id, option);
    return el('div', { class: `${cls} permcard risk-${x.risk || 'low'}` }, el('div', { class: 'body' },
      el('div', { class: 'who' }, `${who} ${n > 1 ? 'ask' : 'asks'} for permission`, f.badge ? el('span', { class: `risk-badge ${x.risk}` }, f.badge) : null, x.stuck ? el('span', { class: 'risk-badge stuck' }, 'Stuck request') : null),
      cmd ? cmd.box : el('div', { class: 'what' }, x.question),
      f.why ? el('div', { class: 'small' }, el('b', {}, 'Why: '), f.why) : null,
      f.reason ? el('div', { class: 'small perm-reason' }, f.reason) : null,
      x.stuck ? el('div', { class: 'small perm-reason' }, `${x.stuck}, so it came to you.`) : null,
      n > 1 ? el('div', { class: 'muted small' }, 'One answer applies to all of them.') : null,
      x.chat ? el('div', { class: 'row' }, el('button', { type: 'button', class: 'good', 'data-whole': '1', disabled: cmd && !cmd.whole ? true : undefined, onclick: () => ans('1') }, 'Approve'), el('button', { type: 'button', class: 'ghost', onclick: () => ans('deny') }, 'Deny'),
        x.always ? el('button', { type: 'button', class: 'ghost', title: 'Allow it now, and this exact command in this project from now on', onclick: () => ans('always') }, 'Always allow this command') : null)
        // A terminal agent: its CLI's own choices, in its order, none shown as the recommended one.
        : el('div', { class: 'opts' }, x.options.map((o) => el('button', { type: 'button', class: 'opt', onclick: () => ans(o.n) }, o.label)),
          el('button', { type: 'button', class: 'ghost', title: 'Answers no in its terminal', onclick: () => ans('deny') }, 'Deny'))));
  }
  if (item.kind === 'demo') {
    const d = item.x.demo;
    const risky = (d.reasons || []).length > 0; const pack = d.install; // H10: one card for the packages and the command
    return el('div', { class: `${cls} permcard risk-${risky ? 'high' : 'low'}` }, el('div', { class: 'body' }, el('div', { class: 'who' }, pack ? `Demo needs to install packages from ${pack.file}` : 'The demo needs your OK', risky ? el('span', { class: 'risk-badge high' }, 'High risk') : null),
      el('pre', { class: 'perm-cmd mono' }, pack ? `${pack.command}\n${d.command}` : d.command), pack ? el('div', { class: 'small' }, `Exactly the versions in ${pack.file}, then the app starts. You are asked again only when ${pack.file} changes.`) : null,
      el('div', { class: `small${risky ? ' perm-reason' : ' muted'}` }, `${risky ? `The command ${d.reasons.join('; ')}. ` : ''}It runs in a fresh copy of the main branch inside the project.`),
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'good', onclick: () => demoAct('approve', { at: d.at }) }, pack ? 'Install and run' : 'Run the demo'), el('button', { type: 'button', class: 'ghost', onclick: () => demoAct('stop') }, 'Cancel'))));
  }
  if (item.kind === 'plan' && item.x.kind === 'grow') { // G4: one more teammate, or an idle shared one from another project
    const x = item.x; const r = x.roles[0]; const pid = projectId;
    const send = (body) => settle([x.id], api('POST', `/api/projects/${pid}/plans/${x.id}`, body)).finally(() => { settled.delete(x.id); needsSig = ''; renderAll(); });
    return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, r.from ? `${x.byName} proposes bringing ${r.name} over from "${r.from.project}"` : `${x.byName} proposes adding ${r.name}`),
      el('div', { class: 'what plan-text' }, x.plan),
      el('div', { class: 'muted small' }, `${(S.roles[r.roleKey] || {}).label || r.roleKey}, ${x.estimate} for its part.${r.from ? ' It is shared and has no work there now.' : ''} It joins only if you accept.`),
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'good grow-accept', onclick: () => send({ accept: true }) }, 'Accept'),
        el('button', { type: 'button', class: 'ghost', onclick: () => askText({ title: `Don't add ${r.name}`, label: 'Anything the Captain should know?', ok: 'Say no', submit: (note) => api('POST', `/api/projects/${pid}/plans/${x.id}`, { accept: false, note }) }) }, 'No…'))));
  }
  if (item.kind === 'plan') {
    const x = item.x; const pid = projectId; const rolesNow = x.roles.map((r) => r.name).join(', ');
    const roles = el('input', { class: 'plan-roles', 'data-draft': `plan:${x.id}`, value: rolesNow, 'aria-label': 'Team for this goal', autocomplete: 'off', spellcheck: 'false' });
    const send = (body) => settle([x.id], api('POST', `/api/projects/${pid}/plans/${x.id}`, body)).finally(() => { settled.delete(x.id); needsSig = ''; renderAll(); });
    // Unchanged roles are accepted as proposed; edited ones are read again by the server.
    const accept = () => send({ accept: true, ...(roles.value.trim() !== rolesNow ? { roles: roles.value } : {}) });
    return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, `${x.byName} proposes a plan and a team`),
      el('div', { class: 'what plan-text' }, x.plan),
      el('label', { class: 'small' }, 'Team (edit it to change who joins, for example "Builder, Critic")', roles),
      (x.skills || []).some((s) => s.skills.length) ? el('div', { class: 'small plan-skills' }, 'Skills: ', x.skills.filter((s) => s.skills.length).map((s) => `${s.name} (${s.skills.join(', ')})`).join('; ')) : null,
      el('div', { class: 'muted small' }, `${x.size[0].toUpperCase()}${x.size.slice(1)} goal, ${x.estimate}.${x.roles.some((r) => !r.have) ? ' New teammates start when they get their first task.' : ''}`),
      el('div', { class: 'row' }, el('button', { type: 'button', class: 'good', onclick: accept }, 'Accept'),
        el('button', { type: 'button', class: 'ghost', onclick: () => askText({ title: 'Send the plan back', label: 'What should change?', ok: 'Send back', submit: (note) => api('POST', `/api/projects/${pid}/plans/${x.id}`, { accept: false, note }) }) }, 'Send back…'))));
  }
  if (item.kind === 'budget') {
    return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, 'The budget is used up'), el('div', { class: 'what' }, item.x.budget.stopped.text),
      el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => openUsage(item.x.id) }, 'Change the budget…'))));
  }
  if (item.kind === 'cost') { // H7
    const w = item.x; const pid = projectId; const close = () => settle([w.id], api('POST', `/api/projects/${pid}/cost-warnings/${w.id}/dismiss`)).finally(() => { needsSig = ''; renderAll(); });
    return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, w.kind === 'reviewer' ? `${w.name} costs more than the builders` : `${w.name} uses a large part of this goal's estimate`), el('div', { class: 'what' }, w.text),
      el('div', { class: 'small' }, el('b', {}, 'Main reason: '), w.reason), w.fix ? el('div', { class: 'muted small' }, w.fix) : null,
      el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => openUsage(pid) }, 'Open usage'), el('button', { type: 'button', class: 'ghost', onclick: close }, 'Dismiss'))));
  }
  if (item.kind === 'error') {
    const a = item.x;
    return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, `${a.name} couldn't start`), el('div', { class: 'what' }, a.lastError || ''),
      el('div', { class: 'row' }, el('button', { onclick: () => act(a.id, 'start') }, 'Retry'),
        a.chatFallback && a.chatFallback.ask ? el('button', { type: 'button', class: 'ghost', onclick: () => api('POST', `/api/agents/${a.id}/mode`, { mode: 'terminal' }).then(() => act(a.id, 'start')).catch(oops) }, 'Run in the terminal') : null)));
  }
  if (item.kind === 'limit') {
    const x = item.x;
    return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, `${x.name} is running out of ${x.engineLabel} usage`), el('div', { class: 'what' }, x.limitHit),
      el('div', { class: 'row' }, 'Switch to', engineSelect(x.engine, (e) => switchAgent(x, e)))));
  }
  if (item.kind === 'merge') {
    const m = item.x;
    if (m.kind === 'final') { // the last step: everything that is approved goes into the main branch (A19, A22)
      const into = m.target || (m.branches[0] || {}).target || 'the main branch';
      return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, `Last step: merge into ${into}`),
        el('div', { class: 'what' }, el('b', {}, m.title), el('div', { class: 'muted' }, m.taskId ? 'You approved it. It is finished once this work is merged:' : 'This work is approved but not in the main branch yet:')),
        el('ul', { class: 'filelist' }, m.branches.map((b) => el('li', {}, el('b', {}, b.agent), ` ${b.branch} · ${b.commits === null ? 'git can\'t tell how many commits' : `${b.commits} commit${b.commits === 1 ? '' : 's'}`}`, b.late ? el('div', { class: 'small perm-reason' }, b.late === 'unknown' ? 'Git can\'t tell which of them came after the last review' : `${b.late} of them came after the last review`) : null, b.error ? el('div', { class: 'small perm-reason' }, b.error) : null))),
        (m.merged || []).length ? el('div', { class: 'muted small' }, `Already merged: ${m.merged.join(', ')}`) : null,
        el('div', { class: 'row' }, el('button', { type: 'button', class: 'good', onclick: () => settle([m.id], api('POST', `/api/merges/${m.id}/approve`, { sig: m.sig })).finally(() => { settled.delete(m.id); needsSig = ''; renderAll(); }) }, m.error ? 'Try the merge again' : `Merge into ${into}`),
          el('button', { type: 'button', class: 'ghost', onclick: () => openAgentChanges(m.agentId) }, 'See changes'),
          el('button', { type: 'button', class: 'ghost', onclick: () => openMergeDialog(m, 'decline') }, 'Decline…'))));
    }
    // You pick the branch in the merge dialog, so none is named here.
    return el('div', { class: cls }, el('div', { class: 'body' }, el('div', { class: 'who' }, `${m.requestedBy} asks to merge ${m.agentName}'s work`),
      el('div', { class: 'what' }, el('b', {}, m.title), m.note ? el('div', { class: 'muted' }, m.note) : null, m.late ? el('div', { class: 'small perm-reason' }, m.late === 'unknown' ? 'Git can\'t tell which commits on it came after the last review' : `${m.late} commit${m.late === 1 ? '' : 's'} on it came after the last review`) : null),
      el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => openMergeDialog(m, 'approve') }, 'Merge…'),
        el('button', { type: 'button', class: 'ghost', onclick: () => openAgentChanges(m.agentId) }, 'See changes'),
        el('button', { type: 'button', class: 'ghost', onclick: () => openMergeDialog(m, 'decline') }, 'Decline…'))));
  }
  if (item.kind === 'question') {
    const q = item.x; const a = agentById(q.agentId);
    const input = el('input', { 'aria-label': `Your answer to ${q.agentName || 'the question'}`, placeholder: 'Type your answer', 'data-draft': `question:${q.id}` });
    return el('div', { class: cls }, el('div', { class: 'body' },
      el('div', { class: 'who' }, `${a ? a.name : 'An agent'} has a question`), el('div', { class: 'what' }, q.text),
      el('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) api('POST', `/api/questions/${q.id}/answer`, { text: input.value.trim() }).catch(oops); } }, input, el('button', {}, 'Answer'))));
  }
  if (item.kind === 'review') {
    const t = item.x; const a = agentById(t.agentId);
    const reason = el('input', { 'aria-label': `What needs fixing in ${t.title}`, placeholder: 'What needs fixing? (to send it back)', 'data-draft': `review:${t.id}` });
    return el('div', { class: cls }, el('div', { class: 'body' },
      el('div', { class: 'who' }, t.disputed ? `${a ? a.name : 'An agent'}'s work is still disputed after ${t.disputed.rounds} rounds. You decide` : `${a ? a.name : 'An agent'} finished a task. Please review it`),
      el('div', { class: 'what' }, el('b', {}, t.title), t.summary ? el('div', { class: 'muted' }, `"${t.summary}"`) : null),
      reviewFacts(t),
      el('div', { class: 'row' },
        el('button', { class: 'good', onclick: () => approveNow(t) }, 'Approve'),
        t.top ? el('button', { class: 'good', title: 'Approve it, and merge the team\'s approved work into the main branch', onclick: () => approveNow(t, true) }, 'Approve and merge') : null,
        a && a.isolate ? el('button', { class: 'ghost', onclick: () => openAgentChanges(a.id) }, 'See changes') : null,
        reason, el('button', { class: 'ghost', onclick: () => api('PATCH', `/api/tasks/${t.id}`, { status: 'doing', note: reason.value }).catch(oops) }, 'Send back'))));
  }
  const l = item.x;
  const text = el('textarea', { rows: 2, 'aria-label': 'The lesson', 'data-draft': `lesson:${l.id}` }); text.defaultValue = l.text;
  const scope = el('select', { 'aria-label': 'Who learns it', 'data-draft': `lesson-scope:${l.id}` }, el('option', { value: 'role' }, `All future ${(S.roles[l.roleKey] || {}).label || ''} agents`), el('option', { value: 'project' }, 'This project only'));
  scope.value = l.scope;
  return el('div', { class: cls }, el('div', { class: 'body' },
    el('div', { class: 'who' }, `${l.agentName} learned something`), el('div', { class: 'muted small' }, 'Approve it to make future agents smarter. You can edit it first.'),
    text, el('div', { class: 'row' }, el('span', { class: 'muted small' }, 'Share with'), scope,
      el('button', { class: 'good', onclick: () => api('POST', `/api/lessons/${l.id}/approve`, { text: text.value, scope: scope.value }).catch(oops) }, 'Approve'),
      el('button', { class: 'ghost', onclick: () => api('POST', `/api/lessons/${l.id}/reject`).catch(oops) }, 'Discard'))));
}

// ---------- SIMPLE VIEW ----------
// Task board: concise cards (title, assignee, status, priority). Details and comments open in a dialog.
// What each card shows comes from /cards.js (lib/cards.js), which the tests check too.
const C = window.KeelfleetCards;

// ---------- task search and filters (lib/taskfilter.js): one filter per project, shared by both views ----------
// "Needs you": blocked work first, then approvals, then the rest (ranked by /attention.js).
const A = window.KeelfleetAttention;
const askMessage = (a) => { const t = prompt(`Message to ${a.name}:`); if (t) api('POST', `/api/agents/${a.id}/send`, { text: t }).catch(oops); };
function attentionCard(item, dev = false) {
  if (item.kind === 'blocked-agent') {
    const a = agentById(item.x.id); if (!a) return null;
    return el('div', { class: 'need' }, el('div', { class: 'body' },
      el('div', { class: 'who' }, `${a.name} is blocked`), el('div', { class: 'what' }, item.x.text || 'It cannot carry on without help.'),
      el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => (dev ? openTab({ kind: 'agent', id: a.id }) : openSimpleAgent(a.id)) }, 'Open details'),
        a.live ? el('button', { type: 'button', class: 'ghost', onclick: () => askMessage(a) }, 'Message')
          : el('button', { type: 'button', class: 'ghost', onclick: () => act(a.id, 'start') }, a.status === 'error' ? 'Retry' : 'Resume'))));
  }
  if (item.kind === 'blocked-task') {
    const t = item.x; const a = t.agentId ? agentById(t.agentId) : null;
    return el('div', { class: 'need' }, el('div', { class: 'body' },
      el('div', { class: 'who' }, a ? `${a.name} is blocked on a task` : 'A task is blocked'),
      el('div', { class: 'what' }, el('b', {}, t.title), el('div', { class: 'muted' }, t.blockedReason || 'No reason given.')),
      el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => patchTask(t.id, { status: 'doing', note: `unblocked from the ${dev ? 'Developer' : 'Simple'} view` }) }, 'Unblock'),
        el('button', { type: 'button', class: 'ghost', onclick: () => openTaskDialog(t.id) }, 'Open task'))));
  }
  return inboxCard(item, dev);
}
// Several finished tasks waiting for you: approve them together (one with a failed check is left for you to see).
function approveAllButton(items) {
  const list = items.filter((i) => i.kind === 'review'); if (list.length < 2) return null;
  return el('button', { type: 'button', class: 'ghost small-btn', id: 's-approve-all', onclick: () => {
    if (!confirm(`Approve these ${list.length} tasks?\n${list.map((i) => `• ${i.x.title}`).join('\n')}`)) return;
    const ids = list.map((i) => i.x.id);
    settle(ids, api('POST', `/api/projects/${projectId}/approve-all`, { ids, sigs: Object.fromEntries(list.map((i) => [i.x.id, i.x.sig])) }).then((r) => { if (r.skipped.length) alert(`Not approved: ${r.skipped.map((x) => `${x.title} (${x.why})`).join(', ')}. Open them to decide.`); })).finally(() => { for (const i of ids) settled.delete(i); needsSig = ''; renderAll(); });
  } }, `Approve all ${list.length} tasks`);
}
// What needs you, ranked: the Simple view's "Needs you" and the header bell count the same things.
const needsYou = (list = agents()) => A.arrange({ inbox: inboxItems(), tasks: projectTasks(), captainHandles: captainHandling().map((x) => x.agentId),
  agents: list.map((a) => ({ id: a.id, name: a.name, stage: agentStage(a), text: a.plain ? a.plain.text : '', since: a.statusLine ? a.statusLine.since : 0 })) });
const needsSigOf = (all) => all.map((i) => `${i.kind}:${i.id}:${i.kind.startsWith('blocked') ? (i.x.text || i.x.blockedReason || '') : i.kind === 'prompt' ? `${i.x.routedTo}${i.x.stuck || ''}` : i.kind === 'merge' ? JSON.stringify([i.x.branches, i.x.late]) : i.kind === 'review' ? `${i.x.commentCount}${i.x.sig}` : ''}`).join('|');
function renderNeeds(list) {
  const att = needsYou(list);
  const all = [...att.urgent, ...att.later];
  const count = $('#s-needs-count'); count.hidden = !att.count; setText(count, String(att.count));
  $('#s-needs-wrap').classList.toggle('calm', !att.count);
  const sig = projectId + needsSigOf(all);
  if (sig === needsSig) return; needsSig = sig;
  if (!att.count) { $('#s-needs').replaceChildren(el('div', { class: 'all-clear' }, el('span', { class: 'all-clear-icon', 'aria-hidden': 'true' }, '✓'), 'You\'re all caught up. Nothing needs you right now.')); return; }
  const groups = [0, 1, 2].map((tier) => ({ tier, items: all.filter((i) => i.tier === tier) })).filter((g) => g.items.length);
  // M4: a half-typed answer, send-back reason or lesson edit survives the rebuild.
  DR.keep($('#s-needs'), () => $('#s-needs').replaceChildren(...groups.map((g) => el('div', { class: `need-group tier-${g.tier}` },
    el('h4', {}, A.TIER_LABEL[g.tier], el('span', { class: 'n' }, String(g.items.length)), g.tier === 1 ? approveAllButton(g.items) : null),
    ...g.items.map((i) => { const c = attentionCard(i); if (c) c.classList.add(`tier-${g.tier}`); return c; })))), document.activeElement);
}
