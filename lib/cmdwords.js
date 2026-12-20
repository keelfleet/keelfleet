// Small facts about command lines that the risk check (lib/cmdrisk.js) and the deny list (lib/denylist.js) share:
// which options take a value, where a wrapper's own command starts, and which argument is code or a search pattern.
// All work on a command's words as plain text. Pure.

// Wrappers run the rest of their arguments as a command. These options of theirs take a value of their own.
const WRAP_VALUE = {
  env: /^(-u|--unset|-C|--chdir)$/, timeout: /^(-s|--signal|-k|--kill-after)$/, nice: /^(-n|--adjustment)$/, stdbuf: /^(-[ioe]|--(input|output|error))$/,
  xargs: /^(-[nIPLsdEaJRS]|--(max-args|max-procs|max-lines|max-chars|delimiter|arg-file|replace))$/, caffeinate: /^-[tw]$/, exec: /^-a$/, time: /^(-[fo]|--(format|output))$/, sudo: /^(-[ugCDhpRrTtU]|--(user|group|host|prompt|chdir))$/, doas: /^-[uC]$/,
};
WRAP_VALUE.gtimeout = WRAP_VALUE.timeout;
// texts: the words, the wrapper first. Returns where the command it runs starts (the length when there is none).
function wrapped(name, texts) {
  const value = WRAP_VALUE[name]; let k = 1; let time = /^g?timeout$/.test(name);
  while (k < texts.length) {
    const t = texts[k];
    if (t === '--') { k++; break; }
    if (value && value.test(t)) { k += 2; continue; }
    if (t.startsWith('-') || /^[A-Za-z_]\w*=/.test(t)) { k++; continue; }
    if (time && /^[\d.]+[smhd]?$/.test(t)) { time = false; k++; continue; }
    break;
  }
  return Math.min(k, texts.length);
}

// Code written into the command: python -c '…', sh -ec '…', perl -ne'…', node --eval=…. Returns { at, code } or null.
// Only options in front of the script's name count: what follows belongs to the script.
const KINDS = [
  [/^(sh|bash|zsh|dash|ksh|fish)$/, /^-[A-Za-z]*c[A-Za-z]*$/, null, /^[-+][A-Za-z]*[oO]$|^--(rcfile|init-file)$/],
  [/^(python[\d.]*|pypy\d*)$/, /^-[A-Za-z]*c$/, /^-[bBdEiIOqsSuvxP]*c(.+)$/s, /^-[WXQ]$/],
  [/^(node|nodejs|tsx|ts-node|bun)$/, /^(-e|-p|-pe|-ep|--eval|--print)$/, /^--(?:eval|print)=(.*)$/s, /^(-r|--require|--import|--loader|-C|--conditions)$/],
  [/^(perl|ruby)$/, /^-[A-Za-z0-9]*[eE]$/, /^-[A-DF-Za-df-z0-9]*[eE](.+)$/s, /^-[CI]$/],
  [/^php$/, /^-[rBRE]$/, /^-[rBRE](.+)$/s, /^-[dcz]$/],
  [/^(lua|osascript|Rscript)$/, /^-e$/, /^-e(.+)$/s, /^-l$/],
];
function inlineCode(name, texts) {
  if (name === 'deno') return texts[0] === 'eval' ? { at: 0, code: texts.slice(1).find((x) => !x.startsWith('-')) || '' } : null;
  const kind = KINDS.find(([re]) => re.test(name)); if (!kind) return null;
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i]; if (!/^[-+]./.test(t) || t === '--') return null;
    if (kind[1].test(t)) return { at: i, code: texts[i + 1] === undefined ? '' : texts[i + 1] };
    const m = kind[2] && kind[2].exec(t); if (m) return { at: i, code: m[1] };
    if (/^python|^pypy/.test(name) && /^-[A-Za-z]*m/.test(t)) return null; // -m runs a module; the rest is its own
    if (kind[3].test(t)) i++;
  }
  return null;
}

