// The Skills view (docs/design-role-skills.md): Library, Review and Editor. app.js opens it and gives it what it needs.
// Every text from a skill is put on the page as text, never as HTML.
window.KeelfleetSkillsView = ({ $, el, api, oops, time, project, state }) => {
  const dlg = $('#dlg-skills'); const body = $('#sk-body'); let tab = 'library'; let D = null; let batch = null; let open = null; let edit = null; let seq = 0;
  const pid = () => (project() ? project().id : ''); const q = () => `project=${encodeURIComponent(pid())}`;
  const err = (m) => { $('#sk-err').textContent = m || ''; };
  const run = (p) => p.then((r) => { err(''); return r; }).catch((e) => { err(e.message); throw e; });
  const quiet = () => { /* shown in the dialog */ };
  const btn = (text, onclick, attrs = {}) => el('button', { type: 'button', class: 'ghost small-btn', onclick, ...attrs }, text);
  const roleName = (r) => (state().roles[r] || {}).label || r;
  const short = (v) => String(v || '').slice(0, 8);
  const KIND = { default: 'Keelfleet', import: 'Imported', project: 'This project', lesson: 'Lesson', you: 'You' };
  const sourceText = (s) => [KIND[s.kind] || s.kind, s.kind === 'default' ? null : s.ref, s.commit ? `commit ${short(s.commit)}` : null, s.license || null].filter(Boolean).join(' · ');
  const check = (label, on, name, value) => { const i = el('input', { type: 'checkbox', name, value }); i.checked = !!on; return el('label', { class: 'sk-check' }, i, ` ${label}`); };
  const ticked = (root, name) => [...root.querySelectorAll(`input[name="${name}"]:checked`)].map((x) => x.value);
  const scopeSelect = (value) => { const s = el('select', { 'aria-label': 'Where it counts', class: 'sk-scope' }, el('option', { value: 'project', disabled: !pid() }, project() ? `Only ${project().name}` : 'This project'), el('option', { value: 'global' }, 'All projects')); s.value = value === 'project' && pid() ? 'project' : 'global'; return s; };
  const diffView = (files) => el('div', { class: 'diff sk-diff' }, files.flatMap((f) => [el('span', { class: 'file' }, `${f.path} (${f.state})`), ...(f.lines ? near(f.lines).map((l) => (l === null ? el('span', { class: 'hunk' }, '…') : el('span', { class: l.t === '+' ? 'add' : l.t === '-' ? 'del' : 'same' }, `${l.t} ${l.s}\n`))) : [el('span', {}, 'not a text file\n')])]));
  // Only lines near a change; null marks a gap.
  const near = (lines) => { const keep = lines.map((_, i) => lines.slice(Math.max(0, i - 3), i + 4).some((l) => l.t !== ' ')); const out = []; lines.forEach((l, i) => { if (keep[i]) out.push(l); else if (out.length && out.at(-1) !== null) out.push(null); }); return out; };

  async function load() {
    const n = ++seq; const d = await run(api('GET', `/api/skills?${q()}`)); if (n !== seq) return; D = d; draw();
  }
  function draw() {
    if (!D) return;
    for (const b of dlg.querySelectorAll('[data-sk]')) { const on = b.dataset.sk === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
    $('#sk-waiting').textContent = D.held.length ? ` (${D.held.length})` : '';
    body.setAttribute('aria-labelledby', `sk-tab-${tab}`);
    body.replaceChildren(...(tab === 'library' ? library() : tab === 'review' ? reviewList() : editor()).flat().filter(Boolean));
  }
  const go = (t) => { tab = t; err(''); draw(); };

  // ---------- Library ----------
  function library() {
    const groups = new Map(); for (const s of D.library) { const r = s.assignments.roles.length ? s.assignments.roles : [s.assignments.add.length ? '+' : '']; for (const x of r) groups.set(x, [...(groups.get(x) || []), s]); }
    const order = [...Object.keys(state().roles).filter((r) => groups.has(r)), ...['+', ''].filter((r) => groups.has(r))]; const imported = D.library.some((s) => s.source.kind === 'import');
    return [el('p', { class: 'muted small' }, 'An agent always sees the name and the one line of its skills. The rest is read only when a task fits. A skill never gives an agent more rights.'),
      imported || D.importsOff ? el('div', { class: 'row' }, btn(D.importsOff ? 'Turn imported skills back on' : 'Turn all imported skills off', () => run(api('POST', '/api/skills/imports', { off: !D.importsOff })).then(load).catch(quiet), { id: 'sk-imports' }), D.importsOff ? el('span', { class: 'small perm-reason' }, 'Imported skills are off everywhere.') : null) : null,
      ...order.map((r) => { const mates = D.agents.filter((a) => a.roleKey === r); return el('section', { class: 'sk-role', 'data-role': r }, el('h4', {}, r === '+' ? 'Chosen teammates only' : r ? roleName(r) : 'Nobody has these', mates.length ? el('span', { class: 'muted small' }, ` ${mates.map((a) => `${a.name}: about ${a.tokens} tokens always read${a.tokens > D.limit ? ` (over ${D.limit})` : ''}`).join(' · ')}`) : null),
        groups.get(r).map(row)); })];
  }
  function row(s) {
    const mates = D.agents; const names = (l) => l.map((x) => (mates.find((a) => a.id === x) || {}).name).filter(Boolean).join(', ');
    const status = s.status === 'disabled' ? 'Off' : !s.active ? 'Off (imports)' : 'On'; const host = el('div', {});
    const post = (action, b = {}) => run(api('POST', `/api/skills/item/${s.name}/${action}`, { scope: pid() && s.scope === 'project' ? 'project' : 'global', projectId: pid(), ...b })).then(load).catch(quiet);
    return el('div', { class: `sk-row${s.active ? '' : ' off'}`, 'data-skill': s.name }, el('div', { class: 'sk-top' }, el('b', { class: 'mono' }, s.name), el('span', { class: 'sk-status' }, status), s.edited ? el('span', { class: 'small' }, 'Changed') : null, s.newer ? el('span', { class: 'small perm-reason' }, 'Keelfleet has a newer version') : null,
      el('span', { class: 'sk-acts' }, btn('Edit', () => openEditor(s.name, s.scope), { 'aria-label': `Edit ${s.name}` }), btn('Who…', () => host.replaceChildren(...(host.firstChild ? [] : [who(s)])), { 'aria-label': `Who gets ${s.name}` }), btn(s.status === 'disabled' ? 'Turn on' : 'Turn off', () => post(s.status === 'disabled' ? 'on' : 'off'), { 'aria-label': `Turn ${s.name} ${s.status === 'disabled' ? 'on' : 'off'}` }))),
    el('div', { class: 'small' }, s.description), el('div', { class: 'muted small' }, `${sourceText(s.source)} · version ${short(s.version)} · used ${s.used} time${s.used === 1 ? '' : 's'}${s.scope === 'project' ? ' · this project only' : ''}${s.assignments.add.length && names(s.assignments.add) ? ` · also ${names(s.assignments.add)}` : ''}${s.assignments.remove.length && names(s.assignments.remove) ? ` · not ${names(s.assignments.remove)}` : ''}`), host);
  }
  function who(s) {
    const scope = scopeSelect(s.scope); const picks = D.agents.map((a) => { const x = el('select', { 'aria-label': `${a.name} and ${s.name}` }, el('option', { value: '' }, 'as its role'), el('option', { value: 'add' }, 'always'), el('option', { value: 'remove' }, 'never')); x.value = s.assignments.add.includes(a.id) ? 'add' : s.assignments.remove.includes(a.id) ? 'remove' : ''; return [a, x]; });
    const form = el('div', { class: 'sk-who' }, el('fieldset', {}, el('legend', {}, 'Roles'), Object.keys(state().roles).map((r) => check(roleName(r), s.assignments.roles.includes(r), 'role', r))),
      picks.length ? el('fieldset', {}, el('legend', {}, 'Teammates'), picks.map(([a, x]) => el('label', { class: 'sk-check' }, `${a.name} `, x))) : null,
      el('div', { class: 'row' }, scope, el('button', { type: 'button', onclick: () => run(api('POST', `/api/skills/item/${s.name}/assign`, { scope: scope.value, projectId: pid(), roles: ticked(form, 'role'), add: picks.filter(([, x]) => x.value === 'add').map(([a]) => a.id), remove: picks.filter(([, x]) => x.value === 'remove').map(([a]) => a.id) })).then(load).catch(quiet) }, 'Save')));
    return form;
  }

  // ---------- Review ----------
  const busy = (on) => { for (const b of body.querySelectorAll('button')) b.disabled = on; };
  function took(r) { if (r.batch) { batch = r; return load(); } batch = null; return (r.held && r.held.length === 1 ? openHeld(r.held[0]) : Promise.resolve()).then(load); }
  function reviewList() {
    if (open) return heldView(open);
    const input = el('input', { id: 'sk-ref', placeholder: 'owner/repo, a skills.sh or GitHub link, or a folder', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Skill to import' });
    const bring = () => { busy(true); err('Fetching…'); run(api('POST', '/api/skills/import', { ref: input.value, projectId: pid() })).then(took).catch(quiet).finally(() => busy(false)); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); bring(); } });
    const lesson = D.lessons.length ? el('select', { 'aria-label': 'Approved lesson' }, D.lessons.map((l) => el('option', { value: l.id }, l.text.slice(0, 90)))) : null;
    const many = batch ? el('div', { class: 'sk-batch' }, el('b', {}, `${batch.from} has ${batch.skills.length} skills. Take only the ones you want:`), el('div', { class: 'sk-pick' }, batch.skills.map((s) => el('label', { class: 'sk-check' }, el('input', { type: 'checkbox', name: 'pick', value: s.path }), ` ${s.name}`, el('span', { class: 'muted small' }, ` ${s.description}`)))),
      el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => { const b = batch; busy(true); run(api('POST', `/api/skills/import/${b.batch}`, { paths: ticked(body, 'pick'), projectId: pid() })).then((r) => { if (r.errors && r.errors.length) setTimeout(() => err(r.errors.join(' ')), 0); return took(r); }).catch(quiet).finally(() => busy(false)); } }, 'Hold these for review'), btn('Cancel', () => { batch = null; draw(); }))) : null;
    return [el('div', { class: 'sk-import' }, el('label', { for: 'sk-ref' }, 'Import a skill'), el('div', { class: 'row' }, input, el('button', { type: 'button', id: 'sk-import', onclick: bring }, 'Import')), el('p', { class: 'hint' }, 'It is fetched into a holding area no agent can see. Nothing in it runs, and nobody gets it before you approve it here.')), many,
      lesson ? el('div', { class: 'row' }, lesson, btn('Make this lesson a skill', () => run(api('POST', '/api/skills/lesson', { lessonId: lesson.value, projectId: pid() })).then(took).catch(quiet))) : null,
      el('h4', {}, 'Waiting for you'), D.held.length ? D.held.map((h) => el('div', { class: 'sk-row', 'data-held': h.id }, el('div', { class: 'sk-top' }, el('b', { class: 'mono' }, h.name || h.source.ref), el('span', { class: 'sk-acts' }, h.files ? el('button', { type: 'button', class: 'small-btn', onclick: () => openHeld(h.id).then(draw).catch(quiet) }, 'Read and decide') : el('button', { type: 'button', class: 'small-btn', onclick: () => { busy(true); err('Fetching…'); run(api('POST', `/api/skills/held/${h.id}/fetch`, { projectId: pid() })).then(took).catch(quiet).finally(() => busy(false)); } }, 'Fetch to read it'), btn('Reject', () => run(api('POST', `/api/skills/held/${h.id}/reject`, { projectId: pid() })).then(load).catch(quiet), { 'aria-label': `Reject ${h.name || h.source.ref}` }))),
        h.description ? el('div', { class: 'small' }, h.description) : null, el('div', { class: 'muted small' }, [`From ${h.by}`, sourceText(h.source), h.why, h.files ? `${h.files} file${h.files === 1 ? '' : 's'}` : 'not fetched yet'].filter(Boolean).join(' · ')))) : el('p', { class: 'muted' }, 'Nothing is waiting.')];
  }
  async function openHeld(hid) { open = await run(api('GET', `/api/skills/held/${hid}?${q()}`)); }
  function heldView(h) {
    const bad = h.warnings.filter((w) => w.level === 'danger').length; const scope = scopeSelect(h.projectId ? 'project' : 'global'); const was = h.replaces && h.replaces.assignments; const roles = was && was.roles.length ? was.roles : h.roles || [];
    const ack = bad ? check(`I read the ${bad} serious warning${bad === 1 ? '' : 's'} and still want it`, false, 'ack', '1') : null;
    const back = () => { open = null; return load(); }; const form = el('fieldset', {}, el('legend', {}, 'Who gets it'), Object.keys(state().roles).map((r) => check(roleName(r), roles.includes(r), 'role', r)), D.agents.map((a) => check(a.name, was && was.add.includes(a.id), 'agent', a.id)));
    const approve = () => run(api('POST', `/api/skills/held/${h.id}/approve`, { version: h.version, scope: scope.value, projectId: pid(), roles: ticked(form, 'role'), agents: ticked(form, 'agent'), acknowledged: ticked(body, 'ack').length > 0 })).then(back).catch(quiet);
    return [btn('← All waiting skills', () => { open = null; err(''); draw(); }), el('h4', { class: 'mono' }, h.name), el('p', {}, h.description), el('p', { class: 'muted small' }, [`From ${h.by}`, sourceText(h.source), h.source.from, h.why, `version ${short(h.version)}`].filter(Boolean).join(' · ')),
      h.warnings.length ? el('div', { class: `sk-warn${bad ? ' danger' : ''}`, role: 'note' }, el('b', {}, bad ? `${bad} serious warning${bad === 1 ? '' : 's'}${h.warnings.length > bad ? ` and ${h.warnings.length - bad} to look at` : ''}` : `${h.warnings.length} thing${h.warnings.length === 1 ? '' : 's'} to look at`), el('ul', {}, h.warnings.map((w) => el('li', { class: w.level }, el('span', { class: 'mono small' }, `${w.file}${w.line ? `:${w.line}` : ''} `), w.says, w.quote ? el('div', { class: 'mono small sk-quote' }, w.quote) : null)))) : el('p', { class: 'small' }, 'The check found nothing. It can miss things: read the text before you approve.'),
      h.replaces ? el('div', {}, el('h4', {}, h.replaces.diff.length ? `What changes in ${h.name} (${KIND[h.replaces.source.kind]}, version ${short(h.replaces.version)})` : `Same as the ${h.name} you have`), h.replaces.diff.length ? diffView(h.replaces.diff) : null) : null,
      el('h4', {}, `Every file (${h.files.length})`), ...h.files.map((f, i) => el('details', { class: 'sk-file', open: i === 0 || h.files.length < 4 }, el('summary', { class: 'mono small' }, `${f.path} · ${f.bytes} bytes`), el('pre', { class: 'perm-cmd mono' }, f.text == null ? '(not a text file)' : f.text))),
      form, ack, el('div', { class: 'row' }, scope, el('button', { type: 'button', class: 'good', id: 'sk-approve', onclick: approve }, 'Approve this version'), el('button', { type: 'button', class: 'danger', id: 'sk-reject', onclick: () => run(api('POST', `/api/skills/held/${h.id}/reject`, { projectId: pid() })).then(back).catch(quiet) }, 'Reject and delete'))];
  }

  // ---------- Editor ----------
  async function openEditor(name, scope) {
    edit = { name, scope: scope === 'project' && pid() ? 'project' : 'global' }; edit.x = await run(api('GET', `/api/skills/item/${name}?scope=${edit.scope}&projectId=${encodeURIComponent(pid())}`)).catch(() => null); edit.text = null; go('editor');
  }
  function editor() {
    const pick = el('select', { id: 'sk-pick', 'aria-label': 'Skill to edit', onchange: () => leave() && openEditor(pick.value, (D.library.find((s) => s.name === pick.value) || {}).scope) }, el('option', { value: '' }, 'Choose a skill…'), D.library.map((s) => el('option', { value: s.name }, s.name))); pick.value = edit ? edit.name : '';
    if (!edit || !edit.x) return [pick, el('p', { class: 'muted' }, 'Choose a skill to read or change it.')];
    const x = edit.x; const now = x.files.find((f) => f.path === 'SKILL.md').text; const scope = scopeSelect(edit.scope); scope.onchange = () => { if (leave()) openEditor(x.name, scope.value); else scope.value = edit.scope; };
    const area = el('textarea', { id: 'sk-text', class: 'mono', rows: '18', spellcheck: 'false', 'aria-label': `SKILL.md of ${x.name}` }); area.value = edit.text == null ? now : edit.text; area.oninput = () => { edit.text = area.value === now ? null : area.value; };
    const where = { scope: edit.scope, projectId: pid() }; const again = () => load().then(() => openEditor(x.name, edit.scope)); const view = el('div', {});
    return [el('div', { class: 'row' }, pick, scope), x.source.kind === 'default' ? el('p', { class: 'hint' }, 'Saving makes your own copy. A Keelfleet update never overwrites it.') : null, area,
      x.files.length > 1 ? el('p', { class: 'muted small' }, `Other files, as they are: ${x.files.filter((f) => f.path !== 'SKILL.md').map((f) => f.path).join(', ')}`) : null,
      el('div', { class: 'row' }, el('button', { type: 'button', id: 'sk-save', onclick: () => run(api('PUT', `/api/skills/item/${x.name}`, { ...where, md: area.value, base: x.version })).then(again).catch(quiet) }, 'Save as a new version'), btn('Undo my changes', () => { edit.text = null; draw(); }),
        x.source.kind !== 'default' ? !x.versions.some((v) => v.default) && btn('Remove', () => { if (confirm(`Remove ${x.name}? Nobody gets it any more.`)) run(api('POST', `/api/skills/item/${x.name}/remove`, where)).then(() => { edit = null; return load(); }).catch(quiet); }, { class: 'danger small-btn' }) : null),
      el('h4', {}, 'Versions'), el('ul', { class: 'sk-versions' }, x.versions.map((v) => el('li', { 'data-version': v.version }, el('span', { class: 'mono' }, short(v.version)), ` ${v.current ? 'in use' : ''} `, el('span', { class: 'muted small' }, [v.at ? time(v.at) : null, v.by, v.note].filter(Boolean).join(' · ')), v.current ? null : [btn('Compare', () => run(api('GET', `/api/skills/item/${x.name}?scope=${where.scope}&projectId=${encodeURIComponent(pid())}&version=${v.version}`)).then((r) => view.replaceChildren(el('b', { class: 'small' }, `What going back to ${short(v.version)} changes`), diffView(r.diff))).catch(quiet)), btn('Bring back', () => run(api('POST', `/api/skills/item/${x.name}/rollback`, { ...where, version: v.version })).then(again).catch(quiet))]))), view];
  }
  const leave = () => !edit || edit.text == null || confirm('Leave without saving your changes?');

  for (const b of dlg.querySelectorAll('[data-sk]')) {
    b.onclick = () => { if (tab !== 'editor' || b.dataset.sk === 'editor' || leave()) { if (tab === 'editor' && b.dataset.sk !== 'editor' && edit) edit.text = null; go(b.dataset.sk); } };
    b.onkeydown = (e) => { const all = [...dlg.querySelectorAll('[data-sk]')]; const i = all.indexOf(b) + ({ ArrowRight: 1, ArrowLeft: -1 }[e.key] || 0); if (e.key.startsWith('Arrow') && all[i]) { all[i].focus(); all[i].click(); } };
  }
  $('#sk-close').onclick = () => { if (leave()) { if (edit) edit.text = null; dlg.close(); } };
  dlg.addEventListener('cancel', (e) => { if (!leave()) e.preventDefault(); else if (edit) edit.text = null; });
  return {
    open(to) { const p = project(); $('#sk-title').textContent = p ? `Skills · ${p.name}` : 'Skills'; tab = to || (p && p.skillsHeld ? 'review' : 'library'); open = null; edit = null; batch = null; D = null; err(''); body.replaceChildren(el('p', { class: 'muted' }, 'Loading…')); if (!dlg.open) dlg.showModal(); load().catch(quiet); },
    button() { const p = project(); const b = $('#btn-skills'); b.hidden = !p; if (!p) return; const n = p.skillsHeld || 0; const t = n ? `Skills · ${n} to review` : 'Skills'; if (b.textContent !== t) b.textContent = t; b.classList.toggle('warn', n > 0); },
  };
};
