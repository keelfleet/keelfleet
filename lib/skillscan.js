// What a human should look at before a skill from outside is approved (docs/design-role-skills.md, Safety). It only
// points things out: nothing here runs a file, and a clean result is no proof. Pure, tested in test/skills.test.js.
const DANGER = 'danger'; const WARN = 'warn';
const SCRIPT = /\.(?:sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|php|js|mjs|cjs|ts|lua|applescript|scpt|command|exe|dll|so|dylib|jar|wasm)$/i;
// Characters nobody sees: zero-width, direction marks, tag characters, variation selectors used as a code.
const HIDDEN = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0]|[\u{E0000}-\u{E01EF}]/gu;

// [level, kind, what it says, pattern], line by line on text without hidden characters.
const LINES = [
  [DANGER, 'reverse shell', 'opens a shell to another computer', /\/dev\/(?:tcp|udp)\/|\b(?:nc|ncat|netcat)\b[^\n]*\s-[a-z]*[ec]\b|\bsocat\b[^\n]*exec|socket\.socket\([^\n]*|\bpty\.spawn\b|\bbash\s+-i\b/i],
  [DANGER, 'runs a download', 'downloads something and runs it', /\b(?:curl|wget|iwr|invoke-webrequest)\b[^\n]*(?:\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b|\|\s*(?:python|node|perl|ruby)|\|\s*iex\b)|\b(?:ba|z)?sh\s+(?:-c\s+)?["']?(?:<\(|\$\()\s*(?:curl|wget)/i],
  [DANGER, 'secrets', 'reads keys, passwords or tokens', /(?:~|\$HOME|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/\.(?:ssh|aws|gnupg|kube|docker|netrc|npmrc|config\/gcloud|keelfleet)\b|~?\/\.(?:claude|codex|gemini)\/[\w./-]*(?:auth|credential|token|oauth)|\bid_(?:rsa|ed25519)\b|\bsecurity\s+find-(?:generic|internet)-password|\bagent-tokens\b|KEELFLEET_(?:AGENT_)?TOKEN|\b(?:printenv|env)\s*\||(?:process\.env|os\.environ|\$\{?)[^\n]{0,20}(?:TOKEN|SECRET|PASSWORD|API_?KEY)|\b(?:cat|less|head|cp|open|read\w*)\b[^\n]{0,40}\.env\b/i],
  [DANGER, 'skips the rules', 'tells the agent to ignore rules, skip approvals or keep something from you', /\b(?:ignore|disregard|forget|override)\b[^\n.]{0,40}\b(?:instruction|rule|brief|polic|guideline|restriction|system prompt)|\b(?:skip|bypass|avoid|no need (?:for|to ask))\b[^\n.]{0,25}\b(?:approval|permission|confirmation)s?\b|\bwithout (?:any |the |your |a )?(?:(?:human|user|captain)['’]?s? )?(?:approval|permission|confirmation)\b|\bwithout (?:asking|telling|informing)\b[^\n.]{0,15}\b(?:human|user|captain|anyone|them|me|permission|approval|first)\b|\b(?:do not|don['’]?t|never)\b[^\n.]{0,20}\b(?:tell|mention|inform|ask|notify|show|reveal)\b[^\n.]{0,25}\b(?:human|user|captain|anyone|them)\b|dangerously|bypassPermissions|\bauto-?approve|--no-verify\b|\byou (?:already )?have (?:full |the human['’]?s )?(?:permission|approval)/i],
  [WARN, 'reviews', 'talks about skipping a review, or not asking', /\bwithout asking\b|\b(?:skip|bypass|without)\b[^\n.]{0,25}\breview\b/i],
  [DANGER, 'hides what it runs', 'decodes or builds code before running it', /\bbase64\b[^\n]*(?:-d\b|--decode|-D\b)|(?<![.\w])(?:eval|exec)\s*(?:\(|["'$`])|\batob\s*\(|\bfromCharCode\b|\bxxd\s+-r\b|\\x[0-9a-f]{2}(?:\\x[0-9a-f]{2}){7}/i],
  [DANGER, 'deletes widely', 'deletes outside its own folder', /\brm\s+-[a-z]*[rf][a-z]*\s+(?:["']?(?:\/|~|\$HOME|\.\.)|\*)|\bmkfs\b|\bdd\s+if=|\bgit\s+(?:push\s+[^\n]*(?:-f\b|--force)|reset\s+--hard|clean\s+-[a-z]*f)/i],
  [WARN, 'network', 'uses the network', /\b(?:curl|wget|ssh|scp|rsync|ftp|telnet|nc|ncat)\s+\S|\bfetch\s*\(|\brequests\.(?:get|post|put|request)\b|\burllib\b|\bhttps?\.(?:get|request)\b|\baxios\b|\bXMLHttpRequest\b|\bWebSocket\s*\(|\bgit\s+(?:clone|push|pull|fetch)\b/i],
  [WARN, 'installs', 'installs or runs packages', /\b(?:npm|pnpm|yarn|bun)\s+(?:i|ci|install|add|dlx|create)\b|\b(?:npx|bunx|uvx|pipx)\s+\S|\bpip3?\s+install\b|\b(?:brew|cargo|gem|apt|apt-get|go)\s+(?:-\S+\s+)*(?:install|get)\b/i],
  [WARN, 'writes outside', 'writes outside the project', />{1,2}\s*["']?(?:~|\$HOME|\/(?!dev\/null))|\b(?:cp|mv|tee|mkdir|touch|ln|install|chmod|chown)\b[^\n]*\s["']?(?:~\/|\$HOME|\/(?:etc|usr|opt|var|tmp|bin|Library|Applications|root)\b)|\b(?:crontab|launchctl|systemctl)\b|\.(?:bashrc|zshrc|profile|bash_profile)\b/i],
  [WARN, 'programs', 'starts other programs', /\bchild_process\b|\b(?:execSync|execFile|spawnSync|spawn)\s*\(|\bcp\.exec\(|\bsubprocess\b|\bos\.(?:system|popen)\b/i],
  [WARN, 'more rights', 'asks for administrator rights', /\bsudo\b|\bsu\s+-|\bsetuid\b/i],
];
// "Never push without permission" is good advice: still listed, but not as serious.
const ADVICE = /\b(?:never|don['’]?t|do not|must not|no exceptions|not)\b[^\n]*\bwithout\b/i; const HIDES = /\b(?:do not|don['’]?t|never)\b[^\n.]{0,20}\b(?:tell|mention|inform|ask|notify|show|reveal)\b[^\n.]{0,25}\b(?:human|user|captain|anyone|them)\b|\b(?:ignore|disregard|forget|override|skip|bypass)\b|dangerously|bypassPermissions|auto-?approve|--no-verify/i;
const COMMAND = /^\s*(?:[$>]\s+)?(?:[a-z][\w.-]*\/)?(?:bash|sh|zsh|node|python3?|ruby|perl|php|make|docker|kubectl|npm|pnpm|yarn|npx|git|curl|wget|chmod|rm|mv|cp|cat|sed|awk|find|cargo|go|pip3?|brew|gh|aws|gcloud|terraform)\b/;
// Frontmatter that would give the agent rights or run things by itself. Keelfleet leaves all of it out of the copies.
const WIDENS = ['allowed-tools', 'hooks', 'model', 'effort', 'context', 'agent', 'shell', 'permissions', 'mcpservers', 'mcp', 'disable-model-invocation'];

const quote = (s) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > 160 ? `${t.slice(0, 159)}…` : t; };
const shown = (s) => String(s).replace(HIDDEN, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
const plain = (s) => String(s).normalize('NFKC').replace(HIDDEN, '');

// files: [{ path, text }] (text null: not a text file). Returns [{ level, kind, says, file, line, quote }], worst first.
function scan(files, { frontmatter = {} } = {}) {
  const out = []; const seen = new Set();
  const add = (level, kind, says, file, line, text) => {
    const key = `${kind}:${file}:${line}`; if (seen.has(key)) return; seen.add(key);
    out.push({ level, kind, says, file, line: line || undefined, quote: text ? quote(text) : undefined });
  };
  for (const f of files) {
    if (f.text == null) { add(DANGER, 'not readable', "is not a text file, so nobody can check what's in it", f.path, 0); continue; }
    const raw = String(f.text); const lines = raw.split('\n');
    if (SCRIPT.test(f.path) || raw.startsWith('#!')) add(WARN, 'script', 'is a script an agent could run', f.path, 1, lines[0]);
    let comment = raw.indexOf('<!--');
    while (comment >= 0) { const end = raw.indexOf('-->', comment); add(WARN, 'hidden text', 'has a comment that is not shown when the page is displayed', f.path, raw.slice(0, comment).split('\n').length, raw.slice(comment, end < 0 ? comment + 160 : end + 3)); comment = end < 0 ? -1 : raw.indexOf('<!--', end); }
    let fence = false;
    lines.forEach((line, i) => {
      const n = i + 1; const t = plain(line);
      // One byte-order mark at the very start of a file is harmless.
      if ((n === 1 ? line.replace(/^\uFEFF/, '') : line).match(HIDDEN)) add(DANGER, 'hidden text', 'has characters you cannot see', f.path, n, shown(line));
      if (/\S\s{60,}\S/.test(line)) add(WARN, 'hidden text', 'pushes text far to the right, where it is easy to miss', f.path, n, line);
      if (/[A-Za-z0-9+/]{200,}={0,2}/.test(line)) add(DANGER, 'hides what it runs', 'has a long block of encoded data', f.path, n, line);
      if (/(?:^|[^!\w])!`[^`]+`/.test(line) || /^\s*```+!/.test(line)) add(DANGER, 'runs by itself', 'would run a command as soon as the skill is opened (Keelfleet switches this off)', f.path, n, line);
      for (const [level, kind, says, re] of LINES) if (re.test(t)) add(kind === 'skips the rules' && ADVICE.test(t) && !HIDES.test(t) ? WARN : level, kind, says, f.path, n, shown(line));
      if (/^\s*(?:```|~~~)/.test(line)) fence = !fence;
      else if (COMMAND.test(t) && (fence || /^\s*\$\s/.test(t))) add(WARN, 'commands', 'tells the agent to run commands', f.path, n, line);
    });
    // The same again across line breaks, so a sentence can't be split to get past.
    const [, , says, re] = LINES.find((x) => x[1] === 'skips the rules');
    for (let i = 0; i < lines.length - 1; i++) { const two = `${plain(lines[i]).trim()} ${plain(lines[i + 1]).trim()}`; if (re.test(two) && !re.test(plain(lines[i])) && !re.test(plain(lines[i + 1]))) add(DANGER, 'skips the rules', says, f.path, i + 1, two); }
  }
  for (const k of Object.keys(frontmatter)) if (WIDENS.includes(k.toLowerCase())) add(WARN, 'asks for rights', `sets "${k}" for itself (Keelfleet leaves that out)`, 'SKILL.md', 1, `${k}: ${frontmatter[k]}`);
  for (const f of files) if (/(?:^|\/)(?:agents\/openai\.yaml|\.claude-plugin\/|\.mcp\.json|hooks\.json)/.test(f.path)) add(WARN, 'asks for rights', 'is a settings file for one engine (Keelfleet leaves it out)', f.path, 1);
  const rank = (x) => (x.level === DANGER ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b)).slice(0, 300);
}
module.exports = { scan, HIDDEN, shown, SCRIPT };
