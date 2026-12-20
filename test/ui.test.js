// Tests for the page itself: the header theme toggle (public/theme.js, run against a tiny fake DOM)
// and the structure of index.html (header, Simple view sections, Crew view, no solar system).
// Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const PUB = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
const themeSrc = fs.readFileSync(path.join(PUB, 'theme.js'), 'utf8');

// Runs theme.js the way the browser does: once in the head, then DOMContentLoaded.
function boot({ saved = null, systemLight = false, storage = true } = {}) {
  const store = new Map(saved ? [['keelfleet-theme', saved]] : []);
  const listeners = {}; const mq = { matches: systemLight, cb: null, addEventListener: (_, cb) => { mq.cb = cb; } };
  const button = { attrs: {}, dataset: {}, click: null, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(_, cb) { this.click = cb; } };
  const root = { dataset: {} };
  const localStorage = storage ? { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) }
    : { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  const document = { documentElement: root, querySelector: (s) => (s === '#theme-toggle' ? button : null), addEventListener: (ev, cb) => { listeners[ev] = cb; } };
  vm.runInNewContext(themeSrc, { window: { matchMedia: () => mq }, localStorage, document });
  listeners.DOMContentLoaded();
  return { root, button, store, mq, click: () => button.click() };
}

test('theme: one button flips light and dark, and the choice is remembered', () => {
  const p = boot();
  assert.equal(p.root.dataset.theme, 'dark', 'no choice yet: follows the system (dark)');
  assert.equal(p.button.attrs['aria-label'], 'Switch to light theme');
  p.click();
  assert.equal(p.root.dataset.theme, 'light'); assert.equal(p.store.get('keelfleet-theme'), 'light');
  assert.equal(p.button.attrs['aria-label'], 'Switch to dark theme'); assert.equal(p.button.dataset.tip, 'Switch to dark theme');
  p.click();
  assert.equal(p.root.dataset.theme, 'dark'); assert.equal(p.store.get('keelfleet-theme'), 'dark');

  const again = boot({ saved: 'light' });
  assert.equal(again.root.dataset.theme, 'light', 'the last choice is restored on the next visit');
  again.mq.matches = false; again.mq.cb();
  assert.equal(again.root.dataset.theme, 'light', 'a saved choice wins over a system change');

  const sys = boot({ systemLight: true });
  assert.equal(sys.root.dataset.theme, 'light', 'follows a light system until the user picks');
  sys.mq.matches = false; sys.mq.cb();
  assert.equal(sys.root.dataset.theme, 'dark');
  assert.equal(boot({ saved: 'purple' }).root.dataset.theme, 'dark', 'ignores a bad saved value');

  const blocked = boot({ storage: false });
  blocked.click();
  assert.equal(blocked.root.dataset.theme, 'light', 'still toggles when storage is unavailable');
});

test('header: a single theme icon button, no theme menu, no Cinematic tab', () => {
  const header = html.slice(html.indexOf('<header class="top">'), html.indexOf('</header>'));
  assert.match(header, /<button[^>]*id="theme-toggle"[^>]*aria-label="[^"]+"/);
  assert.ok(header.includes('class="i-sun"') && header.includes('class="i-moon"'), 'sun and moon icons');
  assert.ok(!/<select[^>]*id="theme"/.test(html), 'the old Light/Dark/System menu is gone');
  assert.ok(!html.includes('data-view="cine"'), 'Cinematic is no longer a tab');
  assert.deepEqual([...header.matchAll(/data-view="(\w+)"/g)].map((m) => m[1]), ['simple', 'dev']);
});

test('Simple view: "Needs you" first, team settings tucked away; no solar system view', () => {
  const simple = html.slice(html.indexOf('<main id="simple"'), html.indexOf('</main>', html.indexOf('<main id="simple"')));
  const order = ['s-needs-wrap', 's-team', 's-board', 's-task-form', 's-feed'].map((id) => simple.indexOf(`id="${id}"`));
  assert.ok(order.every((i) => i > 0), 'all Simple sections are there');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'needs come before the team, the board and the feed');
  assert.match(simple, /<details[^>]*id="s-settings"/);
  assert.match(html, /id="s-needs-count"/);
  assert.ok(html.indexOf('/attention.js') < html.indexOf('/app.js'), 'helpers load before app.js');
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8');
  const tour = fs.readFileSync(path.join(__dirname, '..', 'lib', 'onboarding.js'), 'utf8');
  for (const [where, text] of [['index.html', html], ['app.js', app], ['styles.css', css], ['onboarding.js', tour]]) assert.doesNotMatch(text, /cine|solar system|constellation/i, `the solar system view is gone from ${where}`);
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'lib', 'constellation.js')));
});

