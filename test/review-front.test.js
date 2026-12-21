// Browser tests for the pre-release review: what you type in the dashboard stays yours, one click does
// one thing, and both views show the same. The ids are historical (see CONTRIBUTING.md). Skipped without Chrome, as in test/browser.test.js.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const { startServer, makeRepo, until } = require('./harness');
const { findChrome, launch, sleep } = require('./browser'); const { noBrowser } = require('./can');

const CHROME = findChrome(); const skip = noBrowser(CHROME);
let K; let page; const P = {}; const T = {};
const js = JSON.stringify; const ok = async (p) => { const r = await p; assert.equal(r.status, 200, js(r.body)); return r.body; };
const run = (code) => page.eval(`${code}; return 1`); const val = (sel) => page.eval(`return document.querySelector(${js(sel)}).value`);
// Types as a person does: the events fire.
const type = (sel, text) => run(`const n = document.querySelector(${js(sel)}); n.focus(); n.value = ${js(text)}; n.dispatchEvent(new Event('input', { bubbles: true }))`);
const palette = async (label) => { await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))`); await page.until(`document.querySelector('#palette-input').getClientRects().length`); await type('#palette-input', label); await sleep(100); await run(`document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`); await sleep(200); };
const view = (v) => run(`document.querySelector('.view-seg [data-view="${v}"]').click()`);
const project = async (name) => { await run(`localStorage.setItem('keelfleet-project', '${P[name]}')`); await page.go(`${K.U}/?token=${K.H}`); await page.until(`document.querySelector('#proj-name').textContent === '${name}'`); };
const switchTo = async (name) => { await run(`document.querySelector('#project-switch').click()`); await sleep(150); await run(`[...document.querySelectorAll('#proj-menu button')].find((b) => b.textContent.includes('${name}')).click()`); await page.until(`document.querySelector('#proj-name').textContent === '${name}'`); };
// Every request that changes something takes this long.
const slowDown = (ms) => run(`window.realFetch = window.realFetch || window.fetch; window.fetch = async (u, o) => { if (o && o.method && o.method !== 'GET') await new Promise((r) => setTimeout(r, ${ms})); return window.realFetch(u, o); }`);
const push = async () => { await ok(K.api('POST', '/api/tasks', { projectId: P.Shop, title: `noise ${Date.now()}` })); await sleep(700); };

test.before(async () => {
  if (skip && process.env.KEELFLEET_REQUIRE_BROWSER) throw new Error(skip);
  if (skip) return;
  K = await startServer({ engines: { claude: { bin: 'node', chatStart: `node ${path.join(__dirname, 'fake-structured.js')} -p {flags}`, cliHelp: '--effort --tools --settings --model' } } });
  for (const name of ['Shop', 'Blog']) {
    P[name] = (await ok(K.api('POST', '/api/projects', { path: makeRepo(), name }))).id;
    T[name] = await ok(K.api('POST', '/api/agents', { projectId: P[name], name: `Cap${name}`, roleKey: 'manager', engine: 'claude' }));
  }
  T.Dev = await ok(K.api('POST', '/api/agents', { projectId: P.Shop, name: 'Dev', roleKey: 'developer', engine: 'claude' }));
  for (const n of ['CapShop', 'CapBlog', 'Dev']) await until(async () => { const a = await K.agent(n); return a && a.live && !a.working; }, 20000, n);
  page = await launch(CHROME); await page.go(`${K.U}/?token=${K.H}`); await run(`localStorage.setItem('keelfleet-onboarded', '1'); localStorage.setItem('keelfleet-view', 'simple')`); await project('Shop');
});
test.after(async () => { if (page) await page.close(); if (K) await K.stop(); });

test('F2, F3: the Developer inbox shows blocked work as the bell does, and keeps a half-typed answer', { skip }, async () => {
  const t = await ok(K.api('POST', '/api/tasks', { projectId: P.Shop, title: 'Payments', agentId: T.Dev.id })); await ok(K.api('PATCH', `/api/tasks/${t.id}`, { status: 'blocked', note: 'needs KEY42' })); await project('Shop'); await view('dev'); await run(`document.querySelector('#btn-bell').click()`);
  await page.until(`!document.querySelector('#bell-count').hidden`); await page.until(`/KEY42/.test(document.querySelector('#pane-inbox').textContent)`); assert.ok(!/Nothing needs you/.test(await page.eval(`return document.querySelector('#pane-inbox').textContent`)));
  const ask = (text) => ok(K.crew(T.Shop, { cmd: 'ask', text })); await ask('Which colour?'); const box = '#pane-inbox .card-list input, #pane-inbox .card-list textarea'; await page.until(`document.querySelector(${js(box)})`);
  await type(box, 'dark gre'); await ask('Which font?'); await page.until(`/Which font/.test(document.querySelector('#pane-inbox').textContent)`);
  assert.ok((await page.eval(`return [...document.querySelectorAll(${js(box)})].map((n) => n.value)`)).includes('dark gre'));
});
test('F4, F5: text for one project or task never shows up in another', { skip }, async () => {
  await view('simple'); await run(`document.querySelector('.layout-seg [data-layout="crew"]').click()`); await type('#cs-text', 'only for the shop'); await switchTo('Blog'); assert.equal(await val('#cs-text'), ''); await switchTo('Shop');
  for (const title of ['First', 'Second']) await ok(K.api('POST', '/api/tasks', { projectId: P.Shop, title })); await view('simple');
  const openTask = async (title) => { const s = `[...document.querySelectorAll('#s-board [data-task-id]')].find((n) => n.textContent.includes('${title}'))`; await page.until(s); await run(`${s}.click()`); await page.until(`document.querySelector('#dlg-task[open]') && document.querySelector('#tk-name').value === '${title}'`); };
  await openTask('First'); await type('#tk-comment', 'about the first'); await run(`document.querySelector('#tk-cancel').click()`); await openTask('Second'); assert.equal(await val('#tk-comment'), ''); await run(`document.querySelector('#tk-cancel').click()`);
});
test('F6, F7: two clicks make one task and send one message; what you type meanwhile stays', { skip }, async () => {
  await view('simple'); await slowDown(500); await type('#s-task-title', 'Only once'); await run(`const f = document.querySelector('#s-task-form'); f.requestSubmit(); f.requestSubmit()`); await sleep(100); await type('#s-task-title', 'The next one'); await sleep(1500);
  assert.equal((await K.state()).tasks.filter((t) => t.title === 'Only once').length, 1); assert.equal(await val('#s-task-title'), 'The next one'); await slowDown(0);
  // The chat component by itself, with a server that takes its time.
  const r = await page.eval(`const sent = []; const c = KeelChat.createChat({ api: (m, u, b) => { sent.push(b.text); return new Promise((r) => setTimeout(r, 200)); } }); document.body.append(c.node);
    c.show({ id: 'a1', name: 'A', live: true, modeNow: 'chat' }, []); const i = c.node.querySelector('textarea'); const enter = () => i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    i.value = 'hello'; i.dispatchEvent(new Event('input')); enter(); enter(); i.value = 'hello again'; i.dispatchEvent(new Event('input')); await new Promise((r) => setTimeout(r, 400)); const left = i.value; c.node.remove(); return { sent, left };`);
  assert.deepEqual(r, { sent: ['hello'], left: 'hello again' });
});
test('F8: a request that comes to you says so at once; open details stay open', { skip }, async () => {
  const r = await page.eval(`const c = KeelChat.createChat({ api: () => Promise.resolve({}) }); document.body.append(c.node); const a = { id: 'a1', name: 'A', live: true, modeNow: 'chat' };
    const perm = { id: 'p1', type: 'permission_request', promptId: 'p1', title: 'rm x', command: 'rm x', status: 'open', routedTo: 'captain', risk: 'medium' }; const tool = { id: 't1', type: 'tool_call', callId: 'c1', name: 'Bash', title: 'ls', input: 'ls' };
    c.show(a, [tool, perm]); const who = () => c.node.querySelector('.perm-who').textContent; const before = who(); c.node.querySelector('details.tool').open = true;
    c.setEvents([tool, { ...perm, routedTo: 'human' }]); const after = who(); const open = c.node.querySelector('details.tool').open; c.node.remove(); return { before, after, open };`);
  assert.notEqual(r.before, r.after); assert.equal(r.open, true);
});
test('F9: unsaved edits survive a redraw: memory, the plan\'s team, the secret variables', { skip }, async () => {
  await view('dev'); await palette('Open Shared memory'); await page.until(`document.querySelector('#memory-text').value.length`); const was = await val('#memory-text'); await type('#memory-text', `${was}\nMY EDIT`); await palette('Open Tasks'); await palette('Open Shared memory'); await sleep(500); assert.match(await val('#memory-text'), /MY EDIT/);
  await view('simple'); await run(`const d = document.querySelector('#s-settings-body').closest('details'); if (d) d.open = true`); await type('#set-env', 'STRIPE_KE'); await run(`document.activeElement.blur()`); await push(); await ok(K.api('PATCH', `/api/projects/${P.Shop}`, { policy: { builders: 2 } })); await sleep(700); assert.equal(await val('#set-env'), 'STRIPE_KE');
  await ok(K.api('POST', '/api/tasks', { projectId: P.Shop, title: 'Goal', agentId: T.Shop.id })); await ok(K.crew(T.Shop, { cmd: 'propose', text: 'Dev', plan: 'Dev builds it', size: 'small' })); await page.until(`document.querySelector('#s-needs .plan-roles')`);
  await type('#s-needs .plan-roles', 'Developer, Qa'); await run(`document.activeElement.blur()`); await ok(K.crew(T.Shop, { cmd: 'ask', text: 'One more question?' })); await page.until(`/One more question/.test(document.querySelector('#s-needs').textContent)`); assert.equal(await val('#s-needs .plan-roles'), 'Developer, Qa');
});
test('F9: what you didn\'t change shows what is true now, and saving it changes nothing back', { skip }, async () => {
  const open = async () => { await view('simple'); await run(`const d = document.querySelector('#s-settings-body').closest('details'); if (d) d.open = true`); }; const allow = (envAllow) => ok(K.api('PATCH', `/api/projects/${P.Blog}`, { policy: { envAllow } }));
  await project('Blog'); await allow('ONE_API_KEY, TWO_API_KEY'); await open(); await page.until(`/TWO_API_KEY/.test(document.querySelector('#set-env').value)`); await run(`document.querySelector('#set-env').focus()`);
  await allow('ONE_API_KEY'); await page.until(`document.querySelector('#set-env').value === 'ONE_API_KEY'`); assert.equal(await page.eval(`return document.activeElement.id`), 'set-env', 'and the cursor stays');
  await allow(''); await project('Shop');
});
test('F9: a variable you took away elsewhere doesn\'t come back after typing and undoing it, or after saving the same names', { skip }, async () => {
  const allow = (envAllow) => ok(K.api('PATCH', `/api/projects/${P.Blog}`, { policy: { envAllow } })); const shows = (v) => page.until(`document.querySelector('#set-env').value === '${v}'`, 5000);
  await project('Blog'); await view('simple'); await run(`const d = document.querySelector('#s-settings-body').closest('details'); if (d) d.open = true`);
  await allow('ONE_API_KEY, TWO_API_KEY'); await shows('ONE_API_KEY, TWO_API_KEY'); await type('#set-env', 'ONE_API_KEY, TWO_API_KEYS'); await type('#set-env', 'ONE_API_KEY, TWO_API_KEY'); await allow('ONE_API_KEY'); await shows('ONE_API_KEY');
  await allow('ONE_API_KEY, TWO_API_KEY'); await shows('ONE_API_KEY, TWO_API_KEY'); await type('#set-env', 'ONE_API_KEY TWO_API_KEY'); await run(`const b = document.querySelector('#set-env'); [...b.parentElement.querySelectorAll('button'), ...b.closest('div').parentElement.querySelectorAll('button')].find((x) => /^Save/.test(x.textContent)).click()`); await sleep(500);
  await allow('ONE_API_KEY'); await shows('ONE_API_KEY'); await allow(''); await project('Shop');
});
test('F9, F10: a new lesson leaves the lesson you are editing, and the project\'s lessons, as you typed them', { skip }, async () => {
  const learn = (text) => ok(K.crew(T.Dev, { cmd: 'learn', text, scope: 'project' })); const box = (w) => `[...document.querySelectorAll('#pane-lessons textarea')].find((n) => n.value.includes('${w}'))`; const arrives = (w) => page.until(box(w));
  await learn('FIRST9 lesson'); await view('dev'); await palette('Open Lessons'); await arrives('FIRST9'); await run(`const n = ${box('FIRST9')}; n.focus(); n.value = 'FIRST9 in my words'; n.dispatchEvent(new Event('input', { bubbles: true }))`);
  await learn('SECOND9 lesson'); await arrives('SECOND9'); assert.equal(await page.eval(`return document.activeElement.value`), 'FIRST9 in my words');
  const mine = `document.querySelector('#pane-lessons textarea[aria-label="Project lessons"]')`; await run(`const n = ${mine}; n.focus(); n.value += 'MINE9'; n.dispatchEvent(new Event('input', { bubbles: true }))`); await learn('THIRD9 lesson'); await arrives('THIRD9'); assert.ok(await page.eval(`return document.activeElement === ${mine} && /MINE9/.test(${mine}.value)`));
  // Typed on while it was being saved: that stays, too.
  await slowDown(500); await run(`[...document.querySelectorAll('#pane-lessons button')].find((b) => b.textContent === 'Save project lessons').click()`); await run(`const n = ${mine}; n.value += ' MORE9'; n.dispatchEvent(new Event('input', { bubbles: true }))`); await sleep(1000); await slowDown(0); await learn('FOURTH9 lesson'); await arrives('FOURTH9'); assert.match(await page.eval(`return ${mine}.value`), /MINE9 MORE9/);
  for (const l of (await K.state()).lessons.filter((x) => /\d*9 lesson/.test(x.text))) await K.api('POST', `/api/lessons/${l.id}/reject`, {});
});
test('F9: saving the project\'s lessons twice keeps one you approved in between', { skip }, async () => {
  const box = `document.querySelector('#pane-lessons textarea[aria-label="Project lessons"]')`; const add = async (w) => { await run(`const n = ${box}; n.focus(); n.value += '\\n- ${w}'; n.dispatchEvent(new Event('input', { bubbles: true })); [...document.querySelectorAll('#pane-lessons button')].find((b) => b.textContent === 'Save project lessons').click()`); await until(async () => (await file()).includes(w), 5000, `${w} is saved`); };
  const file = async () => (await K.api('GET', `/api/projects/${P.Shop}/lessons`)).body.text;
  await ok(K.crew(T.Dev, { cmd: 'learn', text: 'BETWEEN9 lesson', scope: 'project' })); await view('dev'); await palette('Open Lessons'); await page.until(`[...document.querySelectorAll('#pane-lessons textarea')].some((n) => /BETWEEN9/.test(n.value))`); await add('FIRSTSAVE9');
  const l = (await K.state()).lessons.find((x) => /BETWEEN9/.test(x.text)); await ok(K.api('POST', `/api/lessons/${l.id}/approve`, {})); await page.until(`/BETWEEN9/.test(${box}.value)`, 5000); await add('SECONDSAVE9');
  const t = await file(); for (const w of ['FIRSTSAVE9', 'BETWEEN9', 'SECONDSAVE9']) assert.ok(t.includes(w), w);
});
test('F10: an approved lesson leaves the list at once', { skip }, async () => {
  await ok(K.crew(T.Dev, { cmd: 'learn', text: 'Check the LESSON10 first', scope: 'project' })); await view('dev'); await palette('Open Lessons'); const there = `[...document.querySelectorAll('#pane-lessons .card-list textarea')].some((n) => /LESSON10/.test(n.value))`; await page.until(there);
  const l = (await K.state()).lessons.find((x) => /LESSON10/.test(x.text)); await ok(K.api('POST', `/api/lessons/${l.id}/approve`, {})); await page.until(`document.querySelector('#pane-lessons h3') && !${there}`, 4000);
});
test('F11: an engine change you cancel leaves the old engine selected', { skip }, async () => {
  page.answerDialogs(false); await view('simple'); await run(`const d = document.querySelector('#s-settings-body').closest('details'); if (d) d.open = true`); const s = `[...document.querySelectorAll('#s-settings-body select')].find((x) => [...x.options].some((o) => o.value === 'codex'))`; await page.until(s);
  const now = await page.eval(`const n = ${s}; const was = n.value; n.value = 'codex'; n.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); return [was, (${s}).value]`); page.answerDialogs(true); assert.equal(now[1], now[0]);
});
const agentTab = async (name) => { await view('dev'); await palette(name); await page.until(`[...document.querySelectorAll('#tabstrip .t.active')].some((n) => n.textContent.includes('${name}'))`); };
test('F12: a slow answer about one teammate never shows up under another', { skip }, async () => {
  await agentTab('Dev'); await run(`window.realFetch = window.realFetch || window.fetch; window.fetch = async (u, o) => { if (String(u).includes('${T.Dev.id}/notes')) await new Promise((r) => setTimeout(r, 900)); return window.realFetch(u, o); }; document.querySelector('[data-sub="notes"]').click()`);
  await agentTab('CapShop'); await run(`document.querySelector('[data-sub="notes"]').click()`); await page.until(`/capshop/.test(document.querySelector('#notes-path').textContent)`); await sleep(1200); assert.match(await page.eval(`return document.querySelector('#notes-path').textContent`), /capshop/); await run(`window.fetch = window.realFetch`);
});
test('F12: nor do its changes, an error about them, or its role', { skip }, async () => {
  const slow = (part, how) => run(`window.realFetch = window.realFetch || window.fetch; window.fetch = async (u, o) => { if (String(u).includes('${T.Dev.id}/${part}')) { await new Promise((r) => setTimeout(r, 900)); ${how || ''} } return window.realFetch(u, o); }`); const text = (id) => page.eval(`return document.querySelector('#sub-${id}').textContent`);
  for (const [sub, part, how] of [['changes', 'changes', ''], ['changes', 'changes', `throw new Error('ERR12')`], ['role', 'notes', '']]) {
    await agentTab('Dev'); await slow(part, how); await run(`document.querySelector('[data-sub="${sub}"]').click()`); await agentTab('CapShop'); await run(`document.querySelector('[data-sub="${sub}"]').click()`); await page.until(`/[cC]ap[sS]hop/.test(document.querySelector('#sub-${sub}').textContent)`);
    await sleep(1300); const t = await text(sub); assert.match(t, /capshop/i, sub); assert.doesNotMatch(t, /ERR12|Dev's role|keelfleet\/dev\b/, sub); await run(`window.fetch = window.realFetch`);
  }
});
test('F5: a slow answer about one task never changes the task you opened after it', { skip }, async () => {
  const made = []; for (const title of ['AAA5', 'BBB5']) made.push(await ok(K.api('POST', '/api/tasks', { projectId: P.Shop, title }))); await view('simple'); const open = async (x) => { const s = `document.querySelector('#s-board [data-task-id="${x.id}"]')`; await page.until(s); await run(`${s}.click()`); await page.until(`document.querySelector('#tk-name').value === '${x.title}'`); };
  await run(`window.realFetch = window.realFetch || window.fetch; window.sent5 = []; window.fetch = async (u, o) => { if (o && o.method === 'PATCH' && String(u).includes('/api/tasks/')) { window.sent5.push(String(u)); if (window.sent5.length === 1) { await new Promise((r) => setTimeout(r, 700)); return new Response(JSON.stringify({ error: 'Approve anyway?', needsConfirm: true }), { status: 409, headers: { 'content-type': 'application/json' } }); } } return window.realFetch(u, o); }`);
  await open(made[0]); await run(`document.querySelector('#tk-form').requestSubmit()`); await run(`document.querySelector('#tk-cancel').click()`); await open(made[1]); await page.until(`window.sent5.length === 2`); await sleep(400);
  assert.deepEqual(await page.eval(`return window.sent5.map((u) => u.split('/').pop())`), [made[0].id, made[0].id]); assert.ok(await page.eval(`return document.querySelector('#dlg-task').open`), 'and the other dialog stays open'); await run(`window.fetch = window.realFetch; document.querySelector('#tk-cancel').click()`);
  assert.deepEqual((await K.state()).tasks.filter((x) => made.some((m) => m.id === x.id)).map((x) => x.title).sort(), ['AAA5', 'BBB5']);
});
test('F6, F7: the box for the Captain sends once, and keeps what you type meanwhile', { skip }, async () => {
  await view('simple'); await run(`document.querySelector('.layout-seg [data-layout="crew"]').click()`); await slowDown(500); await type('#cs-text', 'HELLO67'); await run(`const f = document.querySelector('#cs-msg'); f.requestSubmit(); f.requestSubmit()`); await type('#cs-text', 'the next message'); await sleep(1500); await slowDown(0);
  assert.equal(await val('#cs-text'), 'the next message'); await until(async () => (await K.api('GET', `/api/agents/${T.Shop.id}/chat`)).body.events.some((e) => /HELLO67/.test(e.text || '')), 8000, 'it arrives'); assert.equal((await K.api('GET', `/api/agents/${T.Shop.id}/chat`)).body.events.filter((e) => e.role === 'you' && /HELLO67/.test(e.text || '')).length, 1); await type('#cs-text', '');
});
test('F13, F16: tabs work with the keyboard, fields have names, and Ctrl+K stays with the terminal', { skip }, async () => {
  await agentTab('Dev'); await agentTab('CapShop'); await run(`const t = [...document.querySelectorAll('#tabstrip .t')].find((n) => n.textContent.includes('Dev')); if (t.tabIndex !== 0) throw new Error('not reachable'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))`); await page.until(`document.querySelector('#tabstrip .t.active').textContent.includes('Dev')`);
  await sleep(200); await run(`document.querySelector('#tabstrip .t.active').focus()`); await push(); assert.ok(await page.eval(`return document.activeElement.closest('#tabstrip') !== null`), 'a push does not take the focus away');
  const unnamed = await page.eval(`return [...document.querySelectorAll('input:not([type=hidden]), textarea, select')].filter((n) => !n.closest('.xterm') && !n.getAttribute('aria-label') && !n.getAttribute('aria-labelledby') && !(n.labels && n.labels.length)).map((n) => n.id || n.outerHTML.slice(0, 80))`); assert.deepEqual(unnamed, []);
  const open = async (target) => page.eval(`const was = document.querySelector('#palette-input').getClientRects().length; ${target}.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })); return document.querySelector('#palette-input').getClientRects().length > was`);
  assert.equal(await open(`document.querySelector('#term')`), false); assert.equal(await open('document.body'), true); await run(`document.querySelector('#palette-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); const d = document.querySelector('#palette-input').closest('dialog'); if (d && d.open) d.close()`);
});
test('F14: a tab that stays open keeps a bounded list of events', () => assert.match(require('fs').readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), /S\.events\.push\(msg\.event\); if \(S\.events\.length > 2000\) S\.events\.splice/));
test('F15: pushes add no listeners to a board you are using, and load the usage only when it moved', { skip }, async () => {
  await view('dev'); await palette('Open Tasks'); await page.until(`document.querySelector('#dt-kanban button, #dt-kanban select')`); await run(`const kb = document.querySelector('#dt-kanban'); window.added = 0; const was = kb.addEventListener.bind(kb); kb.addEventListener = (...a) => { if (a[0] === 'focusout') window.added++; return was(...a); }; kb.querySelector('button, select').focus()`);
  for (let i = 0; i < 4; i++) await push(); assert.ok((await page.eval('return window.added')) <= 1, `${await page.eval('return window.added')} listeners`); await run('document.activeElement.blur()');
  await run(`window.asked = 0; window.realFetch = window.realFetch || window.fetch; window.fetch = (u, o) => { if (/\\/usage$/.test(String(u))) window.asked++; return window.realFetch(u, o); }; document.querySelector('#btn-usage').click()`); await sleep(500); for (let i = 0; i < 3; i++) await push(); assert.equal(await page.eval('return window.asked'), 1); await run(`document.querySelector('#us-close').click(); window.fetch = window.realFetch`);
});
test('F18: on a phone the fields for a new task are wide enough to type in', { skip }, async () => {
  await page.size(390, 800); await view('dev'); await palette('Open Tasks'); await page.until(`document.querySelector('#dt-title')`); const w = await page.eval(`return document.querySelector('#dt-title').getBoundingClientRect().width`); await page.size(1280, 900); assert.ok(w > 200, `${w} px`);
});
test('F17: a page whose first load fails tries again by itself', { skip }, async (t) => {
  const http = require('http'); let failed = 0; const proxy = http.createServer((q, r) => { if (/^\/api\/state/.test(q.url) && !failed++) { r.writeHead(503, { 'content-type': 'application/json' }); return r.end('{"error":"not yet"}'); } const up = http.request({ host: '127.0.0.1', port: K.PORT, path: q.url, method: q.method, headers: q.headers }, (x) => { r.writeHead(x.statusCode, x.headers); x.pipe(r); }); return q.pipe(up); });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r)); const tab = await launch(CHROME); t.after(async () => { await tab.close(); proxy.closeAllConnections(); proxy.close(); });
  await tab.go(`http://127.0.0.1:${proxy.address().port}/?token=${K.H}`); await tab.until(`/Shop|Blog/.test(document.body.textContent)`, 8000); assert.ok(failed > 1);
});
test('C2: the card for a merge says so when git can\'t tell how many commits there are', { skip }, async (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'kf-git-')); const off = path.join(bin, 'off'); const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ -e ${off} ]; then case "$*" in *"%(refname) %(objectname) refs/heads") exit 128;; esac; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
  const K2 = await startServer({ env: { PATH: `${bin}:${process.env.PATH}` } }); const page2 = await launch(CHROME); t.after(async () => { await page2.close(); await K2.stop(); fs.rmSync(bin, { recursive: true, force: true }); });
  const pid = (await ok(K2.api('POST', '/api/projects', { path: makeRepo(), name: 'Git' }))).id; const dev = await ok(K2.api('POST', '/api/agents', { projectId: pid, name: 'Dev', roleKey: 'developer', engine: 'fake' })); const part = await ok(K2.api('POST', '/api/tasks', { projectId: pid, title: 'Part', agentId: dev.id }));
  const { cwd } = await until(async () => { const a = await K2.agent('Dev'); return a && a.live ? a : null; }, 20000, 'Dev'); fs.writeFileSync(path.join(cwd, 'work.js'), '1\n'); for (const a of [['add', '-A'], ['commit', '-q', '-m', 'work']]) execFileSync('git', ['-C', cwd, ...a]);
  fs.writeFileSync(off, ''); await ok(K2.crew(await K2.agent('Dev'), { cmd: 'done', taskId: part.id, text: 'built; tests pass' })); await ok(K2.api('PATCH', `/api/tasks/${part.id}`, { status: 'done', confirm: true })); await until(async () => (await K2.state()).merges.length, 15000, 'you are asked');
  await page2.go(`${K2.U}/?token=${K2.H}`); await page2.eval(`localStorage.setItem('keelfleet-onboarded', '1'); localStorage.setItem('keelfleet-view', 'simple'); return 1`); await page2.go(`${K2.U}/?token=${K2.H}`); await page2.until(`document.querySelector('#proj-name').textContent === 'Git'`); await page2.eval(`document.querySelector('#btn-bell').click(); return 1`); await page2.until(`/git can't tell how many commits/.test(document.body.textContent)`); assert.ok(!/null commits/.test(await page2.eval(`return document.body.textContent`)));
});
test('no console errors in any of it', { skip }, () => assert.deepEqual((page.errors || []).filter(Boolean), []));
