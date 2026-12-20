// The Crew view (Simple dashboard): the team in rows by rank (You, Captain, leads and reviewers, crew), and
// lines only for live problems: orange "waiting on", red "blocked by", each pointing at whoever holds it up.
// Hovering or focusing a card dims the rest and lights up its links; clicking it opens that agent's chat.
// The model comes from lib/crew.js; this file only draws it (createElement / textContent / SVG).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelCrewUI = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const STATE_LABEL = { working: 'Working', waiting: 'Waiting', blocked: 'Blocked', review: 'In review', idle: 'Idle' };

  // A curved path from one card's edge to another's, ending at the target's nearest edge (pure, tested).
  // obstacles: the other cards. A line that would cross one is led around it: through the gaps between the rows
  // and a free gap between the cards in between (A17).
  function edgePath(a, b, obstacles = []) {
    const direct = straightEdge(a, b);
    const others = obstacles.filter((o) => o && o !== a && o !== b);
    if (!others.some((o) => hits(direct.points, o))) return direct;
    return aroundCards(a, b, others) || direct;
  }
  // Sample points of a cubic curve, to see what it crosses.
  function curve(p0, p1, p2, p3) {
    const out = [];
    for (let i = 0; i <= 24; i++) { const t = i / 24; const m = 1 - t; const f = (k) => m * m * m * p0[k] + 3 * m * m * t * p1[k] + 3 * m * t * t * p2[k] + t * t * t * p3[k]; out.push({ x: f('x'), y: f('y') }); }
    return out;
  }
  const PAD = 5;
  const hits = (pts, o) => pts.some((p) => p.x > o.x - PAD && p.x < o.x + o.w + PAD && p.y > o.y - PAD && p.y < o.y + o.h + PAD);
  function aroundCards(a, b, others) {
    const up = b.y + b.h / 2 < a.y + a.h / 2;
    const s = { x: a.x + a.w / 2, y: up ? a.y : a.y + a.h }; const e = { x: b.x + b.w / 2, y: up ? b.y + b.h + 6 : b.y - 6 };
    const top = Math.min(s.y, e.y); const bottom = Math.max(s.y, e.y);
    const between = others.filter((o) => o.y + o.h > top && o.y < bottom);
    if (!between.length) return null;
    // The corridors: just after leaving, and just before arriving.
    const lo = Math.min(...between.map((o) => o.y)); const hi = Math.max(...between.map((o) => o.y + o.h));
    const first = up ? (s.y + hi) / 2 : (s.y + lo) / 2; const last = up ? (e.y + lo) / 2 : (e.y + hi) / 2;
    // The free x nearest to both ends: beside any card in between.
    const free = (x) => !between.some((o) => x > o.x - PAD && x < o.x + o.w + PAD);
    const tries = between.flatMap((o) => [o.x - 12, o.x + o.w + 12]).concat(s.x, e.x).filter((x) => x > 2 && free(x));
    if (!tries.length) return null;
    const x = tries.sort((p, q) => Math.abs(p - s.x) + Math.abs(p - e.x) - Math.abs(q - s.x) - Math.abs(q - e.x))[0];
    const pts = [s, { x: s.x, y: first }, { x, y: first }, { x, y: last }, { x: e.x, y: last }, e].filter((p, i, l) => !i || Math.abs(p.x - l[i - 1].x) > 0.5 || Math.abs(p.y - l[i - 1].y) > 0.5);
    return { d: rounded(pts), mid: { x, y: (first + last) / 2 }, points: dense(pts), around: true };
  }
  // A polyline with rounded corners.
  function rounded(pts) {
    let d = `M${r(pts[0].x)} ${r(pts[0].y)}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const p = pts[i]; const from = pts[i - 1]; const to = pts[i + 1];
      const cut = (q) => { const len = Math.hypot(q.x - p.x, q.y - p.y) || 1; const k = Math.min(10, len / 2) / len; return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k }; };
      const c1 = cut(from); const c2 = cut(to);
      d += ` L${r(c1.x)} ${r(c1.y)} Q${r(p.x)} ${r(p.y)} ${r(c2.x)} ${r(c2.y)}`;
    }
    const z = pts[pts.length - 1]; return `${d} L${r(z.x)} ${r(z.y)}`;
  }
  function dense(pts) {
    const out = [];
    for (let i = 1; i < pts.length; i++) for (let k = 0; k <= 12; k++) out.push({ x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * k / 12, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * k / 12 });
    return out;
  }
  function straightEdge(a, b) {
    const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 }; const bc = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const vertical = Math.abs(bc.y - ac.y) > Math.min(a.h, b.h) / 2;
    if (vertical) {
      const down = bc.y > ac.y;
      const s = { x: ac.x, y: down ? a.y + a.h : a.y }; const e = { x: bc.x, y: down ? b.y - 6 : b.y + b.h + 6 };
      const k = Math.max(30, Math.abs(e.y - s.y) / 2);
      return { d: `M${r(s.x)} ${r(s.y)} C${r(s.x)} ${r(s.y + (down ? k : -k))} ${r(e.x)} ${r(e.y + (down ? -k : k))} ${r(e.x)} ${r(e.y)}`, mid: { x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 }, points: curve(s, { x: s.x, y: s.y + (down ? k : -k) }, { x: e.x, y: e.y + (down ? -k : k) }, e) };
    }
    // Same row: an arc above the row, from one card's top to the other's.
    const s = { x: ac.x, y: a.y }; const e = { x: bc.x, y: b.y - 6 };
    const lift = Math.min(40, 18 + Math.abs(e.x - s.x) / 14); // stays inside the gap between rows
    return { d: `M${r(s.x)} ${r(s.y)} C${r(s.x)} ${r(s.y - lift)} ${r(e.x)} ${r(e.y - lift)} ${r(e.x)} ${r(e.y)}`, mid: { x: (s.x + e.x) / 2, y: Math.min(s.y, e.y) - lift * 0.75 }, points: curve(s, { x: s.x, y: s.y - lift }, { x: e.x, y: e.y - lift }, e) };
  }
  const r = (n) => Math.round(n * 10) / 10;

  function create({ onOpen = () => {}, onYou = () => {} } = {}) {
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
    const svg = doc.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'crew-edges'); svg.setAttribute('aria-hidden', 'true');
    const defs = doc.createElementNS(SVGNS, 'defs');
    for (const kind of ['wait', 'bad']) {
      const m = doc.createElementNS(SVGNS, 'marker');
      for (const [k, v] of Object.entries({ id: `crew-arrow-${kind}`, viewBox: '0 0 10 10', refX: '8', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' })) m.setAttribute(k, v);
      const p = doc.createElementNS(SVGNS, 'path'); p.setAttribute('d', 'M0 0 L10 5 L0 10 z'); p.setAttribute('class', `arrow ${kind}`);
      m.appendChild(p); defs.appendChild(m);
    }
    svg.appendChild(defs);
    const edges = doc.createElementNS(SVGNS, 'g'); svg.appendChild(edges);
    const rowsBox = h('div', { class: 'crew-rows' });
    const node = h('div', { class: 'crew-chart' }, svg, rowsBox);
    const legend = h('p', { class: 'crew-legend muted small' });
    let model = null; let focusId = null; let sig = '';
    const cards = new Map();

    function linked(id) {
      const set = new Set([id]);
      for (const l of model.links) if (l.from === id || l.to === id) { set.add(l.from); set.add(l.to); }
      return set;
    }
    function setFocus(id) {
      focusId = id;
      node.classList.toggle('focus', !!id);
      const on = id ? linked(id) : new Set();
      for (const [cid, c] of cards) c.classList.toggle('hl', on.has(cid));
      for (const p of edges.children) p.classList.toggle('hl', !!id && (p.dataset.from === id || p.dataset.to === id));
    }
    function card(id, a, n) {
      if (id === 'you') {
        const c = h('button', { type: 'button', class: `crew-card you ${n.owes ? 'waiting' : 'idle'}`, 'data-id': 'you', 'aria-label': `You. ${n.text}`, onclick: () => onYou() },
          h('div', { class: 'cc-top' }, h('span', { class: 'cc-avatar you', 'aria-hidden': 'true' }, 'You'), h('span', { class: 'cc-name' }, 'You')),
          h('div', { class: 'cc-text' }, n.owes ? 'Answer them in Needs you' : 'Nothing needs you'),
          n.owes ? h('span', { class: 'cc-owes' }, `${n.owes} waiting on you`) : null);
        return c;
      }
      const label = STATE_LABEL[n.state] || n.state;
      const captain = model.captainId === id;
      // The row already says the rank; a junior shares the Crew row, so its card says so.
      const full = `${a.roleLabel || ''}${a.level === 'junior' ? ` · ${a.levelLabel || 'Junior'}` : ''}${a.modeNow === 'chat' ? ' · chat' : ''}`;
      const role = `${SHORT_ROLE[a.roleKey] || a.roleLabel || ''}${a.level === 'junior' ? ` · ${a.levelLabel || 'Junior'}` : ''}${a.modeNow === 'chat' ? ' · chat' : ''}`;
      const { line, chip } = statusOf(n);
      return h('button', { type: 'button', class: `crew-card ${n.state}${captain ? ' captain' : ''}`, 'data-id': id, 'aria-label': `${a.name}, ${role}. ${label}: ${line}${chip ? `. ${chip.text}` : ''}. Open its chat.`, onclick: () => onOpen(a) },
        h('div', { class: 'cc-top' },
          h('span', { class: 'cc-avatar', 'aria-hidden': 'true' }, initials(a.name)),
          h('span', { class: 'cc-id' },
            h('span', { class: 'cc-name', title: a.name }, a.name),
            // The Captain's role stays on one line (its card is as tall as the others); the full text is in the tooltip.
            h('span', { class: `cc-role${captain ? ' one' : ''}`, title: full }, role)),
          h('span', { class: 'cc-side' }, a.engine ? h('span', { class: 'cc-eng', title: runsOf(a) ? `${a.engineLabel || a.engine}: ${runsOf(a)}` : a.engineLabel || a.engine }, (a.runs && a.runs.model) || engineTag(a)) : null,
            useOf(a) ? h('span', { class: 'cc-eng cc-use', title: `Used so far: ${useOf(a)}` }, useOf(a).split(' · ')[0]) : null)),
        // One line of status, its dot inside the card; the full text is in the tooltip.
        h('div', { class: 'cc-status', title: line },
          h('span', { class: `cc-dot ${n.state}`, 'aria-hidden': 'true' }),
          h('span', { class: 'cc-line' }, line)),
        chip ? h('span', { class: `chip ${chip.kind}`, title: chip.text }, chip.text) : null,
        n.owes ? h('span', { class: 'cc-owes' }, `${n.owes} waiting on ${captain ? 'the Captain' : a.name}`) : null);
    }
    function render(m, agentsById) {
      model = m;
      const next = JSON.stringify([m.rows, m.nodes, m.links.map((l) => [l.from, l.to, l.kind]), [...agentsById.values()].map((a) => [a.id, a.name, a.roleLabel, a.level, a.levelLabel, a.engine, a.engineLabel, a.modeNow, runsOf(a), useOf(a)])]);
      if (next !== sig) {
        sig = next;
        const keep = doc.activeElement && doc.activeElement.closest && doc.activeElement.closest('.crew-card');
        const keepId = keep && keep.dataset.id;
        cards.clear();
        rowsBox.replaceChildren(...m.rows.map((row) => h('div', { class: `crew-row ${row.key}` },
          h('div', { class: 'crew-row-label' }, row.label),
          h('div', { class: 'crew-row-cards' }, row.ids.map((id) => { const c = card(id, agentsById.get(id), m.nodes[id]); cards.set(id, c); return c; })))));
        for (const [id, c] of cards) {
          c.addEventListener('mouseenter', () => setFocus(id)); c.addEventListener('mouseleave', () => setFocus(null));
          c.addEventListener('focus', () => setFocus(id)); c.addEventListener('blur', () => setFocus(null));
        }
        if (keepId && cards.get(keepId)) cards.get(keepId).focus({ preventScroll: true });
        const nWait = m.links.filter((l) => l.kind === 'wait').length; const nBad = m.links.filter((l) => l.kind === 'bad').length;
        legend.textContent = nWait || nBad ? `${nBad ? `${nBad} blocked` : ''}${nBad && nWait ? ' · ' : ''}${nWait ? `${nWait} waiting` : ''}. Lines point at whoever is holding things up.` : 'Nothing is stuck: no lines.';
      }
      draw();
      if (focusId) setFocus(cards.has(focusId) ? focusId : null);
    }
    // Draw the lines from the cards' positions (after layout, and again on resize).
    function draw() {
      if (!model) return;
      const box = node.getBoundingClientRect();
      svg.setAttribute('width', String(node.scrollWidth)); svg.setAttribute('height', String(node.scrollHeight));
      svg.setAttribute('viewBox', `0 0 ${node.scrollWidth} ${node.scrollHeight}`);
      const rect = (id) => { const c = cards.get(id); if (!c) return null; const b = c.getBoundingClientRect(); return { x: b.left - box.left, y: b.top - box.top, w: b.width, h: b.height }; };
      const paths = [];
      for (const l of model.links) {
        const a = rect(l.from); const b = rect(l.to); if (!a || !b) continue;
        const { d } = edgePath(a, b, [...cards.keys()].filter((id) => id !== l.from && id !== l.to).map(rect));
        const p = doc.createElementNS(SVGNS, 'path');
        p.setAttribute('d', d); p.setAttribute('class', `edge ${l.kind}`); p.setAttribute('marker-end', `url(#crew-arrow-${l.kind})`);
        p.dataset.from = l.from; p.dataset.to = l.to;
        const t = doc.createElementNS(SVGNS, 'title'); t.textContent = l.why; p.appendChild(t);
        paths.push(p);
      }
      edges.replaceChildren(...paths);
    }
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => draw()).observe(node);
    return { node, legend, render, draw, setFocus };
  }
  // A card's one-line status and, when it is stuck, the chip that says on whom (pure, tested).
  function statusOf(n) {
    const stuck = /^(Waiting on|Blocked by) /.test(n.text || '');
    if (stuck) return { line: n.task || (n.state === 'blocked' ? 'Blocked' : 'Waiting'), chip: { kind: n.state === 'blocked' ? 'bad' : 'wait', text: n.text } };
    if (n.state === 'review') return { line: n.task ? `In review · ${n.task}` : 'In review', chip: null };
    if (n.task && !String(n.text).includes(n.task)) return { line: `${n.text} · ${n.task}`, chip: null };
    return { line: n.text || STATE_LABEL[n.state] || '', chip: null };
  }
  // Shorter role names where the full one crowds a card.
  const SHORT_ROLE = { manager: 'Eng. manager', product: 'Product mgr.' };
  const ENGINE_TAG = { claude: 'claude', codex: 'codex', gemini: 'gemini', opencode: 'opencode', custom: 'custom' };
  const USE = typeof module === 'object' && module.exports ? require('./usage') : self.KeelfleetUsage;
  const useOf = (a) => (a.usage ? USE.text(a.usage, { short: true }) : '');
  const runsOf = (a) => { const r = a.runs || {}; return [r.model, r.effort ? `${r.effort} effort` : ''].filter(Boolean).join(', '); };
  const engineTag = (a) => ENGINE_TAG[a.engine] || String(a.engine || '').toLowerCase().slice(0, 10);
  const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  return { create, edgePath, statusOf, SHORT_ROLE };
}));
