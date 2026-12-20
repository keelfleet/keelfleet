// Safe Markdown for the Chat view (lib/chatmd.js) and what the chat shows (lib/chatui.js buildView/banner).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const MD = require('../lib/chatmd');
const UI = require('../lib/chatui');

test('blocks: paragraphs, headings, fenced code, lists, quotes', () => {
  const b = MD.parse('# Title\n\nSome *text* here\nand more\n\n```js\nconst x = `<b>`;\n```\n- one\n- **two**\n\n3. three\n4. four\n\n> quoted');
  assert.deepEqual(b.map((x) => x.t), ['h', 'p', 'code', 'ul', 'ol', 'quote']);
  assert.equal(b[2].v, 'const x = `<b>`;');
  assert.equal(b[2].lang, 'js');
  assert.equal(b[4].start, 3);
  assert.deepEqual(b[3].items[1], [{ t: 'b', c: [{ t: 'text', v: 'two' }] }]);
});

test('inline: code is literal, and only http(s) links survive', () => {
  const i = MD.inline('run `rm -rf **x**` then [docs](https://example.com/a) or [bad](javascript:alert(1)) or [data](data:text/html,hi) see https://x.org/p.');
  assert.deepEqual(i[1], { t: 'code', v: 'rm -rf **x**' });
  const links = i.filter((x) => x.t === 'a').map((x) => x.href);
  assert.deepEqual(links, ['https://example.com/a', 'https://x.org/p']);
  assert.ok(i.filter((x) => x.t === 'text').map((x) => x.v).join('').includes('[bad](javascript:alert(1))'), 'an unsafe link stays as plain text');
  assert.equal(MD.safeUrl('JAVASCRIPT:alert(1)'), null);
  assert.equal(MD.safeUrl(' https://ok.dev '), 'https://ok.dev/');
});

test('HTML in agent text is never markup', () => {
  const b = MD.parse('<img src=x onerror=alert(1)> <script>alert(1)</script>');
  assert.equal(b[0].c[0].t, 'text');
  assert.match(b[0].c[0].v, /<script>/);
  // The renderers build nodes with textContent/createElement only.
  for (const f of ['chatmd.js', 'chatui.js']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
});

test('toDom builds safe elements (a minimal DOM stands in for the browser)', () => {
  const made = [];
  const node = (tag) => ({ tag, kids: [], attrs: {}, textContent: '', appendChild(k) { this.kids.push(k); return k; }, setAttribute(k, v) { this.attrs[k] = v; } });
  const doc = { createElement: (t) => { const n = node(t); made.push(n); return n; }, createTextNode: (v) => ({ tag: '#text', v }), createDocumentFragment: () => node('#frag') };
  const frag = MD.render('see [site](https://a.dev) and `<x>`', doc);
  const a = made.find((n) => n.tag === 'a');
  assert.deepEqual(a.attrs, { href: 'https://a.dev/', target: '_blank', rel: 'noopener noreferrer' });
  assert.equal(made.find((n) => n.tag === 'code').textContent, '<x>');
  assert.equal(frag.kids[0].tag, 'p');
});

test('buildView pairs tool calls with their results and collapses briefings', () => {
  const items = UI.buildView([
    { id: '1', type: 'message', role: 'keelfleet', text: '\nYou are Builder, a developer.\nMore lines' },
    { id: '2', type: 'tool_call', toolId: 't1', title: 'npm test', input: 'npm test' },
    { id: '3', type: 'tool_result', toolId: 't1', ok: false, text: '1 failing' },
    { id: '4', type: 'tool_call', toolId: 't2', title: 'rm x' },
    { id: '5', type: 'tool_result', toolId: 't2', ok: false, denied: true, text: 'Denied' },
    { id: '6', type: 'permission_request', promptId: 'p1', title: 'rm x', status: 'answered', answer: 'Denied', by: 'You' },
    { id: '7', type: 'message', role: 'agent', text: 'done' },
  ]);
  assert.deepEqual(items.map((x) => x.kind), ['brief', 'tool', 'tool', 'perm', 'msg']);
  assert.equal(items[0].summary, 'You are Builder, a developer.');
  assert.equal(items[1].state, 'failed'); assert.equal(items[1].result, '1 failing');
  assert.equal(items[2].state, 'denied');
});

test('applyEvent replaces an updated event in place and keeps 500', () => {
  const list = [{ id: 'a', status: 'open' }, { id: 'b' }];
  UI.applyEvent(list, { id: 'a', status: 'answered' });
  assert.deepEqual(list.map((x) => x.status), ['answered', undefined]);
  for (let i = 0; i < 600; i++) UI.applyEvent(list, { id: `n${i}` });
  assert.equal(list.length, 500);
});

test('the banner says why an agent is in its terminal', () => {
  assert.equal(UI.banner({ name: 'G', engineLabel: 'Gemini CLI', chatCapable: false, chatWhy: null }).action, 'terminal');
  assert.match(UI.banner({ name: 'G', engineLabel: 'Gemini CLI', chatCapable: false }).text, /terminal only/);
  assert.match(UI.banner({ name: 'B', chatCapable: false, chatWhy: 'Chat is turned off with KEELFLEET_CHAT.' }).text, /turned off/);
  const sw = UI.banner({ name: 'B', chatCapable: true, modeNow: 'terminal', chatFallback: { why: 'unexpected output' } });
  assert.equal(sw.action, 'switch'); assert.equal(sw.kind, 'warn'); assert.match(sw.text, /unexpected output/);
  assert.equal(UI.banner({ name: 'B', chatCapable: true, modeNow: 'chat', live: true }), null);
  assert.equal(UI.banner({ name: 'B', chatCapable: true, modeNow: 'chat', live: false }).action, 'start');
});
