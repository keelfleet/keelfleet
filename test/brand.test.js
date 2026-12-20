// The keelfleet.dev look: the sailboat logo everywhere, the palette in tokens.css, WCAG AA contrast in both
// themes, and no hard-coded indigo left from the old palette.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');
const tokens = read(PUB, 'css', 'tokens.css');
function theme(sel) {
  const start = tokens.indexOf(sel); const body = tokens.slice(start, tokens.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
const DARK = theme(':root {'); const LIGHT = { ...DARK, ...theme(':root[data-theme="light"]') };
// WCAG 2 relative luminance and contrast ratio, for #rgb / #rrggbb (alpha ignored: only opaque colours are checked).
function lum(hex) {
  const h = hex.replace('#', ''); const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('the site palette: teal accent, navy ink, warm paper background and borders', () => {
  assert.equal(LIGHT['--accent'].toLowerCase(), '#0e7c86');
  assert.equal(LIGHT['--accent-hover'].toLowerCase(), '#0a6670');
  assert.equal(LIGHT['--accent-soft'].toLowerCase(), '#ddf1f0');
  assert.equal(LIGHT['--text'].toLowerCase(), '#0b1b2b');
  assert.equal(LIGHT['--bg'].toLowerCase(), '#fbfaf6');
  assert.equal(LIGHT['--line'].toLowerCase(), '#e4e0d5');
  for (const t of [DARK, LIGHT]) for (const k of ['--good', '--warn', '--bad', '--violet', '--wait']) assert.ok(t[k], `status colour ${k}`);
  assert.match(DARK['--sans'], /^Inter,/);
});

test('contrast: text on the accent and every text colour pass WCAG AA in light and dark', () => {
  for (const [name, t] of [['light', LIGHT], ['dark', DARK]]) {
    const need = (fg, bg, min) => { const r = ratio(t[fg], t[bg]); assert.ok(r >= min, `${name}: ${fg} on ${bg} is ${r.toFixed(2)}:1, needs ${min}:1`); };
    need('--on-accent', '--accent', 4.5);
    need('--on-accent', '--accent-hover', 4.5);
    for (const bg of ['--bg', '--panel', '--panel2']) { need('--text', bg, 7); need('--muted', bg, 4.5); need('--accent-text', bg, 4.5); need('--bad', bg, 4.5); need('--wait-text', bg, 4.5); }
    need('--edge', '--bg', 3); need('--edge', '--panel', 3);
    need('--focus', '--bg', 3);
  }
});

test('the sailboat logo: the file, the header, the favicon and the first-run welcome', () => {
  const svg = read(PUB, 'logo.svg');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 32 32" fill="none"><rect width="32" height="32" rx="8" fill="#0B1B2B"\/>/);
  assert.ok(svg.includes('fill="#7CD0D6"') && svg.includes('stroke="#fff"'));
  const html = read(PUB, 'index.html');
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\/logo\.svg">/);
  const header = html.slice(html.indexOf('<header class="top">'), html.indexOf('</header>'));
  assert.match(header, /<img class="logo" src="\/logo\.svg" alt="" width="24" height="24">/);
  const welcome = html.slice(html.indexOf('id="dlg-welcome"'), html.indexOf('</dialog>', html.indexOf('id="dlg-welcome"')));
  assert.match(welcome, /src="\/logo\.svg"/);
  assert.ok(!html.includes('◆'), 'no blue diamond left in the page');
  assert.ok(!read(PUB, 'app.js').includes('◆'), 'or in the app');
});

test('no hard-coded indigo anywhere in the page, its styles or the modules the browser loads', () => {
  const INDIGO = /#(?:5e6ad2|4651b8|9ea6ff|8b93ff|9aa6ff|6366f1|4f46e5|818cf8|a5b4fc|c7d2fe|3730a3|312e81)\b|\bindigo\b/i;
  const files = [['public', 'index.html'], ['public', 'app.js'], ['public', 'styles.css'], ['public', 'css', 'tokens.css'], ['public', 'theme.js'],
    ...fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js')).map((f) => ['lib', f])];
  for (const f of files) assert.doesNotMatch(read(ROOT, ...f), INDIGO, f.join('/'));
});
