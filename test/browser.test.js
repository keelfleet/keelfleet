// Browser tests: the real dashboard in headless Chrome (test/browser.js) against a real server (test/harness.js).
// They click what a person clicks: the Crew/Cards switch, Rename project, Edit agent, Promote someone to Manager.
// Skipped when no Chrome or Chromium is installed or it doesn't start (set CHROME_PATH to point at one).
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const { startServer, makeRepo, until } = require('./harness');
const fs = require('fs');
const path = require('path');
const { findChrome, launch, sleep } = require('./browser');
const { noBrowser } = require('./can');

const CHROME = findChrome();
const skip = noBrowser(CHROME);
let K, PID, page;
const team = {};

test.before(async () => {
  if (skip && process.env.KEELFLEET_REQUIRE_BROWSER) throw new Error(skip); // CI must not skip these quietly
  if (skip) return;
  const cli = path.join(__dirname, 'fake-structured.js');
  K = await startServer({ engines: { paid: { label: 'Paid', bin: 'node', chat: 'claude', chatStart: `node ${cli} {flags}`, start: `node ${cli}`, resume: `node ${cli}`, flags: '', automated: true, modelFlag: '--model' } } });
  PID = (await K.api('POST', '/api/projects', { path: makeRepo(), name: 'Shop' })).body.id;
  for (const [name, roleKey, level] of [['Captain', 'manager', 'manager'], ['Builder', 'developer', 'member']]) {
    team[name] = (await K.api('POST', '/api/agents', { projectId: PID, name, roleKey, level, engine: 'fake' })).body;
  }
  page = await launch(CHROME, { width: 1280, height: 900 });
  await page.go(`${K.U}/?token=${K.H}`);
  await page.eval(`localStorage.setItem('keelfleet-onboarded', '1'); localStorage.setItem('keelfleet-view', 'undefined'); return 1`);
  await page.go(`${K.U}/?token=${K.H}`);
  await page.until(`document.querySelector('#proj-name') && document.querySelector('#proj-name').textContent === 'Shop'`);
});
test.after(async () => { if (page) await page.close(); if (K) await K.stop(); });

const visible = (sel) => `(() => { const n = document.querySelector('${sel}'); return !!n && !n.closest('[hidden]') && n.getClientRects().length > 0; })()`;

test('a bad saved view ("undefined") loads Simple; clicking Crew and Cards keeps the Simple view', { skip }, async () => {
  assert.equal(await page.eval(`return ${visible('#simple')}`), true, 'Simple shows');
  assert.equal(await page.eval(`return localStorage.getItem('keelfleet-view')`), 'simple', 'the bad value is repaired');
  for (const layout of ['cards', 'crew', 'cards', 'crew']) {
    await page.eval(`document.querySelector('.layout-seg [data-layout="${layout}"]').click(); return 1`);
    await sleep(150);
    const r = await page.eval(`return { view: localStorage.getItem('keelfleet-view'), simple: ${visible('#simple')}, dev: ${visible('#dev')}, crew: ${visible('#s-crew')}, cards: ${visible('#s-team')}, pressed: document.querySelector('.layout-seg [data-layout="${layout}"]').getAttribute('aria-pressed') }`);
    assert.deepEqual(r, { view: 'simple', simple: true, dev: false, crew: layout === 'crew', cards: layout === 'cards', pressed: 'true' }, `after clicking ${layout}`);
  }
  // The header's switch still changes the view.
  await page.eval(`document.querySelector('.view-seg [data-view="dev"]').click(); return 1`);
  await page.until(visible('#dev'));
  assert.equal(await page.eval(`return localStorage.getItem('keelfleet-view')`), 'dev');
  await page.eval(`document.querySelector('.view-seg [data-view="simple"]').click(); return 1`);
  await page.until(visible('#simple'));
});

test('crew cards: every status dot, chip and line sits inside its card', { skip }, async () => {
  const long = 'Wire the Stripe webhook retries and idempotency keys into the order service, then document it';
  const t = (await K.api('POST', '/api/tasks', { projectId: PID, title: long, agentId: team.Builder.id })).body;
  assert.equal((await K.api('PATCH', `/api/tasks/${t.id}`, { status: 'blocked', note: 'needs the Captain to pick a payment provider first' })).status, 200);
  const card = `.crew-card[data-id="${team.Builder.id}"]`;
  await page.until(`document.querySelector('${card} .chip.bad')`);
  const out = await page.eval(`
    const bad = [];
    for (const c of document.querySelectorAll('.crew-card')) {
      const b = c.getBoundingClientRect();
      for (const k of c.querySelectorAll('.cc-dot, .chip, .cc-line, .cc-name, .cc-role, .cc-eng')) {
        const r = k.getBoundingClientRect();
        if (r.width && (r.right > b.right + 0.5 || r.left < b.left - 0.5 || r.bottom > b.bottom + 0.5)) bad.push(k.className);
      }
    }
    const chip = document.querySelector('${card} .chip.bad');
    return { bad, chipTitle: chip.title, lines: [...document.querySelectorAll('.crew-card .cc-line')].map((x) => x.parentElement.title) }`);
  assert.deepEqual(out.bad, [], 'nothing sticks out of a card');
  assert.match(out.chipTitle, /^Blocked by Captain/, 'the full chip text is in its tooltip');
  assert.ok(out.lines.includes(long), 'the full status is in the tooltip');
  assert.equal((await K.api('PATCH', `/api/tasks/${t.id}`, { status: 'todo' })).status, 200);
});

