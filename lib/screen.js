// Reads what an agent's terminal is actually showing (via a headless terminal) and
// recognises blocking screens: permission prompts, folder-trust screens, MCP prompts, login errors.

const { Terminal } = require('@xterm/headless');
const { SerializeAddon } = require('@xterm/addon-serialize');

function makeScreen(cols, rows, scrollback = 2000) {
  const t = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  t._ser = new SerializeAddon(); t.loadAddon(t._ser);
  return t;
}
// An exact copy of what the terminal shows (plus recent history), safe to replay at any size.
function serialize(t, lines = 1500) { try { return t._ser.serialize({ scrollback: lines }); } catch { return ''; } }

function screenText(t) {
  const b = t.buffer.active; const lines = [];
  const start = Math.max(0, b.baseY);
  for (let i = start; i < start + t.rows; i++) { const l = b.getLine(i); lines.push(l ? l.translateToString(true) : ''); }
  return lines.join('\n');
}

const LOGIN = /Please run \/login|OAuth (?:access )?token (?:is )?(?:invalid|expired)|Not logged in|Invalid API key|run `?codex login`?|Login required|authentication (?:failed|required)/i;
const BLOCK_HINT = /Esc to cancel|esc to cancel|Enter to confirm|enter to (?:continue|confirm|select)|Action Required|Do you want|Do you trust|trust (?:this|the files)|Allow|approve|proceed\?/i;
const OPTION = /^\s*(?:[❯›>▶●○]\s*)?(\d)[.)]\s+(.{2,140}?)\s*$/;

