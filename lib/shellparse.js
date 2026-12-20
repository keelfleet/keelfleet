// A small shell parser (POSIX sh, plus the bash/zsh syntax agents use), for judging a command before it runs.
// It reads the command the way a shell does: quotes, escapes, operators, redirects, heredocs, substitutions and
// compound commands. It never runs or expands anything. It fails closed: syntax it doesn't know is an error, and
// the caller treats a command it can't read as risky.
//
// parse(text) → { ok, error, commands, features, loops }
//   loops: every "for NAME in a b c": { name, words }. A redirect that opens a heredoc carries its text (body, literal)
//   commands: every simple command, those inside $( ), ( ), { } and loops included:
//     { words: [word], assigns: [{ name, value: word }], redirects: [{ op, fd, target: word }],
//       heredoc: bool, piped: bool (reads from a pipe), before/after: the operator around it, depth }
//   word: { text, parts, quoted, expands, glob, brace, tilde, vars: [names] }
//     text: its value with the quotes removed. expands: it holds $x, $( ) or ` `, so the real value isn't known.
//   features: Set of 'substitution' | 'heredoc' | 'redirect' | 'background' | 'subshell' | 'compound' | 'loop' | 'while' | 'function'

const OPERATORS = ['&&', '||', ';;', '|&', ';', '|', '&', '(', ')', '\n'];
const REDIRECTS = ['&>>', '<<<', '<<-', '&>', '<<', '>>', '<&', '>&', '<>', '>|', '<', '>'];
// Words that start or join compound commands, when they stand where a command would.
const SKIP_WORDS = new Set(['if', 'then', 'elif', 'else', 'fi', 'while', 'until', 'do', 'done', '{', '}', '!', 'time']);

class ShellError extends Error {}