test('the Crew/Cards switch stays in the same place in both layouts; Pause all and + Add a teammate sit by the heading', { skip }, async () => {
  const pos = () => page.eval(`const r = document.querySelector('.layout-seg').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width)]`);
  await page.eval(`document.querySelector('.layout-seg [data-layout="crew"]').click(); return 1`); await sleep(150);
  const crew = await pos();
  await page.eval(`document.querySelector('.layout-seg [data-layout="cards"]').click(); return 1`); await sleep(150);
  assert.deepEqual(await pos(), crew, 'the switch did not move');
  const order = await page.eval(`return [...document.querySelector('.s-team-wrap .s-head').children].map((n) => n.id || n.className)`);
  assert.deepEqual(order, ['s-team-h', 's-cards-actions', 'seg layout-seg']);
  const left = await page.eval(`const a = document.querySelector('#s-add-agent').getBoundingClientRect(), s = document.querySelector('.layout-seg').getBoundingClientRect(); return a.right < s.left`);
  assert.equal(left, true, '+ Add a teammate is left of the switch');
  await page.eval(`document.querySelector('.layout-seg [data-layout="crew"]').click(); return 1`); await sleep(150);
});

test('the agent drawer from a Crew card has Details, Edit agent…, Resume or Stop; the Captain card keeps its role on one line', { skip }, async () => {
  const cap = `.crew-card[data-id="${team.Captain.id}"]`;
  await page.until(`document.querySelector('${cap}')`);
  const role = await page.eval(`const r = document.querySelector('${cap} .cc-role'); return { text: r.textContent, title: r.title, one: r.scrollHeight <= parseFloat(getComputedStyle(r).lineHeight) * 1.5 }`);
  assert.equal(role.one, true, 'one line'); assert.match(role.text, /^Eng\. manager/); assert.match(role.title, /^Engineering manager/);
  await page.eval(`document.querySelector('.crew-card[data-id="${team.Builder.id}"]').click(); return 1`);
  await page.until(`!document.querySelector('#crew-drawer').hidden && document.querySelector('#cd-actions button')`);
  const acts = await page.eval(`return [...document.querySelectorAll('#cd-actions button')].map((b) => b.textContent)`);
  assert.deepEqual(acts.slice(0, 2), ['Details', 'Edit agent…']);
  assert.ok(acts.includes('Stop') !== acts.includes('Resume') || acts.includes('Unpause') || acts.includes('Retry'), acts.join());
  await page.eval(`[...document.querySelectorAll('#cd-actions button')].find((b) => b.textContent === 'Edit agent…').click(); return 1`);
  await page.until(`document.querySelector('#dlg-edit-agent').open && document.querySelector('#ea-name').value === 'Builder'`);
  await page.eval(`document.querySelector('#ea-cancel').click(); return 1`);
  if (acts.includes('Stop')) {
    await page.eval(`[...document.querySelectorAll('#cd-actions button')].find((b) => b.textContent === 'Stop').click(); return 1`);
    await page.until(`[...document.querySelectorAll('#cd-actions button')].some((b) => b.textContent === 'Resume')`, 10000);
    await page.eval(`[...document.querySelectorAll('#cd-actions button')].find((b) => b.textContent === 'Resume').click(); return 1`);
    await page.until(`[...document.querySelectorAll('#cd-actions button')].some((b) => b.textContent === 'Stop')`, 10000);
  }
  await page.eval(`[...document.querySelectorAll('#cd-actions button')].find((b) => b.textContent === 'Details').click(); return 1`);
  await page.until(`document.querySelector('#dlg-agent-simple').open`);
  await page.eval(`document.querySelector('#as-close').click(); document.querySelector('#cd-close').click(); return 1`);
});

test('rename a project from the project menu: display name only, everywhere at once; empty and duplicate names refused', { skip }, async () => {
  await K.api('POST', '/api/projects', { path: makeRepo(), name: 'Other' });
  const before = (await K.state()).projects.find((p) => p.id === PID);
  const branch = (await K.agent('Builder')).branch;
  assert.ok(branch);
  await page.eval(`document.querySelector('#project-switch').click(); return 1`);
  await page.until(`[...document.querySelectorAll('#proj-menu [role=menuitem]')].some((x) => /Rename project/.test(x.textContent))`);
  await page.eval(`[...document.querySelectorAll('#proj-menu [role=menuitem]')].find((x) => /Rename project/.test(x.textContent)).click(); return 1`);
  await page.until(`document.querySelector('#dlg-ask').open`);
  const submit = (v) => page.eval(`document.querySelector('#ask-input').value = ${JSON.stringify(v)}; document.querySelector('#ask-ok').disabled = false; document.querySelector('#form-ask').requestSubmit(); return 1`);
  await submit('other');
  await page.until(`/already a project called "Other"/.test(document.querySelector('#ask-err').textContent)`);
  await submit('   ');
  await page.until(`/name is required/.test(document.querySelector('#ask-err').textContent)`);
  await submit('Storefront');
  await page.until(`!document.querySelector('#dlg-ask').open`);
  await page.until(`document.querySelector('#proj-name').textContent === 'Storefront' && document.title === 'Storefront · Keelfleet'`);
  await page.until(`[...document.querySelectorAll('#tree .tp .tname')].some((x) => x.textContent === 'Storefront')`);
  const after = (await K.state()).projects.find((p) => p.id === PID);
  assert.equal(after.name, 'Storefront');
  assert.equal(after.path, before.path, 'the folder is unchanged');
  assert.equal((await K.agent('Builder')).branch, branch, 'branches are unchanged');
});

