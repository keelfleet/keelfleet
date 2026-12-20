// Does a script an agent wrote stay inside its own folders? (F1) Running such a script needs no one's OK; any other
// goes to whoever approves. It reads the JavaScript text and looks for what it could do to the world outside: start
// programs, reach the internet, delete files, name places outside, or build code while it runs.
// This is a filter for ordinary scripts, not a sandbox: what it doesn't recognise as harmless is refused, but code
// written to hide from it could pass, as it could in a test file that `npm test` runs. See SECURITY.md.
const path = require('path');

const MAX_BYTES = 200 * 1024;
const MAX_FILES = 40;
const CODE = /\.(m|c)?js$/;
// Folders that exist at the top of a computer: "/home/x" is a place, "/api/users" is a web address.
const TOP_DIRS = /^\/(Users|home|root|tmp|private|etc|var|usr|opt|bin|sbin|System|Library|Applications|Volumes|dev|proc|sys|mnt|media|srv|run|boot)(\/|$)/;
const REFUSE = [
  [/\b(eval|Function)\s*\(|\bnew\s+Function\b|\bnode:vm\b|['"]vm['"]|\bworker_threads\b|\bnode:repl\b|\binspector\b/, 'it runs code it builds itself'],
  [/\b(rm|rmSync|rmdir|rmdirSync|unlink|unlinkSync|truncate|truncateSync|ftruncate\w*)\s*\(/, 'it deletes files'],
  [/\b(symlink|symlinkSync|link|linkSync|chmod\w*|chown\w*|lchown\w*)\s*\(/, 'it changes links or file permissions'],
  [/['"](node:)?(https|http2|tls|dgram|dns|dns\/promises|cluster)['"]/, 'it can reach the internet'],
  [/\b(WebSocket|EventSource|XMLHttpRequest)\s*\(/, 'it can reach the internet'],
  [/\bprocess\s*\.\s*(binding|dlopen|setuid|setgid|chdir|mainModule)\b|\b(globalThis|global|process|require|module|fs|import\.meta)\s*(\?\.)?\[/, 'it reaches for things by a name it makes up'],
  [/(?<!\brequire\s*=\s*(?:[\w$]+\s*\.\s*)?)\bcreateRequire\s*\(|\bcreateRequire\s*(?::|as\b)/, 'it loads code by a name it makes up'],
  [/\\x2[ef]|\\u00(2[ef])|\\u\{0*2[ef]\}|String\s*\.\s*(fromCharCode|fromCodePoint|raw)|\batob\s*\(|['"](base64|base64url|hex|latin1|binary)['"]/i, 'it hides text it uses'],
  [/['"](node:)?(execa|zx|shelljs|cross-spawn|node-pty|nano-spawn|tinyexec)(\/[\w/.-]+)?['"]/, 'it starts other programs'],
  [/\b(readdir\w*|opendir\w*|glob\w*|cp\w*|stat\w*|watch|join|resolve)\s*\(\s*(['"`])\/\2/, 'it names a place outside its folders (/)'],
  [/\{[^{}]*(\b(HOME|USERPROFILE|SSH_\w+|\w*(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY)\w*)\b|\.\.\.)[^{}]*\}\s*=\s*(process\s*\.\s*)?env\b/i, 'it looks at your home folder or secrets'],
  [/\b(const|let|var)\s+(?!env\b)\w+\s*=\s*process\s*\.\s*env\s*(;|,|\n|$)|\bprocess\s*\.\s*env\s*\[\s*(?!['"])/, 'it reads settings by a name it makes up'],
  [/\b(homedir|userInfo|networkInterfaces)\s*\(|\benv\s*(\.|\[\s*['"])\s*(HOME|USERPROFILE|SSH_\w+|\w*(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY)\w*)/i, 'it looks at your home folder or secrets'],
];
const strings = (text) => [...text.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2] ?? m[3]);
// J2: the browser Keelfleet found, by the name it gives it: process.env.KEELFLEET_BROWSER, or a constant set to it.
const BROWSER = /\bprocess\s*\.\s*env\s*\.\s*KEELFLEET_BROWSER\b/;
const browserNames = (text) => new Set([...text.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*process\s*\.\s*env\s*\.\s*KEELFLEET_BROWSER\s*(?:;|\n|$)/g)].map((m) => m[1]).filter((n) => [...text.matchAll(new RegExp(`(?<![\\w.$])${n}\\s*=(?!=)`, 'g'))].length === 1));
// Names for places that decide what programs run, or that belong to the whole team (G4): a script that writes may not name them.
const GUARDED = /(^|[/\\])(\.git|\.claude|\.codex|\.gemini|\.opencode|\.husky)([/\\]|$)|(^|[/\\])(\.mcp\.json|\.npmrc|\.yarnrc[^/]*|\.envrc|\.gitattributes)$/iu; // any case: on a Mac .CLAUDE is .claude
const WRITES = /\b(writeFile|appendFile|createWriteStream|mkdir|rename|copyFile|cp|open|outputFile)(Sync)?\s*\(/;
const TEAM = /\bKEELFLEET_(MEMORY|ROLE|DATA)\b/;
const LOOPBACK = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|::1?|\[::1\])$/i;
const RESERVED = /(^|\.)(test|example|invalid|localhost)$|(^|\.)example\.(com|net|org)$|^127(\.\d+){3}$|^0\.0\.0\.0$|^\[::1\]$|^www\.w3\.org$/i; // (the last names XML formats) names that lead nowhere, and this computer
// G3: where does a script connect to? Only a place that can be read here counts as this computer: written out, or a name
// that is set once to something written out. Returns what is in the way, or null. A filter, like the rest of this file.
const CLIENTS = /^(undici|axios|ws|node-fetch|cross-fetch|isomorphic-fetch|whatwg-fetch|got|ky|superagent|needle|request|request-promise\S*|phin|bent|wretch|ofetch|make-fetch-happen|socket\.io-client|follow-redirects)$/;
const BUILTIN = new Set(require('module').builtinModules);
const word = (n) => `(?<![\\w$.])${n.replace(/\$/g, '\\$')}(?![\\w$])`;
function reaches(text, browser) { try { return connects(text, browser); } catch (e) { if (e !== TOO_LONG) throw e; return 'too many addresses to check'; } }
const TOO_LONG = new Error('too long to check');
function connects(text, browser) {
  let left = 2e7; const spend = (n) => { if ((left -= n) < 0) throw TOO_LONG; }; // a script made to be slow to read is refused
  // What is between the bracket before i and the comma or bracket that ends it.
  const argAt = (from, i) => {
    let depth = 0; let q = null; const start = i;
    for (; i < from.length; i++) {
      const c = from[i];
      if (q) { if (c === '\\') i++; else if (c === q) q = null; continue; }
      if (/['"`]/.test(c)) q = c; else if (/[([{]/.test(c)) depth++; else if (/[)\]}]/.test(c)) { if (!depth) break; depth--; } else if ((c === ',' || c === ';') && !depth) break;
    }
    spend(i - start); return from.slice(start, i).trim();
  };
  const clip = (x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 60) || 'an address it works out';
  const mods = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1].replace(/^node:/, ''));
  const outside = mods.some((m) => !/^[./]/.test(m) && !BUILTIN.has(m)); // a package: nobody here knows what it does with an address
  if (!browser && !outside && !mods.some((m) => m === 'http' || m === 'net') && !/\bfetch\b/i.test(text)) return null;
  const client = mods.some((m) => m === 'http' || m === 'net' || CLIENTS.test(m.split('/')[0])); if (!client && !browser && !/\bfetch\b/i.test(text)) text = text.replace(/(^|[\s;])\/\/.*$|^\s*(\/\*|\*).*$/gm, ''); // a link in a comment, next to some package
  // The one thing a name is set to, or null when it is set twice or never.
  const known = new Map(); const setTo = (n) => { if (!known.has(n)) known.set(n, findSet(n)); return known.get(n); };
  const findSet = (n) => { if (!/^[A-Za-z_$][\w$]*$/.test(n)) return null; spend(text.length); const l = [...text.matchAll(new RegExp(`${word(n)}\\s*(?:[-+*/%&|^?]{0,3})=(?![=>])`, 'g'))]; if (l.length !== 1 || !/[\w$\s]=$/.test(l[0][0])) return null;
    // Also a parameter, or taken out of something: then nobody knows what it is here.
    const w = word(n); spend(text.length * 4); if (new RegExp(`\\bfunction\\b[^(){}]{0,80}\\([^()]{0,500}${w}|\\([^()]{0,500}${w}[^()]{0,500}\\)\\s*(?:=>|\\{)|${w}\\s*=>|\\b(?:const|let|var)\\s*[{[][^;=]{0,500}${w}|\\b(?:const|let|var)\\s+${w}\\s+(?:of|in)\\b|\\bcatch\\s*\\(\\s*${w}`).test(text) || isParam(n)) return null; return argAt(text, l[0].index + l[0][0].length).split('\n')[0].trim(); };
  // The names between the brackets of every function, also when a default value has brackets of its own.
  let params = null; const isParam = (n) => { if (!params) { params = []; spend(text.length); const open = []; for (let i = 0; i < text.length; i++) { if (text[i] === '(') open.push(i); else if (text[i] === ')') { const at = open.pop(); if (at !== undefined && /^\s*(=>|\{)/.test(text.slice(i + 1, i + 40)) && !/\b(if|for|while|switch|catch|with)\s*$/.test(text.slice(Math.max(0, at - 12), at))) { spend(i - at); params.push(text.slice(at + 1, i)); } } } } const re = new RegExp(word(n)); return params.some((p) => { spend(p.length); return re.test(p); }); };
  const quoted = (x) => (/^(['"])(?:(?!\1)[^\\\n])*\1$/.test(x) ? x.slice(1, -1) : /^`[^`\\]*`$/.test(x) ? x.slice(1, -1) : null);
  const host = (x, n = 0) => { const q = quoted(x.trim()); if (q !== null) return LOOPBACK.test(q); const to = n < 5 ? setTo(x.trim()) : null; return to !== null && host(to, n + 1); };
  // An address written out: its host is this computer, or a name that leads nowhere. whole: nothing is added behind it.
  const address = (s, whole) => {
    const m = /^(?:https?|wss?):\/\/([^/?#]*)([/?#]?)/i.exec(s.replace(/\$\{[^}]*\}/g, (x) => x.replace(/[/?#]/g, '_'))); if (!m) return false;
    const [, at, end] = m; if (/[@\\\s]/.test(at)) return false;
    const h = at.replace(/:(\d*|\$\{[^}]*\})$/, ''); if (!whole && !end && h === at) return false; // 'http://localhost' + name
    const v = /^\$\{([^}]*)\}$/.exec(h); return v ? host(v[1]) : !h.includes('${') && RESERVED.test(h);
  };
  const local = (x, n = 0) => {
    x = x.trim(); if (n > 5 || !x) return false;
    const add = /^(['"`])((?:(?!\1)[^\\\n])*)\1\s*\+/.exec(x); if (add) return address(add[2], false);
    const q = quoted(x); if (q !== null) { const v = /^\$\{(\w+)\}(?=[/?#]|$)/.exec(q); return v ? local(v[1], n + 1) : address(q, true) || /^\/(?![/\\])/.test(q); }
    const made = /^new\s+(?:URL|Request)\s*\(/.exec(x); if (made) { const a = argAt(x, made[0].length); const rest = x.slice(made[0].length).trim().slice(a.length).replace(/^\s*,/, ''); const b = rest.trim().startsWith(')') ? '' : argAt(rest, 0); const path_ = quoted(a); return b && /^new\s+URL/.test(x) ? local(b, n + 1) && path_ !== null && /^\/?[\w.$?-]/.test(path_) && !/^\w+:/.test(path_) : local(a, n + 1); }
    const named = /^([A-Za-z_$][\w$]*)(\s*\+|\.(?:href|toString\(\))$|$)/.exec(x); const to = named && setTo(named[1]); return !!to && local(to, n + 1);
  };
  // { host: …, port: … }: a place it names must be this computer, and nothing may come from elsewhere.
  const options = (x) => { const to = /^[A-Za-z_$][\w$]*$/.test(x) ? setTo(x) : null; const o = to === null ? x : argAt(text, text.search(new RegExp(`${word(x)}\\s*=(?![=>])`)) + x.length + 1).replace(/^\s*=/, '').trim(); return /^\{/.test(o) && !/\.\.\.|[{,]\s*\[|\b(socketPath|lookup|createConnection)\b/.test(o); };
  // Every address in the text, also in comments: a quote there can't hide one.
  for (const m of text.matchAll(/\b(?:https?|wss?):\/\/((?:\$\{[^{}`]*\}|[^/\s'"`?#)])+)/gi)) if (!address(m[0], true)) return clip(m[1]);
  for (const m of text.matchAll(/\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|ftps?|sftp|ssh|smtps?|nats|mqtts?|ldaps?):\/\/([^\s'"`]+)/gi)) if (!address(`http://${m[1].replace(/^[^/]*@/, '')}`, true) || /[?&]host(name|addr)?=/i.test(m[1])) return clip(m[1].replace(/^[^/]*@/, '')); // databases and the like
  if (/\b(?:https?|wss?|postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|nats|mqtts?|ldaps?):\/\/['"`]\s*[+,]/i.test(text)) return 'an address it works out';
  if (client) for (const m of text.matchAll(/(?<![\w$.])(['"]?)(host|hostname)\1\s*:\s*(?=\S)/g)) { const a = argAt(text, m.index + m[0].length).split('\n')[0]; if (!host(a)) return clip(a); }
  // Next to another package, which may connect (a database, ssh): a host that is written out and isn't this computer.
  const typed = new Set([...text.matchAll(/\b(?:const|let|var)\s*(\[[^\]]*\]|\{[^}]*\}|[\w$]+)\s*=\s*process\s*\.\s*argv\b/g)].flatMap((m) => m[1].match(/[\w$]+/g) || [])); // what was typed behind the command
  const far = (x, n = 0) => { const first = /^[\w$]+/.exec(x.trim()); if (/^process\s*\.\s*argv\b/.test(x.trim()) || (first && typed.has(first[0]))) return true; const q = quoted(x.trim()); if (q !== null) return !LOOPBACK.test(q) && /[.:]|^\d+$|^0x/i.test(q); const to = n < 5 ? setTo(x.trim()) : null; return to !== null && far(to, n + 1); };
  if (!client && outside) for (const m of text.matchAll(/(?<![\w$.])(['"]?)(host|hostname|connectionString)\1\s*:\s*(?=\S)/g)) { const a = argAt(text, m.index + m[0].length).split('\n')[0]; if (m[2] === 'connectionString' && quoted(a) !== null) continue; if (far(a)) return clip(a); }
  for (const m of text.matchAll(/(?:\.|\[\s*['"])(?:host|hostname|href|baseURL)(?:['"]\s*\])?\s*=(?!=)\s*/g)) { const a = argAt(text, m.index + m[0].length).split('\n')[0]; if (!host(a) && !local(a)) return clip(a); }
  for (const m of text.matchAll(/(?<![\w$.])(['"]?)(url|uri|baseURL|prefixUrl|origin)\1\s*:\s*(?=\S)/g)) if (client && (m[2] !== 'origin' || mods.includes('undici'))) { const a = argAt(text, m.index + m[0].length).split('\n')[0]; if (!local(a)) return clip(a); }
  if (client) for (const m of text.matchAll(/[{,]\s*(url|uri|baseURL)\s*(?=[,}])/g)) if (!local(m[1])) return clip(m[1]);
  if (client) for (const m of text.matchAll(/[{,]\s*(host|hostname)\s*(?=[,}])/g)) if (!host(m[1])) return clip(m[1]);
  // What follows the first argument: a callback, or options, which could name another host.
  const more = (at, a) => { const end = at + text.slice(at).indexOf(a) + a.length; const rest = /^\s*,/.exec(text.slice(end, end + 50)); return rest ? argAt(text, end + rest[0].length) : ''; };
  const callback = (b) => /^(\(|function\b|async\b|[\w$]+\s*=>)/.test(b) || (/^(cb|callback|done|next|resolve|on[A-Z]\w*|\w*(Callback|Handler|Cb))$/.test(b) && setTo(b) === null) || (/^[\w$]+$/.test(b) && (new RegExp(`\\bfunction\\s*\\*?\\s*${word(b)}|\\bnew\\s+Promise\\s*\\(\\s*(?:async\\s*)?\\(?\\s*(?:\\w+\\s*,\\s*)?${word(b)}`).test(text) || /^(\(|function\b|async\b|[\w$]+\s*=>|\d+$)/.test(setTo(b) || ''))) || /^['"`]/.test(b);
  // The calls that connect, under every name they were given here.
  const calls = [['(?:(?:globalThis|window|global|self)\\s*\\.\\s*)?fetch', local]]; const other = [];
  for (const mod of new Set(mods)) {
    const kind = mod === 'http' ? 'http' : mod === 'net' ? 'net' : CLIENTS.test(mod.split('/')[0]) ? 'client' : null; if (!kind) continue;
    const verbs = kind === 'http' ? 'get|request|ClientRequest' : kind === 'net' ? 'connect|createConnection' : '\\w+'; const q = `['"](?:node:)?${mod.replace(/[^\w]/g, '\\$&')}['"]`; const load = `(?:await\\s+)?(?:require|import)\\s*\\(\\s*${q}\\s*\\)`;
    const fits = (a) => (kind === 'net' ? /^\d+$|port$/i.test(a) || (options(a) && !/\bpath\b/.test(a)) : local(a) || options(a));
    const whole = [...text.matchAll(new RegExp(`(?<![\\w$.])([\\w$]+)\\s*=\\s*\\(*${load}${kind === 'client' ? '' : '(?!\\s*\\)*\\s*\\.\\s*(?!default\\b)\\w)'}`, 'g')), ...text.matchAll(new RegExp(`import\\s+(?:\\*\\s+as\\s+)?([\\w$]+)\\s*(?:,\\s*\\{[^{}]*\\}\\s*)?from\\s*${q}`, 'g'))].map((m) => m[1]);
    const parts = [...text.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${load}`, 'g')), ...text.matchAll(new RegExp(`import\\s+(?:[\\w$]+\\s*,\\s*)?\\{([^{}]*)\\}\\s*from\\s*${q}`, 'g'))].flatMap((m) => m[1].split(',')).map((x) => /^\s*(\w+)\s*(?:(?::|as\s)\s*(\w+))?/.exec(x)).filter(Boolean);
    if (kind === 'client') for (let i = 0; i < whole.length && i < 50; i++) { spend(text.length); for (const m of text.matchAll(new RegExp(`(?<![\\w$.])([\\w$]+)\\s*=\\s*(?:await\\s+|new\\s+)?${word(whole[i])}\\s*\\.\\s*\\w+\\s*\\(`, 'g'))) if (!whole.includes(m[1]) && /\.\s*(create|extend|instance|defaults)\s*\($|=\s*new\s/.test(m[0])) whole.push(m[1]); } // axios.create()
    for (const n of whole) { calls.push([`${n.replace(/\$/g, '\\$')}\\s*\\.\\s*(?:${verbs})`, fits, kind === 'net']); if (kind === 'client') calls.push([n.replace(/\$/g, '\\$'), fits]); other.push(`${n.replace(/\$/g, '\\$')}\\s*(?:\\.\\s*(?:${kind === 'client' ? '(?!defaults\\b)\\w+' : verbs})(?![\\w$]|\\s*\\()|\\[)`); }
    for (const [, n, as] of parts) if (kind === 'client' || new RegExp(`^(?:${verbs})$`).test(n)) { calls.push([as || n, fits, kind === 'net']); other.push(`${as || n}(?![\\w$]|\\s*\\(|\\s*[,}:]|\\s+as\\b)`); }
    calls.push([`${load}\\s*(?:\\)\\s*)?\\.\\s*(?:${verbs})`, fits, kind === 'net']);
    // Every place that loads it must hand it to a name, or use it at once: the calls below are looked for by that name.
    for (const m of text.matchAll(new RegExp(load, 'g'))) { const after = text.slice(m.index + m[0].length, m.index + m[0].length + 200); const before = text.slice(Math.max(0, m.index - 300), m.index); const given = /(?:[\w$]|\})\s*=\s*\(*$/.test(before) && !/\bexports(\s*\.\s*[\w$]+)?\s*=\s*\(*$/.test(before); if (!(given && /^\s*\)*\s*(\.\s*default\b\s*)?\s*([;,\n]|\/[/*]|$)/.test(after)) && !(!given && /(^|[;\n{}])\s*$/.test(before) && /^\s*([;\n]|$)/.test(after)) && !/^\s*\)?\s*\.\s*(?!then\b|catch\b|finally\b)\w+\s*\(/.test(after) && !(kind !== 'client' && /^\s*\.\s*(?!then\b|catch\b|finally\b|get\b|request\b|connect\b|createConnection\b|ClientRequest\b)\w+/.test(after))) return 'a connection under another name'; }
    for (const n of whole) if (new RegExp(`[=(,:[]\\s*${word(n)}\\s*(?=[;,)}\\]\\n]|$)`).test(text.replace(/\bimport\s[^;\n]{0,500}?\sfrom\b/g, ''))) return 'a connection under another name';
    if (kind === 'net' && /(?<![\w$])(?:connect|createConnection)\s*\.\s*(?:call|apply|bind)\b/.test(text)) return 'a connection under another name';
    if (kind === 'net') { for (const m of text.matchAll(/(?<![\w$])(?:connect|createConnection)\s*\(/g)) { const at = m.index + m[0].length; const a = argAt(text, at); if (!fits(a)) return clip(a); const b = text[at + text.slice(at).indexOf(a) + a.length] === ',' ? argAt(text, at + text.slice(at).indexOf(a) + a.length + 1) : ''; if (b && !/^(\(|function\b|async\b|\w+\s*=>|\(\)\s*=>)/.test(b) && !host(b)) return clip(b); } }
  }
  for (const [name, fits, net] of calls) for (const m of text.matchAll(new RegExp(`(?<![\\w$.]|function\\s+)${name}\\s*(?:\\?\\.\\s*)?\\(`, 'g'))) { const a = argAt(text, m.index + m[0].length); if (!fits(a)) return clip(a); const b = more(m.index + m[0].length, a); if (b && net && /^['"`]|^[\w$]+$/.test(b) && !host(b) && !(callback(b) && !/^['"`]/.test(b))) return clip(b); if (b && !/fetch$/.test(name) && !callback(b) && !options(b)) return clip(b); }
  // The same calls handed on under another name, which the lines above wouldn't see.
  if (/[=(,:?|&[]\s*(?:globalThis\s*\.\s*|window\s*\.\s*)?fetch\b(?!\s*[(:]|['"])|\bfetch\s*(?:\?\.\s*)?\.\s*(call|apply|bind)\b/.test(text)) return 'fetch under another name';
  if (/\{[^{}]*\bfetch\b[^{}]*\}\s*=\s*(globalThis|window|global|self)\b/.test(text)) return 'fetch under another name';
  for (const n of other) if (new RegExp(`(?<![\\w$.'"/])${n}`).test(text.replace(/\bimport\s[^;\n]{0,500}?\sfrom\s*['"][^'"]+['"]/g, ''))) return 'a connection under another name';
  return null;
}

// text: the script. file: where it is. ctx: { cwd, roots: its own folders, inside(path, roots), tmpInside }.
// Returns null when it stays inside, or why not.
function refusal(text, file, ctx) {
  if (text.length > MAX_BYTES) return 'it is too long to check';
  const browser = BROWSER.test(text); const sockets = browser ? text.replace(/\bWebSocket\s*\(/g, 'Socket(') : text; // its control channel, on this computer
  for (const [re, why] of REFUSE) if (re.test(sockets)) return why;
  // Other programs: only node on a named file, and npm start or npm test.
  if (/child_process/.test(text)) {
    if (/\bexec(Sync)?\b(?!\s*Path)/.test(text.replace(/\.\s*exec\s*\(/g, '.x('))) return 'it runs shell commands';
    const names = browserNames(text);
    const calls = [...text.matchAll(/\b(spawn|spawnSync|execFile|execFileSync|fork)\s*\(\s*([^,)]*)(?:,\s*(\[[^\]]*\]))?/g)];
    if (!calls.length) return 'it starts other programs';
    for (const [, fn, prog, args] of calls) {
      const a = args || ''; const p = prog.trim();
      const node = /^(process\.execPath|['"]node['"])$/.test(p) && args && !/['"](-e|-p|--eval|--print|-r|--require|--import|--loader|-)['"]/.test(a) && /['"][^'"]+\.(m|c)?js['"]/.test(a);
      const npm = /^['"]npm['"]$/.test(p) && /^\[\s*(['"]run['"]\s*,\s*)?['"](start|test)['"]/.test(a);
      const opens = (/^process\s*\.\s*env\s*\.\s*KEELFLEET_BROWSER$/.test(p) || names.has(p)) && !/--(utility|renderer|gpu|browser-subprocess|ppapi|crash|load-extension|no-startup|proxy)[\w-]*/.test(text);
      if (!node && !npm && !opens && !(fn === 'fork' && /^['"][^'"]+\.(m|c)?js['"]$/.test(p))) return 'it starts other programs';
    }
    if (/shell\s*:/.test(text)) return 'it runs shell commands';
  }
  if (/\bprocess\s*\.\s*kill\s*\(\s*(?!-?\s*[\w.]+\.pid\b)/.test(text)) return 'it stops other programs';
  // import(x) and require(x): by a fixed name, or a file address (which can't name one of Node's own modules).
  for (const m of text.matchAll(/\b(import|require)\s*\(\s*([^)]*)/g)) if (!/^['"]|^(url\.)?pathToFileURL\s*\(|^(path\.)?(resolve|join)\s*\(/.test(m[2])) return 'it loads code by a name it works out';
  if (/\btmpdir\s*\(/.test(text) && !ctx.tmpInside) return "it uses the computer's temporary folder";
  if (WRITES.test(text)) {
    if (strings(text).some((s) => GUARDED.test(s))) return 'it writes near settings that decide what programs run';
    if (TEAM.test(text)) return "it writes near the team's shared files";
  }
  if (/[=(,:]\s*require\s*(?=[;,)\n]|$)|\bgetBuiltinModule\b/.test(text)) return 'it loads code by a name it works out';
  if (/(?<![\w$])(?!require\s*=)[\w$]+\s*=\s*createRequire\s*\(|\bexport\s*(\{[^{}]*\}|\*[^;'"]*)\s*from\s*['"](node:)?(http|net)['"]/.test(text)) return 'it loads code by a name it works out';
  if (/\[\s*['"`](connect|createConnection|request)['"`]\s*\]\s*\(/.test(text) && /['"](node:)?(http|net|undici)['"]/.test(text)) return 'it can reach the internet (a connection under another name)';
  const away = reaches(text, browser); if (away) return `it can reach the internet (${away})`;
  if (new Set(strings(text).filter((x) => /\w[/\\]\w/.test(x))).size > 700) return 'it names more places than can be checked';
  for (const s of [...strings(text), ...[...text.matchAll(/['"`](\/[^'"`\n]*)/g)].map((m) => m[1])]) {
    if ((TOP_DIRS.test(s) && !ctx.inside(s.split('${')[0], ctx.roots)) || /^~\//.test(s)) return `it names a place outside its folders (${s.slice(0, 60)})`;
  }
  // '../../x', join(a, '..', '..') and dirname(dirname(a)): count the steps up on each line.
  for (const line of text.split('\n')) {
    const ups = (line.match(/(?<!\.)\.\.(?!\.)/g) || []).length + Math.max(0, (line.match(/\bdirname\s*\(/g) || []).length - 1);
    if (ups) for (const from of [ctx.cwd, path.dirname(file)]) if (!ctx.inside(path.resolve(from, '../'.repeat(ups)), WRITES.test(text) ? ctx.roots : ctx.reads)) // a script that writes stays in its own folders (G4)
      return 'it names a place outside its folders';
  }
  return null;
}

// Checks a script and the project files it names (its imports, and files it starts or loads by name).
// read(path) → its text, or null. reads: folders it may name; roots: its own ones.
function checkScript(file, { read, ...ctx }) {
  const seen = new Set(); const queue = [file]; let listens = false; let served = false; let ends = false;
  while (queue.length) {
    const f = queue.shift(); if (seen.has(f)) continue; seen.add(f);
    if (seen.size > MAX_FILES) return { ok: false, why: 'it loads too many files to check' };
    if (!ctx.inside(f, ctx.roots)) return { ok: false, why: 'it loads a file outside its folders' };
    const text = read(f);
    if (text === null) { if (f === file) return { ok: false, why: "Keelfleet can't read it yet" }; continue; }
    const why = refusal(text, f, ctx); if (why) return { ok: false, why: f === file ? why : `${path.basename(f)}: ${why}` };
    if (/\.listen\s*\(/.test(text)) { listens = true; if (f === file) served = true; }
    if (f === file && /\.close\s*\(|process\.exit\s*\(|\.kill\s*\(/.test(text)) ends = true;
    for (const s of strings(text)) if (CODE.test(s) && !/^[a-z]+:|\$\{|node_modules/.test(s)) for (const from of [path.dirname(f), ctx.cwd]) { const t = path.resolve(from, s); if (read(t) !== null) queue.push(t); }
  }
  // A server in the project itself runs until it is stopped; a script of its own in the scratch folder may test one.
  if (listens && (!ends || !ctx.scratch || (served && !ctx.inside(file, [ctx.scratch])))) return { ok: false, why: 'it starts a server that keeps running' };
  return { ok: true, why: null };
}
module.exports = { checkScript, refusal, TOP_DIRS };