function tokenize(src) {
  const tokens = []; let i = 0; const n = src.length;
  const subs = []; // the insides of $( ), ` ` and <( ), parsed on their own
  const pendingHeredocs = [];
  const features = new Set();

  // The end of a $( … ) or ( … ) that starts after `from`, honouring quotes inside it.
  function closing(from) {
    let depth = 1; let j = from; const docs = []; // heredocs opened on this line: their text isn't shell, so its quotes don't count (G13)
    while (j < n) {
      const c = src[j];
      if (c === '\\') { j += 2; continue; }
      if (c === '<' && src.startsWith('<<<', j)) { j += 3; continue; }
      if (c === '<' && src[j + 1] === '<') {
        const m = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n$`\\]*)"|\\?([A-Za-z_][\w.+-]*))(?=[\s;|&)<>]|$)/.exec(src.slice(j, j + 300));
        if (m) { docs.push({ dash: !!m[1], word: m[2] ?? m[3] ?? m[4] }); j += m[0].length; continue; }
        j += 2; continue;
      }
      if (c === '\n' && docs.length) {
        j++;
        for (const d of docs.splice(0)) for (let closed = false; !closed;) {
          if (j >= n) throw new ShellError('a heredoc is not closed');
          let e = src.indexOf('\n', j); if (e < 0) e = n; const line = src.slice(j, e); j = Math.min(n, e + 1);
          closed = (d.dash ? line.replace(/^\t+/, '') : line) === d.word;
        }
        continue;
      }
      if (c === "'") { const e = src.indexOf("'", j + 1); if (e < 0) throw new ShellError('a quote is not closed'); j = e + 1; continue; }
      if (c === '"') { j = endDouble(j + 1) + 1; continue; }
      if (c === '(') depth++;
      if (c === ')') { depth--; if (!depth) return j; }
      j++;
    }
    throw new ShellError('a ( is not closed');
  }
  function endDouble(from) {
    let j = from;
    while (j < n) {
      if (src[j] === '\\') { j += 2; continue; }
      if (src[j] === '"') return j;
      if (src[j] === '$' && src[j + 1] === '(') { j = closing(j + 2) + 1; continue; }
      if (src[j] === '`') { j = endTick(j + 1) + 1; continue; }
      j++;
    }
    throw new ShellError('a " is not closed');
  }
  function endTick(from) {
    let j = from;
    while (j < n) { if (src[j] === '\\') { j += 2; continue; } if (src[j] === '`') return j; j++; }
    throw new ShellError('a ` is not closed');
  }
  // $name, ${…}, $( … ), $(( … )), $?, $1 …: returns where it ends.
  function expansion(at, w) {
    const c = src[at + 1];
    if (c === '(') { const e = closing(at + 2); subs.push(src.slice(at + 2, e)); features.add('substitution'); w.expands = true; w.vars.push('('); return e + 1; }
    if (c === '{') {
      let j = at + 2; let d = 1;
      while (j < n && d) { if (src[j] === '\\') j++; else if (src[j] === '{') d++; else if (src[j] === '}') d--; j++; }
      if (d) throw new ShellError('a ${ is not closed');
      const body = src.slice(at + 2, j - 1);
      if (/\$\(|`/.test(body)) { features.add('substitution'); subs.push(body.replace(/^[^$`]*/, 'echo ')); }
      w.expands = true; w.vars.push(/^\w+$/.test(body) ? body : '{');
      w.text += `\${${body}}`; return j;
    }
    const m = /^\$(\w+|[?$!#*@-])/.exec(src.slice(at, at + 200));
    if (!m) { w.text += '$'; return at + 1; }
    if (m[1] === '?' || m[1] === '#') { w.text += '0'; return at + 2; } // an exit status or a count: always a number
    w.expands = true; w.vars.push(m[1]); w.text += m[0];
    return at + m[0].length;
  }
  function readWord() {
    const w = { type: 'word', text: '', quoted: false, expands: false, glob: false, brace: false, tilde: false, vars: [], bare: '' };
    const start = i;
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        if (i + 1 >= n) throw new ShellError('it ends with a backslash');
        if (src[i + 1] === '\n') { i += 2; continue; }
        w.text += src[i + 1]; w.quoted = true; i += 2; continue;
      }
      if (c === "'") { const e = src.indexOf("'", i + 1); if (e < 0) throw new ShellError("a ' is not closed"); w.text += src.slice(i + 1, e); w.quoted = true; i = e + 1; continue; }
      if (c === '"') {
        const e = endDouble(i + 1); let j = i + 1; w.quoted = true;
        while (j < e) {
          if (src[j] === '\\') { if ('"\\$`\n'.includes(src[j + 1])) { if (src[j + 1] !== '\n') w.text += src[j + 1]; } else w.text += src[j] + src[j + 1]; j += 2; continue; }
          if (src[j] === '`') { const t = endTick(j + 1); subs.push(src.slice(j + 1, t)); features.add('substitution'); w.expands = true; w.vars.push('('); j = t + 1; continue; }
          if (src[j] === '$') { j = expansion(j, w); continue; }
          w.text += src[j++];
        }
        i = e + 1; continue;
      }
      if (c === '$') {
        if (src[i + 1] === "'") { // $'…': escapes are decoded by the shell, so its value isn't known here
          let j = i + 2; while (j < n && src[j] !== "'") j += src[j] === '\\' ? 2 : 1;
          if (j >= n) throw new ShellError("a $' is not closed");
          w.text += src.slice(i + 2, j); w.quoted = true; w.expands = true; w.vars.push("'"); i = j + 1; continue;
        }
        if (src[i + 1] === '"') { i++; continue; }
        i = expansion(i, w); continue;
      }
      if (c === '`') { const e = endTick(i + 1); subs.push(src.slice(i + 1, e)); features.add('substitution'); w.expands = true; w.vars.push('('); i = e + 1; continue; }
      if (/[\s;|&<>()]/.test(c)) break;
      if (c === '*' || c === '?' || c === '[') w.glob = true;
      if (c === '{' && /^\{[^\s}]*(,|\.\.)[^\s}]*\}/.test(src.slice(i, i + 500))) w.brace = true;
      if (c === '~' && i === start) w.tilde = true;
      w.bare += c; w.text += c; i++;
    }
    return w;
  }

  while (i < n) {
    const c = src[i];
    if (c === '\\' && src[i + 1] === '\n') { i += 2; continue; }
    if (c === '\n') {
      tokens.push({ type: 'op', op: '\n' }); i++;
      while (pendingHeredocs.length) {
        const h = pendingHeredocs.shift(); let closed = false;
        while (i < n) {
          let e = src.indexOf('\n', i); if (e < 0) e = n;
          const line = src.slice(i, e); i = Math.min(n, e + 1);
          if ((h.dash ? line.replace(/^\t+/, '') : line) === h.word) { closed = true; break; }
          h.body.push(line);
        }
        Object.assign(h.token, { body: h.body.map((l) => (h.dash ? l.replace(/^\t+/, '') : l)).join('\n'), literal: h.quoted });
        if (!closed) throw new ShellError('a heredoc is not closed');
        // An unquoted heredoc still runs the substitutions in its body.
        if (!h.quoted && /\$\(|`/.test(h.body.join('\n'))) { features.add('substitution'); subs.push(...inlineSubs(h.body.join('\n'))); }
      }
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '#') { const e = src.indexOf('\n', i); i = e < 0 ? n : e; continue; }
    if ((c === '<' || c === '>') && src[i + 1] === '(') { const e = closing(i + 2); subs.push(src.slice(i + 2, e)); features.add('substitution'); tokens.push({ type: 'word', text: '<( )', expands: true, quoted: false, glob: false, brace: false, tilde: false, vars: ['('], bare: '' }); i = e + 1; continue; }
    const fd = /^(\d+)(?=[<>])/.exec(src.slice(i, i + 8));
    const at = fd ? i + fd[1].length : i;
    const redir = REDIRECTS.find((o) => src.startsWith(o, at));
    if (redir) {
      i = at + redir.length;
      while (i < n && /[ \t]/.test(src[i])) i++;
      if (i >= n || /[\n;|()]/.test(src[i])) throw new ShellError('a redirect has no target');
      const target = src[i] === '&' ? (() => { throw new ShellError('a redirect has no target'); })() : readWord();
      const token = { type: 'redirect', op: redir, fd: fd ? fd[1] : null, target };
      tokens.push(token);
      features.add(redir.startsWith('<<') ? 'heredoc' : 'redirect');
      if (redir === '<<' || redir === '<<-') pendingHeredocs.push({ word: target.text, quoted: target.quoted, dash: redir === '<<-', body: [], token });
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op) { tokens.push({ type: 'op', op }); i += op.length; continue; }
    const before = i; const w = readWord();
    if (i === before) throw new ShellError(`unexpected "${src[i]}"`);
    tokens.push(w);
  }
  if (pendingHeredocs.length) throw new ShellError('a heredoc is not closed');
  return { tokens, subs, features };
}
// The substitutions inside a heredoc body.
function inlineSubs(body) {
  const { subs } = tokenize(`"${body.replace(/"/g, '\\"')}"`);
  return subs;
}

function parse(text, depth = 0) {
  const src = String(text == null ? '' : text);
  const out = { ok: true, error: null, commands: [], features: new Set(), loops: [] };
  if (depth > 8) return { ...out, ok: false, error: 'it is nested too deeply' };
  if (src.includes('\0')) return { ...out, ok: false, error: 'it contains a null character' };
  let t;
  try { t = tokenize(src); } catch (e) { if (!(e instanceof ShellError)) throw e; return { ...out, ok: false, error: e.message }; }
  for (const f of t.features) out.features.add(f);
  const fail = (why) => ({ ...out, ok: false, error: why });
  const fresh = (before) => ({ words: [], assigns: [], redirects: [], heredoc: false, piped: before === '|' || before === '|&', before, after: null, depth, plain: !['compound', 'subshell', 'function', 'loop', 'background'].some((f) => out.features.has(f)) });
  let cur = fresh(null); let skipFor = false; let list = null; let inCase = 0; let parens = 0;
  const end = (op) => {
    if (cur.words.length || cur.assigns.length || cur.redirects.length) { cur.after = op; out.commands.push(cur); }
    cur = fresh(op); skipFor = false; list = null;
  };
  for (let k = 0; k < t.tokens.length; k++) {
    const x = t.tokens[k];
    if (x.type === 'op') {
      if (x.op === '(') {
        if (cur.words.length === 1 && t.tokens[k + 1] && t.tokens[k + 1].op === ')') { out.features.add('function'); cur = fresh(null); k++; continue; } // name() { … }
        if (cur.words.length || cur.assigns.length) return fail('it has an unexpected (');
        parens++; out.features.add('subshell'); cur = fresh(cur.before); continue;
      }
      if (x.op === ')') {
        if (inCase && !parens) { cur = fresh(null); continue; } // a case pattern
        if (!parens) return fail('it has an unexpected )');
        parens--; end(')'); continue;
      }
      if (x.op === '&') out.features.add('background');
      end(x.op); continue;
    }
    if (x.type === 'redirect') { cur.redirects.push(x); if (x.op.startsWith('<<')) cur.heredoc = true; continue; }
    if (skipFor) { // the list of a for loop: values, not a command
      if (list) { if (!list.name) list.name = x.text; else if (!list.open) { list.open = x.text === 'in'; if (!list.open) list.bad = true; } else list.words.push(x); }
      continue;
    }
    if (!cur.words.length && !x.quoted && !x.expands) {
      if (x.text === 'for' || x.text === 'select') { out.features.add('compound'); out.features.add('loop'); skipFor = true; list = { name: '', open: false, words: [] }; out.loops.push(list); continue; }
      if (x.text === 'case') { out.features.add('compound'); inCase++; skipFor = true; continue; }
      if (x.text === 'esac') { inCase = Math.max(0, inCase - 1); continue; }
      if (x.text === 'function') { out.features.add('function'); skipFor = true; continue; }
      if (x.text === '-p' && cur.timed) continue; // time -p
      if (SKIP_WORDS.has(x.text)) { if (x.text === 'time') cur.timed = true; else out.features.add('compound'); if (x.text === 'while' || x.text === 'until') { out.features.add('loop'); out.features.add('while'); } continue; }
    }
    const asg = !cur.words.length && /^([A-Za-z_]\w*)\+?=/.exec(x.bare);
    if (asg) { cur.assigns.push({ name: asg[1], value: { ...x, text: x.text.slice(x.text.indexOf('=') + 1) } }); continue; }
    cur.words.push(x);
  }
  if (parens) return fail('a ( is not closed');
  end(null);
  for (const s of t.subs) {
    const r = parse(s, depth + 1);
    if (!r.ok) return { ...out, ok: false, error: r.error };
    for (const f of r.features) out.features.add(f);
    out.commands.push(...r.commands); out.loops.push(...r.loops);
  }
  return out;
}

module.exports = { parse };