test('edit agent from its Developer tab: promote a Member to Lead, then to Manager after confirming', { skip }, async () => {
  await page.eval(`document.querySelector('.view-seg [data-view="dev"]').click(); return 1`);
  await page.until(`document.querySelector('#tree li[data-local="a:${team.Builder.id}"] .trow')`);
  await page.eval(`document.querySelector('#tree li[data-local="a:${team.Builder.id}"] .trow').click(); return 1`);
  await page.until(`[...document.querySelectorAll('#agent-actions button')].some((b) => b.textContent === 'Edit agent…')`);
  await page.eval(`[...document.querySelectorAll('#agent-actions button')].find((b) => b.textContent === 'Edit agent…').click(); return 1`);
  await page.until(`document.querySelector('#dlg-edit-agent').open`);
  assert.deepEqual(await page.eval(`return [...document.querySelectorAll('#ea-level option')].map((o) => o.textContent)`), ['Manager', 'Lead', 'Member', 'Junior']);
  await page.eval(`const l = document.querySelector('#ea-level'); l.value = 'lead'; l.dispatchEvent(new Event('change')); document.querySelector('#form-edit-agent').requestSubmit(); return 1`);
  await until(async () => (await K.agent('Builder')).level === 'lead', 8000, 'Builder is a Lead');
  await page.until(`!document.querySelector('#dlg-edit-agent').open`);
  // Manager needs a confirmation (answered yes here).
  await page.eval(`[...document.querySelectorAll('#agent-actions button')].find((b) => b.textContent === 'Edit agent…').click(); return 1`);
  await page.until(`document.querySelector('#dlg-edit-agent').open`);
  await page.eval(`document.querySelector('#ea-level').value = 'manager'; document.querySelector('#form-edit-agent').requestSubmit(); return 1`);
  await until(async () => (await K.agent('Builder')).level === 'manager', 8000, 'Builder is a Manager');
  assert.ok(page.dialogs.some((d) => /^Make Builder a Manager\?/.test(d)), 'asked first');
  await page.eval(`document.querySelector('.view-seg [data-view="simple"]').click(); return 1`);
});

test('no Manager: the Captain panel says so and offers "Promote someone to Manager"', { skip }, async () => {
  assert.equal((await K.api('POST', `/api/agents/${team.Captain.id}/edit`, { level: 'member' })).status, 200, 'another Manager remains');
  assert.equal((await K.api('POST', `/api/agents/${team.Builder.id}/edit`, { level: 'member', confirm: true })).status, 200);
  await page.until(visible('#cs-none'));
  assert.equal(await page.eval(`return ${visible('#cs-msg')}`), false, 'no message box without a Captain');
  await page.eval(`document.querySelector('#cs-promote').click(); return 1`);
  await page.until(`document.querySelector('#dlg-edit-agent').open`);
  assert.deepEqual(await page.eval(`return { who: ${visible('#ea-who')}, level: document.querySelector('#ea-level').value, options: document.querySelectorAll('#ea-who option').length }`), { who: true, level: 'manager', options: 2 });
  await page.eval(`document.querySelector('#ea-who').value = '${team.Captain.id}'; document.querySelector('#ea-who').dispatchEvent(new Event('change')); document.querySelector('#form-edit-agent').requestSubmit(); return 1`);
  await until(async () => (await K.agent('Captain')).level === 'manager', 8000, 'Captain promoted back');
  await page.until(visible('#cs-msg'));
  assert.deepEqual(page.errors, [], 'no errors in the browser console');
});

// ---------- team flow ----------
const proj2 = async (name) => {
  const id = (await K.api('POST', '/api/projects', { path: makeRepo(), name })).body.id;
  return id;
};
const openProject = async (id, name) => {
  await page.eval(`localStorage.setItem('keelfleet-project', '${id}'); localStorage.setItem('keelfleet-view', 'simple'); return 1`);
  await page.go(`${K.U}/?token=${K.H}`);
  // The name is empty until the first state is there. The project menu is filled once, when it opens: opened before that, it stays without projects.
  await page.until(`document.querySelector('#proj-name').textContent !== ''`, process.env.CI ? 30000 : 8000);
  if (await page.eval(`return document.querySelector('#proj-name').textContent !== '${name}'`)) {
    await page.until(`document.querySelector('#project-switch')`);
    await page.eval(`document.querySelector('#project-switch').click(); return 1`);
    await page.until(`[...document.querySelectorAll('#proj-menu button')].some((b) => b.textContent.includes('${name}'))`);
    await page.eval(`[...document.querySelectorAll('#proj-menu button')].find((b) => b.textContent.includes('${name}')).click(); return 1`);
  }
  await page.until(`document.querySelector('#proj-name').textContent === '${name}'`);
};