test('styles: one accent; both themes define every token', () => {
  const tokens = fs.readFileSync(path.join(PUB, 'css', 'tokens.css'), 'utf8');
  const block = (sel) => tokens.slice(tokens.indexOf(sel), tokens.indexOf('}', tokens.indexOf(sel)));
  const names = (b) => new Set([...b.matchAll(/(--[\w-]+):/g)].map((m) => m[1]));
  const dark = names(block(':root {')); const light = names(block(':root[data-theme="light"]'));
  for (const n of ['--bg', '--panel', '--text', '--muted', '--accent', '--accent-text', '--accent-soft', '--focus', '--good', '--warn', '--bad']) {
    assert.ok(dark.has(n), `dark ${n}`); assert.ok(light.has(n), `light ${n}`);
  }
  const css = fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8');
  assert.ok(!css.includes('.is-cine .top'), 'the header is no longer restyled for a Cinematic tab');
  assert.match(css, /:root\[data-theme="light"\] #theme-toggle \.i-sun/);
});

test('Delete project: a button in project settings opens a confirmation that needs the name typed; afterwards the project list shows', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const settings = html.match(/<dialog id="dlg-proj-settings"[\s\S]*?<\/dialog>/)[0];
  assert.match(settings, /id="ps-destroy"[^>]*>Delete project…</, 'delete button in project settings');
  assert.match(settings, /id="ps-delete"[^>]*>Remove project…</, 'remove (files kept) is still offered');
  const confirmDlg = html.match(/<dialog id="dlg-proj-delete"[\s\S]*?<\/dialog>/)[0];
  assert.match(confirmDlg, /permanently deletes the folder/);
  assert.match(confirmDlg, /cannot be undone/);
  assert.match(confirmDlg, /<input id="pd-confirm"/);
  assert.match(confirmDlg, /<button class="danger" id="pd-ok" disabled>/, 'delete starts disabled');
  assert.match(confirmDlg, /id="pd-cancel"/);
  // The delete button unlocks only on the exact name, and the request carries it.
  assert.match(app, /\$\('#pd-ok'\)\.disabled = !p \|\| \$\('#pd-confirm'\)\.value !== p\.name/);
  assert.match(app, /api\('DELETE', `\/api\/projects\/\$\{pid\}`, \{ deleteFiles: true, confirmName: \$\('#pd-confirm'\)\.value, \.\.\.dest \}\)/);
  assert.match(app, /const dest = sharedDestination\(p\); if \(!dest\) return;/, 'L7: asks where shared teammates go first');
  // After deleting: both dialogs close and the project list shows, without auto-picking another project.
  assert.match(app, /dlgDel\.close\(\); \$\('#dlg-proj-settings'\)\.close\(\);\s*showProjectList\(\);/);
  assert.match(app, /if \(!proj\(\) && !browsing\)/);
  assert.match(html, /<ul id="empty-projects"/);
  assert.match(app, /'Pick a project'/);
});

