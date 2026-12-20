// What a token or key looks like (K3, K4). mask() blanks them before Keelfleet stores or shows what an agent said, ran or
// wrote; find() names them in a diff before a merge (lib/secretscan.js). Shapes only: a secret without a known shape is
// found when its value is known (learn), and otherwise not at all. Used by the server and by bin/trim-output.
const PATTERNS = [
  { id: 'private-key', what: 'private key', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { id: 'github-pat', what: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { id: 'gitlab-pat', what: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{16,}/g },
  { id: 'aws-access-token', what: 'AWS key', re: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/g },
  { id: 'aws-secret', what: 'AWS secret key', re: /(\baws_?(?:secret_?access_?key|session_?token)["']?\s*[:=]\s*["']?)[A-Za-z0-9/+=]{30,}/gi, keep: true },
  { id: 'slack-token', what: 'Slack token', re: /\b(?:xox[abeoprs]-[A-Za-z0-9-]{10,}|xapp-\d-[A-Za-z0-9-]{10,})|https:\/\/hooks\.slack\.com\/(?:services|workflows)\/[A-Za-z0-9/+_-]{20,}/g },
  { id: 'anthropic-api-key', what: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { id: 'openai-api-key', what: 'API key', re: /\bsk-(?=[A-Za-z_-]{0,120}\d)[A-Za-z0-9_-]{20,}/g },
  { id: 'stripe-access-token', what: 'Stripe key', re: /\b(?:sk|rk)_(?:live|prod)_[A-Za-z0-9]{16,}/g },
  { id: 'gcp-api-key', what: 'Google key', re: /\bAIza[A-Za-z0-9_-]{30,}|\bya29\.[A-Za-z0-9_-]{20,}/g },
  { id: 'npm-access-token', what: 'npm token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'huggingface-access-token', what: 'Hugging Face token', re: /\bhf_[A-Za-z0-9]{30,}/g },
  { id: 'jwt', what: 'sign-in token', re: /\beyJ[A-Za-z0-9_-]{10,1000}\.eyJ[A-Za-z0-9_-]{10,20000}\.[A-Za-z0-9_-]{5,}/g },
];
// Secrets Keelfleet knows by value: its own tokens, and the values it kept out of the agents' environment (lib/agentenv.js).
const known = new Set();
function learn(values) { for (const v of values) if (typeof v === 'string' && v.trim().length >= 12) known.add(v.trim()); }

// KF-F05: a terminal's escape codes don't show, so a secret with codes in it is still that secret on the screen. They are left out
// while looking, in two ways: a colour never parts two words, while a move of the cursor may (foo<move>ghp_…) or may not (ghp_<move>…).
const ESC = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]|(?:\x1b\]|\x9d)[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)|\x1b[PX^_][^\x1b]*\x1b\\|\x1b[ -/]+[0-~]|\x1b[0-Z\\^-~]/g;
const QUIET = /^(?:(?:\x1b\[|\x9b)[0-?]*[ -/]*[mKJhlq]|\x1b\]|\x9d)/; // it moves nothing
const CUT = /(?:\x1b|\x9b|\x9d)(?:[[\]PX^_]?[^\x07\x1b\x9c@-~]{0,200}|\][^\x07\x1b\x9c]{0,200})$/; // a code whose end hasn't come yet
const coded = (t) => /[\x1b\x9b\x9d]/.test(t);
function without(t, move) { // { text, at }: the text without codes (for a move: what is given here), and where each of its characters was
  let text = ''; const from = []; let last = 0; const take = (a, b) => { if (b > a) { from.push([text.length, a]); text += t.slice(a, b); } };
  for (const m of t.matchAll(ESC)) { take(last, m.index); last = m.index + m[0].length; if (move && !QUIET.test(m[0])) { from.push([text.length, m.index]); text += move; } } take(last, t.length);
  return { text, at: (i) => { if (!from.length) return i; let lo = 0; let hi = from.length - 1; while (lo < hi) { const k = (lo + hi + 1) >> 1; if (from[k][0] > i) hi = k - 1; else lo = k; } return from[lo][1] + i - from[lo][0]; } };
}
const views = (t) => (coded(t) ? [without(t, ''), without(t, '\x00'), { text: t, at: (i) => i }] : [{ text: t, at: (i) => i }]);
// Every secret in t: [{ a, b, what }], in order and not overlapping. Of two that overlap the first kind gives the name.
function hits(t) {
  const l = []; const add = (v, a, b, what, rank) => { if (b > a) l.push({ a: v.at(a), b: v.at(b - 1) + 1, what, rank }); };
  for (const v of views(t)) {
    for (const k of known) for (let i = v.text.indexOf(k); i >= 0; i = v.text.indexOf(k, i + k.length)) add(v, i, i + k.length, 'secret', -1);
    PATTERNS.forEach((p, n) => { for (const m of v.text.matchAll(p.re)) add(v, m.index + (p.keep ? m[1].length : 0), m.index + m[0].length, p.what, n); });
  }
  l.sort((x, y) => x.a - y.a || y.b - x.b); const out = [];
  for (const x of l) { const last = out.at(-1); if (last && x.a < last.b) { last.b = Math.max(last.b, x.b); if (x.rank < last.rank) Object.assign(last, { what: x.what, rank: x.rank }); } else out.push(x); } return out;
}
// The part of t from `from` on, masked, also when a secret began before it.
function masked(t, from = 0) { let out = ''; let at = from; for (const x of hits(t)) if (x.b > from) { out += `${t.slice(at, Math.max(at, x.a))}[masked ${x.what}]`; at = x.b; } return out + t.slice(at); }
function mask(text) { return typeof text !== 'string' || text.length < 12 ? text : masked(text); }
// The same for every string in a plain object or list (a chat event, a request from an agent).
function maskAll(x, depth = 0) {
  if (typeof x === 'string') return mask(x);
  if (!x || typeof x !== 'object') return x;
  if (depth > 40) return '[nested too deep to show]';
  if (Array.isArray(x)) return x.map((y) => maskAll(y, depth + 1));
  if (Object.getPrototypeOf(x) !== Object.prototype) return x;
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, maskAll(v, depth + 1)]));
}
// The kinds of secret in a text: [{ id, what }]. Known values count too.
function find(text) {
  const l = views(String(text || '')); const out = PATTERNS.filter((p) => l.some((v) => v.text.search(p.re) >= 0)).map(({ id, what }) => ({ id, what }));
  if (known.size && l.some((v) => [...known].some((k) => v.text.includes(k)))) out.push({ id: 'known-secret', what: 'secret from your own settings' });
  return out;
}

// A terminal's output comes in pieces, and a token can be cut in two by one. What may be the start of a token is held
// back until the next piece, or until flush(). A private key is dropped from its first line to its last.
const START = new RegExp([
  /(?:^|[^A-Za-z0-9_])(?:gh[pousr]_|github_pat_|glpat-|xox[abeoprs]-|xapp-|sk-|sk_|rk_|AIza|ya29\.|npm_|hf_|eyJ|A(?:KIA|SIA|BIA|CCA))[A-Za-z0-9_.-]*/, /-{1,5}(?:B(?:E(?:G(?:I(?:N[A-Z0-9 ]*-{0,4})?)?)?)?)?/,
  /\b[Aa][Ww][Ss]_?(?:[Ss][Ee][Cc][Rr][Ee][Tt]_?[Aa][Cc][Cc][Ee][Ss][Ss]_?[Kk][Ee][Yy]|[Ss][Ee][Ss][Ss][Ii][Oo][Nn]_?[Tt][Oo][Kk][Ee][Nn])["']?\s*[:=]\s*["']?[A-Za-z0-9/+=]*/, /https:\/\/hooks\.slack\.com\/[A-Za-z0-9/+_-]*/,
].map((r) => `(?:${r.source})`).join('|').replace(/^/, '(?:').replace(/$/, ')$'));
// What was held back this long without an end looks made up by a machine: it stays hidden, also when nothing comes for a while.
const RANDOM = /^(?:(?=.*\d)(?=.*[A-Za-z])|(?=.*[a-z])(?=.*[A-Z]))[A-Za-z0-9/+_=-]{6,}$/; const sureToken = (t) => !/^-/.test(t) && (/(?:^|[^A-Za-z0-9_])(?:eyJ.{6}|A(?:KIA|SIA|BIA|CCA)[A-Z0-9]{4})/.test(t) || RANDOM.test(t.replace(/^[^A-Za-z]?(?:https:\/\/hooks\.slack\.com\/(?:services|workflows)\/|.*[:=]\s*["']?|AIza|ya29\.|github_pat_|[A-Za-z]{2,6}[_-](?:ant-)?)/, '')));
const HOLD = 4000; const TAIL = 80; const SURE = 4; // TAIL is longer than the name of any secret above, with its "="
const KEY_STARTS = /-{1,5}(?:B(?:E(?:G(?:I)?)?)?)?$/; // a private key may come right after it
const BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/; const END = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;
// The same, whatever codes are in t. where: { a, b }, the first match. from: where the last n shown characters begin.
function where(t, re) { const v = without(t, ''); const m = re.exec(v.text); return m && { a: v.at(m.index), b: v.at(m.index + m[0].length - 1) + 1 }; }
function from(t, n) { const v = without(t, ''); return v.text.length > n ? v.at(v.text.length - n) : 0; }
// What may be the start of a secret at the end of t: { len: how much of t it takes, text: what of it shows }, or null. A code that was cut in two counts as one.
function begun(t) {
  const off = Math.max(0, t.length - HOLD); const end = t.slice(off).replace(CUT, ''); let best = null;
  for (const v of views(end)) { const m = START.exec(v.text); if (m) { const len = t.length - off - v.at(m.index); if (!best || len > best.len) best = { len, text: m[0] }; } } return best;
}
// The rest of a token that was masked already: gone from the start of t, with the colours in it, up to a move of the cursor.
function goOn(t) {
  let i = 0; const re = new RegExp(ESC.source, 'y');
  while (i < t.length) { re.lastIndex = i; const m = re.exec(t); if (m) { if (!QUIET.test(m[0])) break; i += m[0].length; } else if (/[A-Za-z0-9_./+=-]/.test(t[i]) && !t.startsWith('-----BEGIN', i)) i++; else break; } return t.slice(i);
}
// S04: how much of the end of t may be the start of a known value: { from, n }, n being its length without codes.
function knownStart(t) {
  if (!known.size) return null; const off = Math.max(0, t.length - HOLD); const p = without(t.slice(off).replace(CUT, ''), ''); let n = 0;
  for (const v of known) for (let k = Math.min(v.length - 1, p.text.length); k > n; k--) if (p.text.endsWith(v.slice(0, k))) { n = k; break; }
  return n ? { from: off + p.at(p.text.length - n), n } : null;
}
function stream() {
  let held = ''; let inKey = false; let tail = ''; let sure = false; let open = false; // the last characters that were shown; held back for certain; a token that was masked may go on
  const through = (text, end) => {
    let t = held + text; held = ''; let out = '';
    if (open && t) {
      const more = goOn(t); const part = CUT.exec(more); if (!more || (part && part.index === 0 && !end)) { const k = KEY_STARTS.exec(t); held = end === 'over' ? '' : more || (k ? k[0] : ''); sure = true; return ''; }
      t = more; open = false; tail = '';
    }
    for (;;) {
      if (inKey) {
        const m = where(t, END); if (!m) { held = end ? '' : t.slice(from(t, 60)).slice(-HOLD); return out; }
        t = t.slice(m.b); inKey = false;
      }
      const b = where(t, BEGIN); if (!b) break;
      out += `${mask(t.slice(0, b.a))}[masked private key]`; t = t.slice(b.b); inKey = true;
    }
    const before = out ? '' : tail; const m = begun(before + t); const random = !!m && sureToken(m.text); let keep = m && !end ? m.len : 0; const k = knownStart(before + t);
    // S04: what is surely the start of a known value stays held back however long the rest takes; at the very end it is dropped.
    if (k && (!end || k.n >= SURE)) { const len = before.length + t.length - k.from; if (end === 'over') { const cut = Math.min(len, t.length); tail = ''; return out + masked(before + t.slice(0, t.length - cut), before.length) + '[masked secret]'; } keep = Math.max(keep, len); }
    sure = !!(k && k.n >= SURE) || random;
    if (random && end) { const cut = Math.min(m.len, t.length); const all = before + t; const shown = masked(all, before.length); if (end === 'over' || hits(all).some((x) => !without(all.slice(x.b), '').text)) { open = end !== 'over'; tail = ''; sure = false; return out + (shown.endsWith(']') ? shown : `${masked(before + t.slice(0, t.length - cut), before.length)}[masked secret]`); } keep = Math.max(keep, m.len); }
    if (!end) { const c = CUT.exec(t.slice(-300)); if (c) keep = Math.max(keep, c[0].length); } // the rest of a code decides what it is
    if (keep) { held = t.slice(Math.max(0, t.length - keep)); t = t.slice(0, t.length - held.length); }
    const all = before + t; tail = all.slice(from(all, TAIL)).slice(-HOLD); return out + masked(all, before.length);
  };
  return { push: (text) => through(String(text), false), // flush: nothing came for a while. end: nothing comes any more.
    flush: () => through('', true), end: () => through('', 'over'), get waiting() { return !inKey && held.length > 0 && !sure; } };
}
module.exports = { PATTERNS, mask, maskAll, find, learn, stream };