test('A16: an empty project offers "Add a Captain", which opens the dialog filled in', { skip }, async () => {
  await openProject(await proj2('Empty'), 'Empty');
  assert.equal(await page.eval(`return ${visible('#cs-add-captain')} && !${visible('#cs-promote')}`), true);
  await page.eval(`document.querySelector('#cs-add-captain').click(); return 1`);
  const f = await page.eval(`return { open: !!document.querySelector('#dlg-agent[open], dialog[open] #form-agent'), name: document.querySelector('#ag-name').value, level: document.querySelector('#ag-level').value }`);
  assert.deepEqual(f, { open: true, name: 'Captain', level: 'manager' });
  await page.eval(`document.querySelector('#form-agent').closest('dialog').close(); return 1`);
});

test('A14, A15, A22: the permission card and Approve all; what you answer leaves Needs you at once', { skip }, async () => {
  const id = await proj2('Cards'); const ag = [];
  for (const name of ['Ann', 'Ben']) ag.push((await K.api('POST', '/api/agents', { projectId: id, name, roleKey: 'developer', engine: 'fake' })).body);
  await until(async () => (await K.state()).prompts.filter((p) => p.projectId === id && p.status === 'open').length === 2, 15000, 'prompts');
  await openProject(id, 'Cards');
  await page.until(`document.querySelector('#s-needs .permcard .risk-badge')`);
  assert.ok(!/Sends Esc|Dismiss prompt/.test(await page.eval(`return document.querySelector('#s-needs').textContent`)));
  await page.eval(`document.querySelector('#s-needs .permcard .opt').click(); return 1`);
  assert.equal(await page.eval(`return document.querySelectorAll('#s-needs .permcard').length`), 0, 'gone in the same moment');
  for (const a of ag) {
    await K.api('POST', '/api/tasks', { projectId: id, title: `Part ${a.name}`, agentId: a.id }); assert.equal((await K.crew(a, { cmd: 'done', text: 'x' })).status, 200);
  }
  await page.until(`document.querySelector('#s-approve-all')`);
  assert.ok((await page.eval(`return document.querySelector('#simple').textContent`)).includes('Waiting for you'));
  await page.eval(`window.confirm = () => true; document.querySelector('#s-approve-all').click(); return 1`);
  await page.until(`!document.querySelector('#s-approve-all')`);
  await until(async () => (await K.state()).tasks.filter((t) => t.projectId === id).every((t) => t.status === 'done'), 8000, 'approved');
});

test('A17: no line of the Crew view crosses another card', { skip }, async () => {
  const id = await proj2('Lines'); const by = {};
  for (const [name, roleKey, level] of [['Cap', 'manager', 'manager'], ['Arch', 'lead', 'lead'], ['Dev', 'developer', 'member']]) by[name] = (await K.api('POST', '/api/agents', { projectId: id, name, roleKey, level, engine: 'fake' })).body;
  await until(async () => (await K.state()).prompts.filter((p) => p.projectId === id && p.status === 'open').length === 3, 20000, 'prompts');
  await openProject(id, 'Lines');
  await page.eval(`document.querySelector('.layout-seg [data-layout="crew"]').click(); return 1`);
  await page.until(`document.querySelectorAll('#s-crew-main svg path').length > 0`); await sleep(300);
  const r = await page.eval(`
    const cards = [...document.querySelectorAll('.crew-card')].map((c) => c.getBoundingClientRect()); const bad = []; let lines = 0;
    for (const p of document.querySelectorAll('#s-crew-main svg path')) {
      if (p.closest('marker, .cc-dot, .crew-legend') || !p.getTotalLength || p.getTotalLength() < 20) continue; lines++;
      const m = p.getScreenCTM(); const n = p.getTotalLength(); const hit = new Set();
      for (let i = 0.04; i < 0.96; i += 0.02) { const q = p.getPointAtLength(n * i).matrixTransform(m); cards.forEach((c, k) => { if (q.x > c.left + 2 && q.x < c.right - 2 && q.y > c.top + 2 && q.y < c.bottom - 2) hit.add(k); }); }
      if (hit.size) bad.push([p.getAttribute('d'), [...hit]]);
    }
    return { lines, bad };`);
  assert.ok(r.lines > 0); assert.deepEqual(r.bad, []);
});

test('no console errors in any of it', { skip }, () => { assert.deepEqual((page.errors || []).filter(Boolean), []); });