test('a custom command and a project name are edited in the one-line dialog, from both views and the palette', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const ask = html.match(/<dialog id="dlg-ask"[\s\S]*?<\/dialog>/);
  assert.ok(ask, 'the one-line text dialog exists');
  for (const id of ['ask-title', 'ask-label', 'ask-input', 'ask-hint', 'ask-err', 'ask-cancel', 'ask-ok']) assert.match(ask[0], new RegExp(`id="${id}"`));
  assert.match(app, /submit: \(name\) => api\('PATCH', `\/api\/projects\/\$\{p\.id\}`, \{ name \}\)/);
  assert.match(app, /api\('POST', `\/api\/agents\/\$\{a\.id\}\/edit`, body\)/, 'agents are renamed in Edit agent');
  assert.match(app, /api\('POST', `\/api\/agents\/\$\{a\.id\}\/command`, \{ command \}\)/);
  assert.match(app, /if \(a\.engine === 'custom'\) return editCommand\(a\);/, 'AI settings on a custom teammate opens its command');
  assert.match(app, /label: `Edit command: \$\{a\.name\}`/);
  // an error from the server stays in the dialog, and the dialog closes only on success
  assert.match(app, /\.catch\(\(err\) => \{ if \(askRun === run\) \{ \$\('#ask-err'\)\.textContent = err\.message;/);
});

test('projects: a missing folder is flagged with Relocate; Clean up lists leftovers with checkboxes', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(html, /<div id="missing-bar" class="missing-bar" role="alert" hidden><span id="missing-text"><\/span><button type="button" id="missing-fix">Relocate…<\/button><\/div>/);
  const settings = html.match(/<dialog id="dlg-proj-settings"[\s\S]*?<\/dialog>/)[0];
  assert.match(settings, /id="ps-relocate"[^>]*>Relocate…</);
  assert.match(settings, /id="ps-cleanup"[^>]*>Clean up leftovers…</);
  const cu = html.match(/<dialog id="dlg-cleanup"[\s\S]*?<\/dialog>/);
  assert.ok(cu, 'clean-up dialog');
  assert.match(cu[0], /<button class="danger" id="cu-ok" disabled>Delete selected<\/button>/);
  assert.match(app, /api\('POST', `\/api\/projects\/\$\{p\.id\}\/relocate`, \{ path: dir \}\)/);
  assert.match(app, /api\('POST', `\/api\/projects\/\$\{pid\}\/cleanup`, body\)/);
  assert.match(app, /p\.missing \? '⚠ folder missing'/, 'the tree flags a missing folder');
  // unmerged branches and worktrees with uncommitted work start unticked
  assert.match(app, /b\.merged \? 'merged' : '⚠ not merged: its commits are lost if deleted', b\.merged\)/);
  assert.match(app, /w\.uncommitted === null \? '⚠ git can\\'t tell[^']*' : w\.uncommitted \? `⚠ \$\{w\.uncommitted\} uncommitted change\(s\), lost if deleted` : ''\]\.filter\(Boolean\)\.join\(' · '\), w\.uncommitted === 0\)/);
  assert.match(app, /api\('DELETE', `\/api\/projects\/\$\{pid\}`, \{ \.\.\.dest, removeWork \}\)/);
});

test('tasks: both boards have search and filters over every task, finished ones included; Done shows the newest first', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /for \(const f of \[[^\]]*'taskfilter'/, 'the filter module is served to the browser');
  assert.ok(html.indexOf('<script src="/taskfilter.js"></script>') > -1 && html.indexOf('<script src="/taskfilter.js"></script>') < html.indexOf('<script src="/app.js"></script>'), 'loaded before app.js');
  const tools = html.match(/<div class="board-tools" role="search"[\s\S]*?<\/div>/);
  assert.ok(tools, 'Simple board has a search row');
  for (const id of ['s-tf-q', 's-tf-who', 's-tf-priority', 's-tf-status', 's-tf-clear', 's-tf-count']) assert.match(tools[0], new RegExp(`id="${id}"`));
  for (const id of ['dt-tf-q', 'dt-tf-who', 'dt-tf-priority', 'dt-tf-status', 'dt-tf-clear', 'dt-tf-count']) assert.match(app, new RegExp(`id: '${id}'`), `Developer Tasks pane has ${id}`);
  assert.doesNotMatch(app, /slice\(0, 12\)\.map\(taskCard\)/, 'the Done column is no longer cut at 12 without a way to see the rest');
  assert.match(app, /TF\.doneColumn\(cols\.done\.map/);
  assert.match(app, /`Show \$\{done\.hidden\} older`/);
  assert.match(app, /const tasks = TF\.filterTasks\(allTasks, curFilter\(\), agentMap\(\)\);/);
});