// Which argument of a search is its pattern, not a file: its place, or -1 when there is none among them (-e x, rg --files).
const SEARCH_VALUE = { rg: /^(-[ABCmgtTjdMrE]|--(after-context|before-context|context|max-count|glob|iglob|type|type-not|threads|max-depth|max-columns|replace|encoding|sort|sortr|color|colors|max-filesize|engine|type-add|path-separator|context-separator))$/, grep: /^(-[ABCmdD]|--(after-context|before-context|context|max-count|include|exclude|exclude-dir|color|label|binary-files|devices|directories))$/ };
function patternAt(name, texts) {
  if (name === 'rg' && texts.some((x) => /^--(files|type-list)$/.test(x))) return -1;
  if (texts.some((x) => /^(-e|-f|--regexp|--file)(=|$)/.test(x) || (/grep$/.test(name) && /^-[A-Za-z]*[ef]$/.test(x)))) return -1;
  const value = /grep$/.test(name) ? SEARCH_VALUE.grep : SEARCH_VALUE.rg;
  for (let i = 0; i < texts.length; i++) {
    if (texts[i] === '--') return i + 1 < texts.length ? i + 1 : -1;
    if (value.test(texts[i])) { i++; continue; }
    if (!texts[i].startsWith('-')) return i;
  }
  return -1;
}

// a{b,c}d → abd, acd. null when it makes more than max words: then nobody can say what the command names.
function expandBraces(text, max = 200) {
  let list = [text]; const done = [];
  while (list.length) {
    const next = [];
    for (const t of list) { const m = /^([\s\S]*?)\{([^{}]*)\}([\s\S]*)$/.exec(t); if (!m) { done.push(t); continue; } for (const x of m[2].split(',')) next.push(m[1] + x + m[3]); if (next.length + done.length > max) return null; }
    if (next.length + done.length > max) return null;
    list = next;
  }
  return done;
}
// G2: does this command read everything below the folders it names? A file nobody named, such as .env, is then read too.
const starts = (x, ...full) => x.startsWith('--') && full.some((f) => f.startsWith(x.split('=')[0]) && x.split('=')[0].length > 4); // git and GNU tools take shortened options
function readsBelow(name, texts) {
  const short = (letters) => texts.some((x) => new RegExp(`^-[A-Za-z0-9]*[${letters}]`).test(x));
  if (/^[ef]?grep$/.test(name)) return short('rR') || texts.some((x, i) => starts(x, '--recursive', '--dereference-recursive') || /^(-[A-Za-z]*d|--dir\w*=?)recurse$/.test(x) || (x === 'recurse' && /^(-[A-Za-z]*d|--dir\w*)$/.test(texts[i - 1] || '')));
  if (name === 'cp') return short('rRa') || texts.some((x) => starts(x, '--recursive', '--archive'));
  if (name === 'diff') return short('r') || texts.some((x) => starts(x, '--recursive'));
  if (name === 'git') return texts.some((x) => starts(x, '--no-index', '--untracked', '--no-exclude-standard'));
  return /^(tar|bsdtar|zip|rsync|scp|ditto|7z|rg|ag)$/.test(name);
}
// The folders a command is told to work in: git -C x, tar --directory=x, env -C x.
function workDirs(name, texts) {
  const re = { git: /^-C$/, tar: /^(-C|--directory|--cd)$/, bsdtar: /^(-C|--directory|--cd)$/, env: /^(-C|--chdir)$/, npm: /^(--prefix|-C)$/, pnpm: /^(-C|--dir)$/, yarn: /^--cwd$/, bun: /^--cwd$/, make: /^(-C|--directory)$/ }[name]; if (!re) return [];
  const glued = /^(?:-C|--(?:dir[a-z]*|cd|cwd|prefix|chd[a-z]*)=)(.+)$/; // shortened options count
  return texts.map((x, i) => (re.test(texts[i - 1] || '') || /^--dir[a-z]+$/.test(texts[i - 1] || '') ? x : (glued.exec(x) || [])[1])).filter(Boolean);
}
// What `npm test` or `npm run x` runs: the lines from package.json, with the ones npm runs before and after it.
function packageScripts(args, text) {
  const w = args.filter((x, i) => !x.startsWith('-') && !/^(--prefix|-C|--dir|--cwd|-w|--workspace|-F|--filter)$/.test(args[i - 1] || '')); const n = /^run(-script)?$/.test(w[0]) ? w[1] : /^(t|tst)$/.test(w[0]) ? 'test' : w[0]; if (!n || !text) return [];
  let s; try { s = JSON.parse(text).scripts || {}; } catch { return []; } return [`pre${n}`, n, `post${n}`].filter((k) => Object.hasOwn(s, k) && typeof s[k] === 'string').map((k) => s[k]);
}
module.exports = { packageScripts, readsBelow, workDirs, wrapped, inlineCode, patternAt, expandBraces };