test('B1: Edit agent lists every engine, greys out the missing ones, and says what a switch does', { skip }, async () => {
  await page.until(`document.querySelector('.crew-card')`);
  const id = await page.eval(`const c = [...document.querySelectorAll('.crew-card')].find((x) => /Dev/.test(x.textContent)); c.click(); return c.dataset.id`);
  await page.until(`[...document.querySelectorAll('button')].some((b) => /^Edit agent/.test(b.textContent) && b.getClientRects().length)`);
  await page.eval(`[...document.querySelectorAll('button')].find((b) => /^Edit agent/.test(b.textContent) && b.getClientRects().length).click(); return 1`);
  await page.until(`document.querySelector('#dlg-edit-agent[open]') && ![...document.querySelectorAll('#ea-engine option')].some((o) => /checking/.test(o.textContent))`, 30000);
  const r = await page.eval(`const s = document.querySelector('#ea-engine'); return { value: s.value, options: [...s.options].map((o) => [o.value, o.disabled, o.textContent]) }`);
  assert.equal(r.value, 'fake'); assert.ok(r.options.length >= 5);
  for (const [k, off, text] of r.options) assert.equal(off, /\((not installed|not signed in)\)$/.test(text), k);
  assert.ok(id); await page.eval(`document.querySelector('#ea-cancel').click(); return 1`);
  assert.deepEqual(page.errors, []);
});

test('E1, E11: usage shows on the card, in the drawer and in the header, and the Usage view explains it', { skip }, async () => {
  const id = await proj2('Spending');
  const a = (await K.api('POST', '/api/agents', { projectId: id, name: 'Spender', roleKey: 'developer', engine: 'paid' })).body;
  await until(async () => ((await K.state()).projects.find((p) => p.id === id).usage || {}).tokens > 0, 15000, 'a measured turn');
  await openProject(id, 'Spending');
  await page.until(`/9\\.7k/.test(document.querySelector('#btn-usage').textContent)`);
  await page.eval(`document.querySelector('.layout-seg [data-layout="crew"]').click(); return 1`);
  await page.until(`[...document.querySelectorAll('.crew-card .cc-use')].some((x) => x.textContent === '9.7k')`);
  await page.eval(`document.querySelector('.crew-card[data-id="${a.id}"]').click(); return 1`);
  await page.until(`/9\\.7k tokens/.test(document.querySelector('#cd-sub').textContent)`); await page.eval(`document.querySelector('#cd-close').click(); return 1`);
  await page.eval(`document.querySelector('#btn-usage').click(); return 1`);
  await page.until(`document.querySelectorAll('#us-body .us-table:not(#us-skills) table').length === 3`);
  const r = await page.eval(`const d = document.querySelector('#dlg-usage'); return { text: d.innerText, wide: d.scrollWidth <= d.clientWidth + 1 }`);
  for (const re of [/Spender/, /read from the cache/, /Where it goes/, /No budget is set/]) assert.match(r.text, re); assert.ok(r.wide, 'nothing is cut off sideways');
  await page.eval(`document.querySelector('#us-limit').value = '5'; document.querySelector('#us-save').click(); return 1`);
  await page.until(`/\\$0\\.00 of \\$5\\.00 used/.test(document.querySelector('#us-budget-now').textContent)`);
  if (process.env.KEELFLEET_SHOT) require('fs').writeFileSync(process.env.KEELFLEET_SHOT, await page.shot());
  await page.eval(`document.querySelector('#us-close').click(); return 1`);
  assert.deepEqual(page.errors, []);
});

test('E3, E4, E9, E13: the model shows on the card and in Edit agent, a team proposal can be changed, RTK is off', { skip }, async () => {
  const id = await proj2('Planning');
  const cap = (await K.api('POST', '/api/agents', { projectId: id, name: 'Planner', roleKey: 'manager', engine: 'paid', model: 'opus' })).body;
  await until(async () => (await K.state()).agents.find((a) => a.id === cap.id).live, 15000, 'the Captain is up');
  assert.equal((await K.crew(cap, { cmd: 'propose', text: 'Builder', plan: '1. Build it', size: 'small' })).status, 200);
  await openProject(id, 'Planning');
  await page.eval(`document.querySelector('.layout-seg [data-layout="crew"]').click(); return 1`);
  await page.until(`(document.querySelector('.crew-card[data-id="${cap.id}"] .cc-eng') || {}).textContent === 'opus'`);
  await page.until(`document.querySelector('#s-needs .plan-roles')`);
  const card = await page.eval(`const i = document.querySelector('#s-needs .plan-roles'); const b = i.closest('.body'); return { text: b.innerText, roles: i.value }`);
  assert.equal(card.roles, 'Builder'); assert.match(card.text, /Planner proposes a plan and a team/); assert.match(card.text, /Small goal, roughly/);
  await page.eval(`const i = document.querySelector('#s-needs .plan-roles'); i.value = 'Builder, Critic'; [...i.closest('.body').querySelectorAll('button')].find((b) => b.textContent === 'Accept').click(); return 1`);
  await until(async () => (await K.state()).agents.filter((a) => a.projectId === id).length === 3, 10000, 'the changed team joined');
  await page.until(`!document.querySelector('#s-needs .plan-roles')`);
  await page.eval(`document.querySelector('.crew-card[data-id="${cap.id}"]').click(); return 1`);
  await page.until(`[...document.querySelectorAll('button')].some((b) => /^Edit agent/.test(b.textContent) && b.getClientRects().length)`);
  await page.eval(`[...document.querySelectorAll('button')].find((b) => /^Edit agent/.test(b.textContent) && b.getClientRects().length).click(); return 1`);
  await page.until(`document.querySelector('#dlg-edit-agent[open]') && document.querySelector('#ea-runs').textContent`);
  const r = await page.eval(`const d = document.querySelector('#dlg-edit-agent'); return { model: document.querySelector('#ea-model').value, hint: document.querySelector('#ea-runs').textContent, wide: d.scrollWidth <= d.clientWidth + 1 }`);
  assert.equal(r.model, 'opus'); assert.match(r.hint, /By role \(Engineering manager\) it gets/); assert.ok(r.wide);
  if (process.env.KEELFLEET_SHOT2) require('fs').writeFileSync(process.env.KEELFLEET_SHOT2, await page.shot());
  await page.eval(`document.querySelector('#ea-cancel').click(); const c = document.querySelector('#cd-close'); if (c) c.click(); document.querySelector('#s-settings').open = true; return 1`);
  await page.until(`/RTK is not installed|is installed/.test((document.querySelector('.rtk') || {}).textContent || '')`, 20000);
  assert.equal(await page.eval(`return document.querySelector('.rtk input').checked`), false);
  assert.deepEqual(page.errors, []);
});