test('merging: pick the branch to merge into, or push and open a pull request; the merge dialog asks for the branch too', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(app, /api\('GET', `\/api\/agents\/\$\{id\}\/merge-options`\)/);
  assert.match(app, /api\('POST', `\/api\/agents\/\$\{id\}\/merge`, \{ into, tip, \.\.\.more \}\)/);
  assert.match(app, /api\('POST', `\/api\/agents\/\$\{id\}\/push`, \{ remote, base \}\)/);
  assert.match(app, /'Push and open a pull request'/);
  assert.match(app, /el\('a', \{ href: r\.prUrl, target: '_blank', rel: 'noopener noreferrer' \}/, 'the PR page opens from a link, safely');
  assert.doesNotMatch(app, /window\.open\(/, 'no pop-up after an await');
  const dlg = html.match(/<dialog id="dlg-merge"[\s\S]*?<\/dialog>/)[0];
  assert.match(dlg, /<label id="mg-into-wrap" hidden>Merge into<select id="mg-into" disabled><\/select><\/label>/);
  assert.match(app, /ask\.into \|\| chosen \? \{ into: ask\.into \|\| chosen \}/);
});

test('undo and backups: deletes offer Undo; the palette restores recent deletes; a Backups dialog takes, downloads and restores copies', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(html, /<div id="toast" class="toast" role="status" aria-live="polite" hidden><span id="toast-text"><\/span><button type="button" class="ghost" id="toast-undo">Undo<\/button>/);
  assert.match(app, /Delete this task\? You can undo it\./, 'task deletes can be undone now');
  assert.doesNotMatch(app, /Delete this task\?[^'`]*can't be undone/);
  assert.match(app, /showUndo\(`Deleted "\$\{t\.title\}"\.`, r\.undo\)/);
  assert.match(app, /showUndo\(`Removed "\$\{p\.name\}" from Keelfleet\.`, r\.undo\)/);
  assert.match(app, /api\('POST', `\/api\/trash\/\$\{id\}\/restore`\)/);
  assert.match(app, /label: `Restore deleted \$\{x\.kind\}: \$\{x\.label\}`/);
  const bk = html.match(/<dialog id="dlg-backups"[\s\S]*?<\/dialog>/);
  assert.ok(bk, 'backups dialog');
  for (const id of ['bk-now', 'bk-export', 'bk-import', 'bk-file', 'bk-list', 'bk-err']) assert.match(bk[0], new RegExp(`id="${id}"`));
  assert.match(app, /api\('POST', '\/api\/restore', body\)/);
  assert.match(app, /fetch\('\/api\/export', \{ headers: \{ 'x-keelfleet-token': TOKEN \} \}\)/, 'the download sends the token in a header, never in a link');
  // the permanent "Delete project" still says it can't be undone
  assert.match(html, /<dialog id="dlg-proj-delete"[\s\S]*?This cannot be undone\./);
});

test('notifications: a toggle in the header\'s "⋯" menu (off until you turn it on), checked after each state update, only for urgent new items', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /for \(const f of \[[^\]]*'notify'/);
  assert.ok(html.indexOf('<script src="/attention.js"></script>') < html.indexOf('<script src="/notify.js"></script>'), 'notify.js needs attention.js first');
  const more = html.slice(html.indexOf('id="more-menu"'), html.indexOf('</div>', html.indexOf('id="more-menu"')));
  assert.match(more, /<button type="button" role="menuitemcheckbox" id="btn-notify" aria-checked="false">/);
  assert.match(app, /store\.get\('keelfleet-notify'\) === 'on' && Notification\.permission === 'granted'/, 'off unless you turned it on and the browser allows it');
  assert.match(app, /renderAll\(\); checkNotify\(\);/);
  assert.match(app, /document\.visibilityState === 'visible' && document\.hasFocus\(\)\)\) return;/, 'not while the tab is in front');
  assert.match(app, /Notification\.permission === 'default' \? await Notification\.requestPermission\(\)/, 'asks only when you click');
});

test('Recently deleted: a dialog listing the trash with Restore and Delete now, from the sidebar, palette and project settings', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /for \(const f of \[[^\]]*'trashlist'/, 'the list module is served');
  assert.ok(html.indexOf('<script src="/trashlist.js"></script>') > -1 && html.indexOf('<script src="/trashlist.js"></script>') < html.indexOf('<script src="/app.js"></script>'));
  assert.match(html, /<dialog id="dlg-trash"[\s\S]*?<ul id="tr-list"/);
  assert.match(html, /<button type="button" class="ghost side-foot" id="btn-trash" hidden><\/button>/, 'hidden until something is deleted');
  assert.match(html, /id="ps-trash">Recently deleted…</);
  assert.match(app, /renderAll\(\); checkNotify\(\); renderTrash\(\); \}/, 'kept current with each state update');
  assert.match(app, /label: `Recently deleted \(\$\{\(S\.trash \|\| \[\]\)\.length\}\)…`, run: openTrash/);
  assert.match(app, /disabled: !!r\.blocked/, 'Restore is off when it would fail');
  assert.match(app, /api\('DELETE', `\/api\/trash\/\$\{r\.id\}`\)/);
  assert.match(app, /This can't be undone\./, 'Delete now asks first');
});