// Returns { kind: 'prompt'|'login', question, options:[{n,label}] } or null.
// M12: a numbered prompt counts only when it is the CLI's own: options numbered 1, 2, 3… with a "Do you want /
// Esc to cancel" hint next to them, at the bottom of the screen, and the CLI's ready line (ready: its regex) not
// shown below them. Text an agent's command prints, followed by the CLI's input box, is not a prompt.
const MAX_LINES_AFTER = 6;
function detectBlock(text, { ready } = {}) {
  const lines = text.split('\n'); while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const tail = lines.slice(-28);
  const joined = tail.join('\n');
  const opts = []; let firstIdx = -1; let goesOn = true;
  tail.forEach((line, i) => {
    const m = line.match(OPTION);
    if (m) { goesOn = true; if (firstIdx < 0) firstIdx = i; if (!opts.some((o) => o.n === m[1])) opts.push({ n: m[1], label: m[2].replace(/\s+/g, ' ').trim() }); }
    // The rest of an option that is longer than one line (N10: the end of it can say how long it lasts): until the next option, and after the
    // last one while the lines go on below its words.
    else if (opts.length && line.trim() && (tail.slice(i + 1).some((l) => OPTION.test(l)) || (goesOn && !BLOCK_HINT.test(line) && /^[\s│┃]{3,}\S/.test(line)))) { const o = opts[opts.length - 1]; o.label = `${o.label} ${line.replace(/[│┃╭╮╰╯─━]/g, ' ').replace(/\s+/g, ' ').trim()}`.slice(0, 300).trim(); } else goesOn = false;
  });
  const lastOpt = opts.length ? Math.max(...tail.map((l, i) => (OPTION.test(l) ? i : -1))) : -1;
  const after = lastOpt >= 0 ? tail.slice(lastOpt + 1).filter((l) => l.trim()) : [];
  const numbered = opts.length >= 2 && opts.every((o, i) => o.n === String(i + 1));
  const near = firstIdx >= 0 ? tail.slice(Math.max(0, firstIdx - 8)).join('\n') : '';
  const underInput = ready && after.some((l) => ready.test(l));
  if (numbered && BLOCK_HINT.test(near) && after.length <= MAX_LINES_AFTER && !underInput) {
    const above = tail.slice(Math.max(0, firstIdx - 8), firstIdx).map((l) => l.replace(/[│┃╭╮╰╯─━]/g, ' ').trim()).filter(Boolean);
    let cut = false; let question = ([...above].reverse().find((l) => /\?|trust|allow|proceed|MCP|permission|Do you/i.test(l)) || above[0] || 'Permission needed');
    // Generic questions ("Do you want to proceed?") say nothing on their own: attach the command shown above them.
    if (/^(Do you want to proceed\?|Proceed\?|Allow\?)$/i.test(question.trim())) {
      const wide = tail.slice(Math.max(0, firstIdx - 22), firstIdx).map((l) => l.replace(/^[\s│┃]+|[\s│┃]+$/g, '').trim()).filter((l) => l && !/^[╌─━-]+$/.test(l) && !/Do you want to proceed/i.test(l));
      const cmd = wide.slice(-10).join(' ⏎ ');
      if (cmd) question = `${question} Command: ${cmd}`;
      if (wide.length > 10) cut = true;
    }
    if (question.length > 700) cut = true;
    question = question.slice(0, 700);
    return { kind: 'prompt', question, options: opts.slice(0, 6), ...(cut ? { cut } : {}) }; // cut: the screen held more than this
  }
  // Menus without numbers (e.g. Claude's "Adding a new directory" screen): a ❯ cursor plus a confirm hint.
  if (/enter to confirm|esc to (?:exit|cancel)|↑\/↓|arrow keys/i.test(joined)) {
    let ci = -1;
    for (let i = tail.length - 1; i >= 0; i--) if (/^\s*[❯›]\s*\S/.test(tail[i]) && !OPTION.test(tail[i])) { ci = i; break; }
    if (ci >= 0) {
      const isOpt = (l) => l.trim() && l.trim().length < 100 && !/enter to confirm|esc to|─/i.test(l);
      let a = ci, b = ci;
      while (a > 0 && isOpt(tail[a - 1]) && /^\s{1,6}\S/.test(tail[a - 1])) a--;
      while (b < tail.length - 1 && isOpt(tail[b + 1]) && /^\s{1,6}\S/.test(tail[b + 1])) b++;
      const options = tail.slice(a, b + 1).map((l, i) => ({ n: String(i + 1), label: l.replace(/^\s*[❯›]?\s*/, '').replace(/\s+/g, ' ').trim(), selected: a + i === ci }));
      if (options.length >= 2) {
        const above = tail.slice(Math.max(0, a - 12), a).map((l) => l.replace(/[│┃╭╮╰╯─━]/g, ' ').trim()).filter(Boolean);
        const qline = above.find((l) => /\?/.test(l)) || above.find((l) => /trust|allow|directory|permission|Do you/i.test(l)) || above[0] || 'Choice needed';
        const ctx = above.find((l) => /^\//.test(l));
        return { kind: 'prompt', nav: true, question: `${qline}${ctx ? ` (${ctx})` : ''}`.slice(0, 300), options };
      }
    }
  }
  if (LOGIN.test(joined)) {
    const line = tail.find((l) => LOGIN.test(l)) || 'Sign-in needed';
    return { kind: 'login', question: line.replace(/\s+/g, ' ').trim().slice(0, 200), options: [] };
  }
  return null;
}

// Same request from different agents should group into one approval: strip agent-specific paths.
function groupKey(engine, block) {
  const norm = (s) => s.replace(/\.keelfleet\/worktrees\/[^/\s]+/g, '.keelfleet/worktrees/*').replace(/\s+/g, ' ').toLowerCase();
  return `${engine}|${norm(block.question)}|${block.options.map((o) => norm(o.label)).join('|')}`;
}

function lastLines(text, n = 3) {
  return text.split('\n').map((l) => l.trim()).filter((l) => l.length > 1 && !/^[─━═│┃╭╮╰╯\-_=|>+ ]+$/.test(l)).slice(-n).join('\n').slice(-260);
}

// Something that looks like it waits for a key (a hint such as "Esc to cancel" near the bottom) that detectBlock
// didn't recognise: the server warns once, so a CLI's new wording doesn't fail silently (M12).
function looksBlocked(text) {
  const lines = text.split('\n').filter((l) => l.trim()).slice(-8).join('\n');
  return /Esc to cancel|Enter to confirm|Do you want|Do you trust|\(y\/n\)|\[y\/N\]|press enter/i.test(lines);
}

// N10: an approver may give an answer that counts once. Any other one lasts inside that CLI, or may: only you give those. So this knows
// the words of a yes for once, not those of a lasting one. One for this session only is all right when the CLI offers no other yes.
const ONCE = /^(?:(?:yes|allow|approve|accept|proceed|continue|confirm|run|ok|okay|just|it|this|the|command|once|one|time|only|now|please)\b[\s,.]*)+(?:\((?:y|enter|return|esc|once)\))?$/i; const TRUST = /^yes, i trust this folder$/i; // the question about the folder, which is the agent's own
const NO = /^(?:(?:no|deny|reject|cancel|decline|abort)\b|(?:(?:don.?t|do not) (?:allow|trust|run|proceed|approve)|exit|quit|skip)$)/i;
const SESSION = /^yes, allow (?:reading|editing|access|edits)\b.* (?:during|for) this session(?: \([^)]*\))?$/i; const ALL = /\b(?:all|any|everything|every|bypass|always|ask)\b/i;
const lasting = (label, options = []) => { const l = String(label).trim(); return !ONCE.test(l) && !TRUST.test(l) && !NO.test(l) && !(SESSION.test(l) && !ALL.test(l) && options.every((o) => o.label === label || NO.test(String(o.label).trim()))); };
module.exports = { lasting, serialize, makeScreen, screenText, detectBlock, looksBlocked, groupKey, lastLines, LOGIN };