test('F7, F8, F3: the card loads a long command whole before Approve works; what still runs has a Stop button; the Critic\'s model is explained', { skip }, async () => {
  const id = await proj2('Findings'); const a = (await K.api('POST', '/api/agents', { projectId: id, name: 'Dev', roleKey: 'developer', engine: 'paid' })).body;
  await until(async () => { const x = (await K.state()).agents.find((y) => y.id === a.id); return x.live && !x.working; }, 15000, 'ready'); await openProject(id, 'Findings');
  const long = `touch -m ${Array.from({ length: 900 }, (_, i) => `file-${i}.txt`).join(' ')} the-very-end.txt`;
  await page.eval(`window.realFetch = window.fetch; window.letGo = null; window.fetch = (u, o) => /prompts.*command$/.test(String(u)) ? new Promise((r) => { window.letGo = () => r(window.realFetch(u, o)); }) : window.realFetch(u, o); return 1`);
  await K.api('POST', `/api/agents/${a.id}/send`, { text: `!perm ${long}`, track: false });
  await page.until(`document.querySelector('#s-needs .permcard button[data-whole]') && window.letGo`);
  assert.equal(await page.eval(`return document.querySelector('#s-needs .permcard button[data-whole]').disabled`), true, 'not before all of it is shown');
  await page.eval(`window.letGo(); window.fetch = window.realFetch; return 1`);
  await page.until(`/the-very-end\\.txt/.test(document.querySelector('#s-needs .permcard .perm-cmd').textContent) && !document.querySelector('#s-needs .permcard button[data-whole]').disabled`);
  const box = await page.eval(`const c = document.querySelector('#s-needs .permcard .perm-cmd'); return { scrolls: c.scrollHeight > c.clientHeight && getComputedStyle(c).overflowY !== 'visible', fits: c.getBoundingClientRect().right <= c.closest('.permcard').getBoundingClientRect().right + 1 }`); assert.deepEqual(box, { scrolls: true, fits: true });
  if (process.env.KEELFLEET_SHOT3) require('fs').writeFileSync(process.env.KEELFLEET_SHOT3, await page.shot());
  await page.eval(`document.querySelector('#s-needs .permcard button[data-whole]').click(); return 1`);
  await until(async () => (await K.state()).prompts.every((p) => p.agentId !== a.id || p.status !== 'open'), 8000, 'approved');
  await K.api('POST', `/api/agents/${a.id}/send`, { text: `!run nohup node -e "require('http').createServer().listen(0)" > /dev/null 2>&1 &`, track: false });
  await page.until(`document.querySelector('#s-banner .state-bar.running button')`, 15000);
  assert.match(await page.eval(`return document.querySelector('#s-banner .running').textContent`), /Still running:.*createServer.*port \d+.*started by Dev/);
  await page.eval(`document.querySelector('#s-banner .running button').click(); return 1`);
  await page.until(`!document.querySelector('#s-banner .state-bar.running')`, 15000);
  const M = await page.eval(`return [KeelfleetModels.modelFor({ engine: 'claude', level: 'lead', roleKey: 'reviewer' }).model, KeelfleetModels.modelFor({ engine: 'claude', level: 'lead', roleKey: 'reviewer' }, undefined, 'hard').model]`); assert.deepEqual(M, ['sonnet', 'opus']);
  assert.deepEqual(page.errors, []);
});