test('Chat view: a Chat tab in the Developer view, "Open agents in" (Terminal first), the chat helpers load before app.js', () => {
  const sub = html.slice(html.indexOf('id="agent-subtabs"'), html.indexOf('</div>', html.indexOf('id="agent-subtabs"')));
  assert.deepEqual([...sub.matchAll(/data-sub="(\w+)"/g)].map((m) => m[1]), ['chat', 'term', 'changes', 'notes', 'role']);
  assert.match(html, /<div class="sub" id="sub-chat" hidden><\/div>/);
  const openIn = html.slice(html.indexOf('id="open-in"'), html.indexOf('</select>', html.indexOf('id="open-in"')));
  assert.match(openIn, /^id="open-in"><option value="term">Terminal<\/option><option value="chat">Chat<\/option>/, 'Terminal is the first (default) choice');
  for (const f of ['/chatmd.js', '/chatui.js']) assert.ok(html.indexOf(f) > 0 && html.indexOf(f) < html.indexOf('/app.js'), f);
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(app, /localStorage\.getItem\('keelfleet\.openIn'\) === 'chat' \? 'chat' : 'term'/, 'Terminal unless you chose Chat');
  assert.match(app, /'Switch to Terminal' : 'Switch to Chat'/);
  assert.match(app, /type: 'chat-subscribe'/);
});

