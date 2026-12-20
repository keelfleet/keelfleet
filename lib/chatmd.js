// Safe Markdown for agent messages in the Chat view. Agent text is untrusted: it is parsed into a small tree
// and turned into DOM nodes with textContent only (never parsed as HTML), and links are kept only for http(s) URLs.
// Supports paragraphs, headings, fenced code, lists, quotes, inline code, bold, italics and links.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelChatMd = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const safeUrl = (u) => {
    const s = String(u || '').trim();
    if (!/^https?:\/\//i.test(s)) return null;
    try { const x = new URL(s); return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : null; } catch { return null; }
  };

  // Inline: returns a list of { t: 'text'|'code'|'b'|'i'|'a', v, href?, c? (children) }.
  function inline(text, deep = 0) {
    if (deep > 10) return [{ t: 'text', v: String(text || '') }];
    const out = [];
    const s = String(text || '');
    if (s.length > 50000) return [{ t: 'text', v: s }];
    // Order matters: code spans first, so nothing inside them is parsed.
    const re = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*([^*]+?)\*\*|__([^_]+?)__|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])|\[([^[\]\n]{1,500})\]\(([^)\s]{1,2000})\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
    let last = 0; let m;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push({ t: 'text', v: s.slice(last, m.index) });
      if (m[1]) out.push({ t: 'code', v: m[2].replace(/^ (.*) $/, '$1') });
      else if (m[3] || m[4]) out.push({ t: 'b', c: inline(m[3] || m[4], deep + 1) });
      else if (m[5] || m[6]) out.push({ t: 'i', c: inline(m[5] || m[6], deep + 1) });
      else if (m[7]) {
        const href = safeUrl(m[8]);
        out.push(href ? { t: 'a', href, c: inline(m[7], deep + 1) } : { t: 'text', v: m[0] });
      } else if (m[9]) { const href = safeUrl(m[9]); out.push(href ? { t: 'a', href, c: [{ t: 'text', v: m[9] }] } : { t: 'text', v: m[9] }); }
      last = re.lastIndex;
    }
    if (last < s.length) out.push({ t: 'text', v: s.slice(last) });
    return out;
  }

  // "Title ##" → "Title", without a pattern that gets slow on long runs of spaces (W8).
  function bareHeading(t) { const s = t.trimEnd(); let k = s.length; while (k && s[k - 1] === '#') k--; return k < s.length && /\s/.test(s[k - 1] || '') ? s.slice(0, k).trimEnd() : s; }

  // Blocks: { t: 'p'|'h'|'code'|'ul'|'ol'|'quote'|'hr', ... }.
  const MAX_DEPTH = 20; // quotes in quotes (W7): deeper ones are shown as text
  function parse(md, depth = 0) {
    const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*(```+|~~~+)\s*([\w+-]*)\s*$/.exec(line);
      if (fence) {
        const body = []; i++;
        while (i < lines.length && !new RegExp(`^\\s*${fence[1][0] === '`' ? '`' : '~'}{${fence[1].length},}\\s*$`).test(lines[i])) body.push(lines[i++]);
        i++; // the closing fence (or the end)
        blocks.push({ t: 'code', lang: fence[2] || '', v: body.join('\n') });
        continue;
      }
      if (!line.trim()) { i++; continue; }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) { blocks.push({ t: 'h', level: h[1].length, c: inline(bareHeading(h[2])) }); i++; continue; }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { blocks.push({ t: 'hr' }); i++; continue; }
      if (depth < MAX_DEPTH && /^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
        blocks.push({ t: 'quote', c: parse(body.join('\n'), depth + 1) });
        continue;
      }
      const item = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
      if (item.test(line)) {
        const ordered = /\d/.test(item.exec(line)[2]);
        const items = [];
        while (i < lines.length && item.test(lines[i]) && /\d/.test(item.exec(lines[i])[2]) === ordered) {
          const parts = [item.exec(lines[i])[3]]; i++;
          while (i < lines.length && lines[i].trim() && !item.test(lines[i]) && /^\s{2,}/.test(lines[i])) parts.push(lines[i++].trim());
          items.push(inline(parts.join(' ')));
        }
        const startAt = ordered ? Number(/\d+/.exec(line)[0]) : 1;
        blocks.push({ t: ordered ? 'ol' : 'ul', start: startAt, items });
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && (!para.length || !(depth < MAX_DEPTH ? /^\s*(```|~~~|#{1,6}\s|>)/ : /^\s*(```|~~~|#{1,6}\s)/).test(lines[i])) && !(para.length && item.test(lines[i]))) para.push(lines[i++]);
      blocks.push({ t: 'p', c: inline(para.join('\n')) });
    }
    return blocks;
  }

  // DOM from the tree: createElement and textContent only.
  function toDom(blocks, doc) {
    const d = doc || document;
    const frag = d.createDocumentFragment();
    const inl = (parent, list) => {
      for (const n of list) {
        if (n.t === 'text') {
          const parts = n.v.split('\n');
          parts.forEach((p, k) => { if (k) parent.appendChild(d.createElement('br')); if (p) parent.appendChild(d.createTextNode(p)); });
        } else if (n.t === 'code') { const c = d.createElement('code'); c.textContent = n.v; parent.appendChild(c); }
        else if (n.t === 'b' || n.t === 'i') { const e = d.createElement(n.t === 'b' ? 'strong' : 'em'); inl(e, n.c); parent.appendChild(e); }
        else if (n.t === 'a') {
          const a = d.createElement('a'); a.setAttribute('href', n.href); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer');
          inl(a, n.c); parent.appendChild(a);
        }
      }
    };
    for (const b of blocks) {
      let e;
      if (b.t === 'p') { e = d.createElement('p'); inl(e, b.c); }
      else if (b.t === 'h') { e = d.createElement(`h${Math.min(6, b.level + 2)}`); inl(e, b.c); }
      else if (b.t === 'code') {
        e = d.createElement('pre'); const c = d.createElement('code'); c.textContent = b.v;
        if (b.lang) e.setAttribute('data-lang', b.lang);
        e.appendChild(c);
      } else if (b.t === 'ul' || b.t === 'ol') {
        e = d.createElement(b.t); if (b.t === 'ol' && b.start !== 1) e.setAttribute('start', String(b.start));
        for (const it of b.items) { const li = d.createElement('li'); inl(li, it); e.appendChild(li); }
      } else if (b.t === 'quote') { e = d.createElement('blockquote'); e.appendChild(toDom(b.c, d)); }
      else if (b.t === 'hr') e = d.createElement('hr');
      if (e) frag.appendChild(e);
    }
    return frag;
  }
  // Whatever an agent writes, the page goes on: text that can't be shown as Markdown is shown as it is.
  const render = (md, doc) => { try { return toDom(parse(md), doc); } catch { const f = (doc || document).createDocumentFragment(); f.appendChild((doc || document).createTextNode(String(md || ''))); return f; } };
  return { parse, inline, toDom, render, safeUrl };
}));