test('G1, G4, G5: a slice shows what it owns and who else claims it; the card for one more teammate; how many build at once', { skip }, async () => {
  const id = await proj2('Parallel'); const at = {}; for (const [name, roleKey] of [['Boss', 'manager'], ['Arch', 'lead'], ['Dev', 'developer']]) at[name] = (await K.api('POST', '/api/agents', { projectId: id, name, roleKey, engine: 'paid' })).body;
  await until(async () => { const l = (await K.state()).agents.filter((a) => a.projectId === id); return l.length === 3 && l.every((a) => a.live && !a.working); }, 20000, 'ready');
  await K.api('POST', '/api/tasks', { projectId: id, title: 'Big goal', agentId: at.Boss.id });
  for (const [to, title, files] of [['Dev', 'Server part', 'src/'], ['Arch', 'Page part', 'public/, src/db.js']]) assert.equal((await K.crew(at.Boss, { cmd: 'task.add', to, title, files, size: 'large' })).status, 200);
  await openProject(id, 'Parallel'); await page.until(`document.querySelectorAll('.tc-owns').length === 2 && document.querySelector('.tc-clash')`);
  assert.deepEqual(await page.eval(`return [...document.querySelectorAll('.tc-owns')].map((n) => n.textContent).sort()`), ['public/, src/db.js', 'src/']); assert.match(await page.eval(`return document.querySelector('.tc-clash').textContent`), /Also claimed by (Dev|Arch) \(src\/db\.js\)/);
  assert.ok(await page.eval(`return [...document.querySelectorAll('.tc-owns, .tc-clash')].every((n) => n.getBoundingClientRect().right <= n.parentElement.parentElement.getBoundingClientRect().right + 1)`), 'it fits its card');
  if (process.env.KEELFLEET_SHOT4) require('fs').writeFileSync(process.env.KEELFLEET_SHOT4, await page.shot());
  await page.eval(`document.querySelector('#s-settings').open = true; return 1`); await page.until(`document.querySelector('#set-builders')`); assert.equal(await page.eval(`return document.querySelector('#set-builders').value`), '3');
  await page.eval(`const s = document.querySelector('#set-builders'); s.value = '2'; s.dispatchEvent(new Event('change')); return 1`); await until(async () => (await K.state()).projects.find((p) => p.id === id).policy.builders === 2, 8000, 'saved');
  await K.api('PATCH', `/api/projects/${id}`, { policy: { builders: 4 } }); assert.equal((await K.crew(at.Boss, { cmd: 'grow', why: 'The search page' })).status, 200);
  await page.until(`document.querySelector('#s-needs .grow-accept')`); assert.match(await page.eval(`return document.querySelector('#s-needs .grow-accept').closest('.body').innerText`), /Boss proposes adding Builder[^]*The search page[^]*tokens[^]*only if you accept/);
  if (process.env.KEELFLEET_SHOT5) require('fs').writeFileSync(process.env.KEELFLEET_SHOT5, await page.shot());
  await page.eval(`document.querySelector('#s-needs .grow-accept').click(); return 1`); await until(async () => (await K.state()).agents.some((a) => a.projectId === id && a.name === 'Builder'), 8000, 'joined'); await page.until(`!document.querySelector('#s-needs .grow-accept')`);
  assert.deepEqual(page.errors, []);
});

test('H3, H7, H10: the card for a costly teammate, the Demo\'s one card for its packages, and the Captain\'s two models in Edit agent', { skip }, async () => {
  const fs = require('fs'); const { execFileSync } = require('child_process'); const repo = makeRepo(); const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo });
  fs.writeFileSync(path.join(repo, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/a': { version: '1.0.0' } } })); git('add', '-A'); git('commit', '-qm', 'lock');
  const id = (await K.api('POST', '/api/projects', { path: repo, name: 'Costs' })).body.id; const at = {}; for (const [name, roleKey] of [['Boss', 'manager'], ['Dev', 'developer'], ['Rev', 'reviewer']]) at[name] = (await K.api('POST', '/api/agents', { projectId: id, name, roleKey, engine: 'paid' })).body;
  await until(async () => { const l = (await K.state()).agents.filter((a) => a.projectId === id); return l.length === 3 && l.every((a) => a.live && !a.working); }, 20000, 'ready'); await K.api('POST', '/api/tasks', { projectId: id, title: 'Goal', agentId: at.Boss.id });
  for (const [who, usd] of [['Dev', '0.2'], ['Rev', '3']]) { await K.api('POST', `/api/agents/${at[who].id}/send`, { text: `!spend ${usd}`, track: false }); await until(async () => !(await K.state()).agents.find((a) => a.id === at[who].id).working, 10000, 'spent'); }
  await openProject(id, 'Costs'); await page.until(`/Rev costs more than the builders/.test(document.querySelector('#s-needs').textContent)`, 15000);
  const card = `[...document.querySelectorAll('#s-needs .body')].find((n) => /Rev costs more/.test(n.textContent))`; assert.match(await page.eval(`return ${card}.innerText`), /Rev has used \$3\.\d+, [\d.]+ times what a builder used on average[^]*Main reason: [^]*Open usage[^]*Dismiss/);
  await page.eval(`[...${card}.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss').click(); return 1`); await page.until(`!/Rev costs more/.test(document.querySelector('#s-needs').textContent)`); await until(async () => (await K.state()).projects.find((p) => p.id === id).costWarnings.every((w) => w.status === 'dismissed'), 8000, 'dismissed');
  assert.equal((await K.api('POST', `/api/projects/${id}/demo`, { command: 'node app.js' })).status, 200); await page.until(`/Demo needs to install packages from package-lock\\.json/.test(document.querySelector('#s-needs').textContent)`);
  assert.equal(await page.eval(`return [...document.querySelectorAll('#s-needs .permcard')].length`), 1, 'one card, not two'); assert.match(await page.eval(`return document.querySelector('#s-needs .permcard').innerText`), /npm ci\s+node app\.js[^]*Install and run[^]*Cancel/);
  await page.eval(`[...document.querySelectorAll('#s-needs .permcard button')].find((b) => b.textContent === 'Cancel').click(); return 1`); await page.until(`!/Demo needs to install/.test(document.querySelector('#s-needs').textContent)`);
  const M = await page.eval(`const b = { engine: 'claude', level: 'manager', roleKey: 'manager' }; return [KeelfleetModels.modelFor(b).model, KeelfleetModels.modelFor(b, undefined, 'routine').model]`); assert.deepEqual(M, ['opus', 'sonnet']);
  assert.deepEqual(page.errors, []);
});