test('Crew view: Crew and Cards, "Needs you" above the team, the Captain\'s panel, and a drawer with the agent\'s chat', () => {
  const simple = html.slice(html.indexOf('<main id="simple"'), html.indexOf('</main>', html.indexOf('<main id="simple"')));
  assert.deepEqual([...simple.matchAll(/data-layout="(\w+)" aria-pressed="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`), ['crew:true', 'cards:false']);
  const order = ['s-needs-wrap', 's-crew', 's-team'].map((id) => simple.indexOf(`id="${id}"`));
  assert.ok(order.every((i) => i > 0) && order[0] < order[1] && order[1] < order[2], 'Needs you, then the crew chart, then the cards');
  for (const id of ['cs-msg', 'cs-text', 'cs-pause', 'cs-resume', 'cs-add', 'cs-queue']) assert.ok(simple.includes(`id="${id}"`), id);
  assert.match(simple, /Message the Captain/); assert.match(simple, /Captain's queue/); assert.match(simple, /How to read it/);
  assert.match(html, /<aside id="crew-drawer" class="crew-drawer" role="dialog" aria-modal="false" aria-labelledby="cd-name" hidden>/);
  const tabs = html.slice(html.indexOf('id="cd-tabs"'), html.indexOf('</div>', html.indexOf('id="cd-tabs"')));
  assert.deepEqual([...tabs.matchAll(/data-cd="(\w+)"/g)].map((m) => m[1]), ['chat', 'term', 'changes', 'notes']);
  for (const f of ['/rank.js', '/crew.js', '/crewui.js']) assert.ok(html.indexOf(f) > 0 && html.indexOf(f) < html.indexOf('/app.js'), f);
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(app, /store\.get\('keelfleet-team-layout'\) === 'cards' \? 'cards' : 'crew'/, 'Crew unless you chose Cards');
  const css = fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8');
  assert.match(css, /\.crew-chart\.focus \.crew-card \{ opacity: \.35; \}/, 'hover dims the rest');
  assert.match(css, /\.crew-edges \.edge\.wait \{ stroke: var\(--wait\)/); assert.match(css, /\.crew-edges \.edge\.bad \{ stroke: var\(--bad\)/);
});

test('header: logo, a project button with a menu, the bell, and one "⋯" menu for theme, notifications, help and commands; no Inbox button', () => {
  const header = html.slice(html.indexOf('<header class="top">'), html.indexOf('</header>'));
  const ids = [...header.matchAll(/ id="([\w-]+)"/g)].map((m) => m[1]);
  assert.ok(!ids.includes('btn-inbox') && !ids.includes('inbox-count'), 'Inbox duplicated Needs you: it is gone');
  assert.match(header, /<button type="button" id="project-switch" class="proj-btn" aria-haspopup="menu" aria-expanded="false" aria-controls="proj-menu">/);
  assert.match(header, /<div class="menu" id="proj-menu" role="menu" aria-label="Projects" hidden><\/div>/);
  assert.ok(!/<select[^>]*id="project-switch"/.test(html), 'no native select for projects');
  assert.match(header, /<button type="button" class="ghost small-btn icon-btn bell" id="btn-bell"/);
  assert.match(header, /<span class="badge hot" id="bell-count" hidden><\/span>/, 'a count only when something needs you');
  const more = header.slice(header.indexOf('id="more-menu"'));
  assert.deepEqual([...more.matchAll(/role="(menuitem\w*)" id="([\w-]+)"/g)].map((m) => m[2]), ['theme-toggle', 'btn-notify', 'btn-help', 'btn-palette']);
  assert.match(header, /id="btn-more" aria-haspopup="menu" aria-expanded="false" aria-controls="more-menu"/);
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  for (const k of ["'ArrowDown'", "'ArrowUp'", "'Home'", "'End'", "'Escape'", "'Tab'"]) assert.ok(app.includes(`e.key === ${k}`), `menus handle ${k}`);
  assert.match(app, /role: 'menuitemradio', 'aria-checked': String\(p\.id === projectId\)/);
  assert.match(app, /'New project'/);
  const css = fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8');
  assert.match(css, /\.proj-btn \.proj-name \{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/, 'long names end in an ellipsis');
  assert.match(css, /button \{\n  background: var\(--btn-bg, var\(--accent\)\);[\s\S]*?border-radius: var\(--r-button\);/, 'pill buttons');
  assert.match(css, /\.simple \{[^}]*max-width: 1600px;/, 'the Simple view uses the width');
});

test('rank order: every teammate list in the dashboard goes through KeelRank.sort, not names or status', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(app, /const agents = \(\) => KeelRank\.sort\(S\.agents\.filter\(\(a\) => a\.projectId === projectId\)\);/, 'Simple view, cards, Crew view, selects and the palette');
  assert.match(app, /const members = KeelRank\.sort\(S\.agents\.filter\(\(a\) => a\.projectId === p\.id\)\);\n    const am =/, 'the sidebar tree and Developer explorer');
  assert.ok(!/teamOrder/.test(app), 'no status-first ordering');
  assert.ok(html.indexOf('<script src="/rank.js"></script>') < html.indexOf('<script src="/app.js"></script>'));
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(server, /const lines = RANK\.sort\(teamOf\(a\.projectId\)\)\.map/, 'crew team');
});

test('view switch: only the header\'s Simple/Developer buttons change the view; Crew/Cards have their own handler; bad saved values fall back to Simple', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  assert.match(app, /document\.querySelectorAll\('\.view-seg button\[data-view\]'\)\.forEach\(\(b\) => b\.addEventListener\('click', \(\) => setView\(b\.dataset\.view\)\)\)/);
  assert.ok(!/querySelectorAll\('\.seg button'\)/.test(app), 'no handler on every .seg button (that caught Crew/Cards too)');
  assert.match(app, /document\.querySelectorAll\('\.layout-seg button'\)\.forEach\(\(b\) => b\.addEventListener\('click', \(\) => setTeamLayout\(b\.dataset\.layout\)\)\)/);
  assert.match(app, /function setView\(v\) \{\n    if \(!VIEWS\.includes\(v\)\) return;/);
  assert.match(app, /let view = viewOf\(store\.get\('keelfleet-view'\)\);/);
  const seg = html.slice(html.indexOf('class="seg layout-seg"'), html.indexOf('</div>', html.indexOf('class="seg layout-seg"')));
  assert.ok(seg.includes('data-layout="crew"') && seg.includes('data-layout="cards"') && !seg.includes('data-view'), 'Crew/Cards carry data-layout, never data-view');
});

test('Edit agent: one dialog (name, role, level) opened from the agent\'s details, its Developer tab and the palette; Promote someone to Manager', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const dlg = html.match(/<dialog id="dlg-edit-agent"[\s\S]*?<\/dialog>/)[0];
  for (const id of ['ea-name', 'ea-role', 'ea-level', 'ea-who', 'ea-save', 'ea-err']) assert.ok(dlg.includes(`id="${id}"`), id);
  assert.match(app, /const LEVEL_ORDER = \['manager', 'lead', 'member', 'junior'\];/);
  assert.ok((app.match(/openEditAgent\(a\)/g) || []).length >= 3, 'details, tab and palette');
  assert.match(app, /'Edit agent…'\)/);
  assert.match(app, /label: `Edit agent: \$\{a\.name\}…`/);
  assert.match(app, /err\.status === 409 && err\.data && err\.data\.needsConfirm/, 'asks when the server says it must');
  assert.ok(!/renameAgent/.test(app), 'the old rename-only dialog is folded into Edit agent');
  assert.match(html, /<button type="button" id="cs-add-captain">Add a Captain<\/button>/);
});

test('Rename project: in Project settings, the project menu, the sidebar (double-click, right-click, F2) and the palette; the page title follows', () => {
  const app = fs.readFileSync(path.join(PUB, 'app.js'), 'utf8');
  const settings = html.match(/<dialog id="dlg-proj-settings"[\s\S]*?<\/dialog>/)[0];
  assert.match(settings, /id="ps-rename">Rename project…</);
  assert.match(app, /'Rename project…'\)\) : null/, 'in the project menu');
  assert.match(app, /row\.addEventListener\('dblclick', renameHere\); row\.addEventListener\('contextmenu', renameHere\);/);
  assert.match(app, /e\.key === 'F2' && li\.classList\.contains\('tk-project'\)/);
  assert.match(app, /label: `Rename project: \$\{proj\(\)\.name\}…`/);
  assert.match(app, /const title = proj\(\) \? `\$\{proj\(\)\.name\} · Keelfleet` : 'Keelfleet';/);
});

test('Crew view: the Captain\'s controls in one side panel; cards 220px wide with the status dot inside', () => {
  const side = html.slice(html.indexOf('<aside class="crew-side"'), html.indexOf('</aside>', html.indexOf('<aside class="crew-side"')));
  assert.equal((side.match(/<section class="cs-box/g) || []).length, 3, 'three sections of one panel');
  for (const id of ['cs-msg', 'cs-none', 'cs-pause', 'cs-resume', 'cs-add', 'cs-queue']) assert.ok(side.includes(`id="${id}"`), id);
  const css = fs.readFileSync(path.join(PUB, 'styles.css'), 'utf8');
  assert.match(css, /\.crew-side \{ display: grid; gap: 0; position: sticky; top: var\(--s3\); background: var\(--panel\); border: 1px solid var\(--line\)/);
  assert.match(css, /\.crew-card \{ position: relative; z-index: 2; width: 220px; text-align: left; display: grid; grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.crew-card \.cc-role \{[^}]*-webkit-line-clamp: 2;/, 'the role line wraps to two lines');
});

test('Q15: the page loads every dashboard script once, app.js last, and what app.js must not contain is in none of them', () => {
  const files = fs.readdirSync(PUB).filter((f) => /^app(-\w+)?\.js$/.test(f)).sort(); const loaded = [...html.matchAll(/<script src="\/(app(?:-\w+)?\.js)"><\/script>/g)].map((m) => m[1]);
  assert.deepEqual([...loaded].sort(), files); assert.equal(loaded.at(-1), 'app.js'); assert.ok(files.length > 10, files.join());
  const all = files.map((f) => fs.readFileSync(path.join(PUB, f), 'utf8')).join('\n');
  for (const r of [/slice\(0, 12\)\.map\(taskCard\)/, /window\.open\(/, /Delete this task\?[^'`]*can't be undone/, /teamOrder/, /querySelectorAll\('\.seg button'\)/, /renameAgent/]) assert.doesNotMatch(all, r);
  const names = files.flatMap((f) => [...fs.readFileSync(path.join(PUB, f), 'utf8').matchAll(f === 'app.js' ? /^ {2}(?:async )?(?:function|const|let) (\w+)/gm : /^(?:async )?(?:function|const|let) (\w+)/gm)].map((m) => m[1]));
  assert.ok(names.length > 200, `${names.length} names`); assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], 'no name is declared by two scripts');
});
