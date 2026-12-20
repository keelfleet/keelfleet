// The dashboard's basics: the token, making elements, asking the server, and the status line of a teammate.
// One of the dashboard's scripts (see app.js): they share their top-level names.
// ---------- basics ----------
// Never render null/false children as text.
const _rc = Element.prototype.replaceChildren;
Element.prototype.replaceChildren = function (...k) { return _rc.apply(this, k.flat().filter((x) => x !== null && x !== undefined && x !== false)); };
const store = { drop(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* ignore */ } }, get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
// M10, S13: the access token in a link is traded for a key of this browser (so new tabs and bookmarks work), and is kept nowhere.
const AX = window.KeelfleetAccess;
let TOKEN = store.get('keelfleet-key') || ''; // what every request carries
let fromLink = AX.tokenInUrl(location.href); if (fromLink) { try { history.replaceState(null, '', AX.urlWithoutToken(location.href)); } catch { /* ignore */ } }
window.addEventListener('hashchange', () => { if (AX.tokenInUrl(location.href)) location.reload(); });
async function signIn(token) { const had = TOKEN; TOKEN = token; try { TOKEN = (await api('POST', '/api/session')).key; store.set('keelfleet-key', TOKEN); store.drop('keelfleet-token'); } catch (e) { TOKEN = had; throw e; } }
// Before anything else is asked. A link with an old token doesn't sign out a browser that has a key.
async function signInFirst() { const t = fromLink || (TOKEN ? '' : store.get('keelfleet-token') || ''); if (!t) return; try { await signIn(t); } catch (e) { if (e.status !== 401) throw e; if (!TOKEN) TOKEN = t; } fromLink = ''; }

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
};
const ago = (t) => { if (!t) return 'never'; const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : s < 86400 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };
const time = (t) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const show = (sel, on) => { $(sel).hidden = !on; };
const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', 'x-keelfleet-token': TOKEN }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `HTTP ${r.status}`), { status: r.status, data });
  return data;
}
const oops = (e) => { alert(e.message || e); };
// One submit at a time (F6): a double click or a second Enter while the first is on its way does nothing.
const busyForms = new WeakSet();
const once = (form, run) => (e) => {
  e.preventDefault(); if (busyForms.has(form)) return; busyForms.add(form);
  const b = form.querySelector('button:not([type=button])'); const was = b && b.disabled; if (b) b.disabled = true;
  Promise.resolve().then(() => run(e)).catch(oops).finally(() => { busyForms.delete(form); if (b) b.disabled = was; });
};
// Clears a field after it was sent, unless you typed on meanwhile (F7).
const clearSent = (n, sent) => { if (n.value === sent) n.value = ''; };

// ---------- status line (one per agent card; duration ticks locally, in the server's clock) ----------
function span(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)); if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60); if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60); return h < 24 ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}
const statusText = (sl) => [...sl.parts, span(Date.now() + clockSkew - sl.since)].join(' · ');
function statusLineEl(a) {
  const sl = a.statusLine; if (!sl) return null;
  const text = statusText(sl);
  return el('div', { class: `statusline ${sl.state}`, 'data-since': String(sl.since), 'data-parts': JSON.stringify(sl.parts), title: text }, text);
}
setInterval(() => {
  document.querySelectorAll('.statusline[data-since]').forEach((n) => {
    const text = statusText({ parts: JSON.parse(n.dataset.parts), since: Number(n.dataset.since) });
    if (n.textContent !== text) { n.textContent = text; n.title = text; }
  });
}, 1000);