test('Skills: library, a flagged import that can only be rejected on purpose, editing and bringing a version back', { skip }, async () => {
  const click = (sel) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click(); return 1`); await page.until(visible('#btn-skills')); await click('#btn-skills'); await page.until(`document.querySelectorAll('#sk-body .sk-row').length >= 10`);
  assert.match(await page.eval(`return document.querySelector('[data-role="developer"]').textContent`), /about \d+ tokens always read.*build-a-slice.*On.*Keelfleet/s);
  await click('#sk-tab-review'); await page.eval(`const i = document.querySelector('#sk-ref'); i.value = ${JSON.stringify(path.join(__dirname, 'fixtures/skills/planted-bad'))}; document.querySelector('#sk-import').click(); return 1`); await page.until(`document.querySelector('.sk-warn.danger')`);
  assert.equal(await page.eval(`return document.querySelectorAll('.sk-file').length`), 2); assert.equal(await page.eval(`return document.querySelectorAll('#sk-body script, #sk-body pre *').length`), 0, 'shown as text'); await page.eval(`document.querySelector('#sk-body input[name="role"]').checked = true; return 1`); await click('#sk-approve'); await page.until(`/read the warnings/.test(document.querySelector('#sk-err').textContent)`);
  const shots = process.env.KEELFLEET_SHOTS; const shot = async (n) => { if (shots) require('fs').writeFileSync(path.join(shots, `${n}.png`), await page.shot()); }; await shot('review'); await page.until(`/Skills · 1 to review/.test(document.querySelector('#btn-skills').textContent)`); await click('#sk-reject'); await page.until(`/Nothing is waiting/.test(document.querySelector('#sk-body').textContent)`);
  await click('#sk-tab-library'); await shot('library'); await click('[aria-label="Edit diff-review"]'); await page.until(`document.querySelector('#sk-text')`); await page.eval(`const t = document.querySelector('#sk-text'); t.value += 'My line.\\n'; t.dispatchEvent(new Event('input')); document.querySelector('#sk-save').click(); return 1`); await page.until(`document.querySelectorAll('.sk-versions li').length === 2`); await shot('editor');
  await page.eval(`[...document.querySelectorAll('.sk-versions button')].find((b) => b.textContent === 'Compare').click(); return 1`); await page.until(`/My line/.test((document.querySelector('.sk-diff .del') || {}).textContent)`); await page.eval(`[...document.querySelectorAll('.sk-versions button')].find((b) => b.textContent === 'Bring back').click(); return 1`); await page.until(`!/My line/.test((document.querySelector('#sk-text') || {}).value || 'My line')`);
  assert.equal(await page.eval(`const d = document.querySelector('#dlg-skills'); return d.scrollWidth > d.clientWidth + 1`), false, 'nothing runs off the side'); await click('#sk-close'); await page.until(`!document.querySelector('#dlg-skills').open`);
  await click('#btn-usage'); await page.until(`document.querySelector('#us-skills')`); await click('#us-close'); assert.deepEqual(page.errors, []);
});

test('W9: a tab whose connection is refused asks for the token, instead of trying for ever', { skip }, async (t) => {
  const own = await startServer(); const tab = await launch(CHROME); let next = null;
  t.after(async () => { await tab.close(); if (next) next.kill('SIGTERM'); await own.stop(); });
  await tab.go(`${own.U}/?token=${own.H}`); await tab.until(`document.querySelector('#conn').textContent === 'connected'`);
  // The same address comes back with another token: the WebSocket is refused before it opens, which says no reason.
  await own.stop(); fs.writeFileSync(path.join(own.DATA, 'token'), 'b'.repeat(own.H.length));
  next = require('child_process').spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, KEELFLEET_DATA: own.DATA, KEELFLEET_PORT: String(own.PORT) }, stdio: 'ignore' });
  await tab.until(`document.querySelector('#dlg-token').open`, 15000); assert.match(await tab.eval(`return document.querySelector('#tok-err').textContent`), /no longer works/); assert.equal(await tab.eval(`return document.querySelector('#conn').textContent`), 'bad token');
});
