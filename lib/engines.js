// Engine adapters: how to start, resume, recognise "ready", and type into each agent CLI.
// Safe defaults: each agent works in its own git worktree, gets read access to Keelfleet's files,
// and routine actions are pre-approved so it doesn't stop for every small prompt.
// Override any field in ~/.keelfleet/engines.json, e.g. { "codex": { "start": "codex --full-auto" } }.

const fs = require('fs');
const path = require('path');
const os = require('os');

const { spawnSync, execFile } = require('child_process');
// Read a CLI's --help once so we only pass flags its installed version supports.
// A read that failed is not kept (N07): it is only good for the start that asked for it, and the next start reads again.
const helpCache = {}; const helpFailed = {}; const helpReads = {};
function keepHelp(bin, ok, text) {
  if (ok && text.trim()) { helpCache[bin] = text; delete helpFailed[bin]; } else helpFailed[bin] = { text, at: Date.now() };
  return text;
}
function helpOf(bin) {
  if (bin in helpCache) return helpCache[bin];
  if (helpFailed[bin] && Date.now() - helpFailed[bin].at < 30000) return helpFailed[bin].text; // never block the server twice for it
  const r = spawnSync(process.env.SHELL || 'bash', ['-lc', `${bin} --help`], { encoding: 'utf8', timeout: 15000 });
  return keepHelp(bin, r.status === 0, `${r.stdout || ''}${r.stderr || ''}`);
}
// The cached --help text, or null when it hasn't been read yet (never blocks).
const helpCached = (bin) => (bin in helpCache ? helpCache[bin] : null);
// Fill the cache without blocking (the server calls this before starting a codex agent), so helpOf is instant.
function warmHelp(bin) {
  if (bin in helpCache) return Promise.resolve(helpCache[bin]);
  return helpReads[bin] || (helpReads[bin] = new Promise((resolve) => execFile(process.env.SHELL || 'bash', ['-lc', `${bin} --help`], { encoding: 'utf8', timeout: 15000 }, (err, out, errOut) => {
    delete helpReads[bin]; resolve(keepHelp(bin, !err, `${out || ''}${errOut || ''}`));
  })));
}
const { checkModel } = require('./models');
const RTK = require('./rtk');
const { opencodeRules } = require('./skillengines');
const { claudeRules } = require('./denylist');
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// Commands Claude agents may run without asking. Only commands that can't run arbitrary code or
// write outside git: no interpreters (node, python3, npx, npm run), no find/sed/awk/cat (they can run
// programs or read any file), and no unscoped Read/Edit/Write (Claude already reads in its working
// folders, and acceptEdits accepts edits there). The test runners do run the agent's own test code:
// replace the list with "allowedTools" in ~/.keelfleet/engines.json to remove them, or to add more.
const CLAUDE_ALLOWED = [
  'Bash(crew:*)',
  'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)', 'Bash(git add:*)', 'Bash(git commit:*)',
  'Bash(ls:*)', 'Bash(pwd)', 'Bash(wc:*)',
  'Bash(npm test:*)', 'Bash(pytest:*)', 'Bash(go test:*)', 'Bash(cargo test:*)',
];
// The list for an engine: its "allowedTools" from engines.json when that is a list of strings.
function allowedFor(engine) {
  const a = engine && engine.allowedTools;
  return Array.isArray(a) && a.every((x) => typeof x === 'string' && x.trim()) ? a : CLAUDE_ALLOWED;
}

const DEFAULTS = {
  claude: {
    label: 'Claude Code', bin: 'claude', paste: true, submitDelay: 400, nativeResume: true, modelFlag: '--model',
    start: 'claude {flags}', resume: 'claude --continue {flags}', resumeSession: 'claude --resume {session} {flags}',
    // Chat mode (docs/design-chat-view.md): structured JSON both ways, and permission prompts sent to Keelfleet.
    chat: 'claude', chatNeeds: ['--input-format', '--output-format', '--permission-prompts'],
    chatStart: 'claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio {flags}',
    chatResume: 'claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --resume {session} {flags}',
    chatContinue: 'claude -p --input-format stream-json --output-format stream-json --verbose --permission-prompt-tool stdio --continue {flags}',
    flags: (ctx, engine) => [
      `--add-dir ${q(ctx.keelfleetDir)}`,
      '--permission-mode acceptEdits',
      ...(allowedFor(engine).length ? [`--allowedTools ${[...allowedFor(engine), ...(ctx.rtk ? RTK.allowed(allowedFor(engine)) : []), ...(ctx.skills || []).map((n) => `Skill(${n})`)].map(q).join(' ')}`] : []),
      ...leanFlags(ctx, engine),
    ].join(' '),
    // One question, one answer, without tools or a saved conversation: how a Lead or the Captain answers a permission
    // request without its model reading its whole history again (lib/requests.js).
    ask: "claude -p --output-format json --tools '' --strict-mcp-config --setting-sources '' --no-session-persistence {flags}", askNeeds: ['--tools', '--strict-mcp-config', '--setting-sources', '--no-session-persistence', '--system-prompt'],
    ready: /for shortcuts|accept edits on|shift\+tab to cycle|bypass permissions on|plan mode on/i,
  },
  codex: {
    label: 'Codex CLI', bin: 'codex', paste: true, submitDelay: 1000, nativeResume: false, modelFlag: '--model',
    start: 'codex {flags}', resume: 'codex {flags}', resumeSession: 'codex resume {session} {flags}',
    // Chat mode: the app server (JSON-RPC over stdio). Its thread keeps today's policy: workspace-write sandbox,
    // asks on request. Resume and the model go through the protocol, not the command line.
    chat: 'codex', chatNeeds: ['app-server'], chatStart: 'codex app-server {flags}', chatFlags: (ctx) => codexConfig({ ...ctx, effort: '' }).join(' '), chatModelInProtocol: true,
    flags: (ctx) => {
      const h = helpOf('codex'); const f = [];
      if (/--full-auto\b/.test(h) && !ctx.sandboxed) f.push('--full-auto'); // with a sandbox of its own, which can't run inside Keelfleet's
      else {
        if (/--sandbox\b/.test(h)) f.push(`--sandbox ${ctx.sandboxed ? 'danger-full-access' : 'workspace-write'}`);
        if (/--ask-for-approval\b/.test(h)) f.push(`--ask-for-approval ${ctx.sandboxed ? 'untrusted' : 'on-request'}`);
      }
      if (/--add-dir\b/.test(h)) f.push(`--add-dir ${q(ctx.keelfleetDir)}`);
      return f.concat(codexConfig(ctx)).join(' ');
    },
    ready: /Ask Codex to do anything|for shortcuts|context left/i,
  },
  gemini: {
    label: 'Gemini CLI', bin: 'gemini', paste: true, submitDelay: 600, nativeResume: false, modelFlag: '--model',
    start: 'gemini {flags}', resume: 'gemini {flags}',
    // Chat mode: the Agent Client Protocol over stdio (lib/acp.js, docs/chat-engines.md).
    chat: 'acp', chatNeeds: ['--acp'], chatStart: 'gemini --acp {flags}', chatOpts: { label: 'Gemini CLI', titleIsCommand: true, cacheInInput: true },
    flags: (ctx) => `--include-directories ${q(ctx.keelfleetDir)}`,
    ready: /Type your message|for shortcuts/i,
  },
  // Any other provider (Cohere, Hugging Face, OpenAI-compatible endpoints such as Aleph Alpha…), with
  // models named provider/model. OpenCode holds the keys (its own login or your shell environment, for names the project lets through).
  opencode: {
    label: 'OpenCode (other providers)', bin: 'opencode', paste: true, submitDelay: 600, nativeResume: false, modelFlag: '--model', automated: true,
    start: 'opencode {flags}', resume: 'opencode {flags}', flags: () => '',
    // Chat mode: the same protocol. OpenCode runs everything without asking unless told to ask, so its chat
    // process always gets OPENCODE_PERMISSION (it wins over the same keys in your own config).
    chat: 'acp', chatNeeds: ['opencode acp'], chatStart: 'opencode acp', chatModelInProtocol: true, chatOpts: { label: 'OpenCode', major: 1, modelInProtocol: true },
    chatEnv: (ctx) => ({ OPENCODE_PERMISSION: JSON.stringify(opencodePermission(ctx.keelfleetDir, ctx.skills)) }),
    ready: null,
  },
  shell: {
    label: 'Shell', bin: null, paste: false, submitDelay: 150, nativeResume: false,
    start: process.env.SHELL || 'bash', resume: process.env.SHELL || 'bash', flags: () => '',
    ready: null,
  },
};

// What OpenCode may do without asking: read (not .env files) and edit inside its worktree and .keelfleet.
// Everything else asks, so Keelfleet can rate it. Subagents and its question tool are off: in version 1 their
// requests never reach Keelfleet, so the agent would wait for ever.
// skills: the copies in its worktree. OpenCode hides every other one it finds (yours, the project's).
function opencodePermission(keelfleetDir, skills = null) {
  return {
    '*': 'ask', read: { '*': 'allow', '*.env': 'ask', '*.env.*': 'ask', '*.env.example': 'allow' }, edit: 'allow', glob: 'allow', grep: 'allow', list: 'allow', lsp: 'allow',
    todowrite: 'allow', todoread: 'allow', skill: skills ? opencodeRules(skills) : 'allow', bash: 'ask', webfetch: 'ask', websearch: 'ask', doom_loop: 'ask', task: 'deny', question: 'deny',
    external_directory: { '*': 'ask', [`${keelfleetDir}/*`]: 'allow' },
  };
}

// ---------- what each agent is loaded with (E4, E7, E8) ----------
// A tool's description is sent with every request, used or not, and MCP servers, skills and subagents add theirs.
// An agent gets the built-in tools its role uses and nothing else, unless you give it everything (Edit agent).
const BASE_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'Glob'];
const WEB_ROLES = ['research', 'product', 'docs', 'devops'];
const toolsFor = (roleKey) => [...BASE_TOOLS, ...(WEB_ROLES.includes(roleKey) ? ['WebFetch', 'WebSearch'] : [])];
// Only flags this version of the CLI has (its --help says so); engines.json's "flags" replaces all of them.
function leanFlags(ctx, engine) {
  const h = engine.cliHelp !== undefined ? engine.cliHelp : helpOf('claude'); const has = (f) => new RegExp(`${f}\\b`).test(h); const f = [];
  if (ctx.effort && has('--effort')) f.push(`--effort ${q(ctx.effort)}`);
  if (ctx.tools !== 'all' && ctx.roleKey) {
    if (has('--strict-mcp-config')) f.push('--strict-mcp-config');
    if (has('--tools')) f.push(`--tools ${q([...toolsFor(ctx.roleKey), ...((ctx.skills || []).length ? ['Skill'] : [])].join(','))}`);
  }
  // guarded: the settings carry the check of every command and file (K1), so Claude never starts without them (N07).
  if (ctx.guarded && !has('--settings')) throw new Error('Keelfleet can\'t start Claude Code safely: its --help could not be read, or this version has no --settings, which Keelfleet needs to check what it runs. Try `claude --help` in a terminal, update Claude Code if needed, then press Start again.');
  if (ctx.settings && has('--settings')) f.push(`--settings ${q(ctx.settings)}`);
  return f;
}
// Codex takes the same things as settings: how hard to think, and how much command output to read back.
const CODEX_OUTPUT_TOKENS = 4000;
function codexConfig(ctx) {
  const set = (k, v) => `-c ${q(`${k}=${v}`)}`;
  return [...(ctx.effort ? [set('model_reasoning_effort', JSON.stringify(codexEffort(ctx.effort)))] : []), ...(ctx.trim === false ? [] : [set('tool_output_token_limit', CODEX_OUTPUT_TOKENS)]), ...(ctx.codexSkills || []).map((x) => `-c ${q(x)}`)];
}
const codexEffort = (e) => (e === 'max' ? 'xhigh' : e);

const INSTALL_HELP = {
  claude: 'Install Claude Code (npm install -g @anthropic-ai/claude-code), then run `claude` once in a terminal to sign in.',
  codex: 'Install Codex CLI (npm install -g @openai/codex or brew install codex), then run `codex login`.',
  gemini: 'Install Gemini CLI (npm install -g @google/gemini-cli), then run `gemini` once to sign in.',
  opencode: 'Install OpenCode (npm install -g opencode-ai), then run `opencode auth login` or set the provider\'s API key in your shell.',
};

function loadEngines(dataDir) {
  const engines = Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, { ...v }]));
  const f = path.join(dataDir, 'engines.json');
  if (fs.existsSync(f)) {
    try {
      const over = JSON.parse(fs.readFileSync(f, 'utf8'));
      for (const [k, v] of Object.entries(over)) {
        if (k === 'chat' || !v || typeof v !== 'object' || Array.isArray(v)) continue; // "chat": false is a setting, not an engine
        engines[k] = { ...(engines[k] || { label: k, paste: true, submitDelay: 600, flags: () => '' }), ...v, overridden: Object.keys(v) };
        if (typeof engines[k].ready === 'string') engines[k].ready = new RegExp(engines[k].ready, 'i');
        if (typeof v.flags === 'string') { const s = v.flags; engines[k].flags = () => s; }
        // Your own chat command: resuming and continuing use it too (never the default CLI behind your back).
        if ('chatStart' in v && engines[k].chat === 'claude') {
          const at = (opt) => (v.chatStart.includes('{flags}') ? v.chatStart.replace('{flags}', `${opt} {flags}`) : `${v.chatStart} ${opt}`);
          if (!('chatResume' in v)) engines[k].chatResume = at('--resume {session}');
          if (!('chatContinue' in v)) engines[k].chatContinue = at('--continue');
        }
        if ('allowedTools' in v && allowedFor(v) !== v.allowedTools) console.error(`engines.json: ${k}.allowedTools must be a list of strings; using the default`);
      }
    } catch (e) { console.error('engines.json ignored:', e.message); }
  }
  return Object.setPrototypeOf(engines, null); // "constructor" is no engine (W5)
}

// "chat": false at the top of engines.json (or KEELFLEET_CHAT=off) turns the Chat view off for every agent.
function chatAllowedByConfig(dataDir, env = process.env) {
  if (/^(off|0|false|no)$/i.test(String(env.KEELFLEET_CHAT || ''))) return { on: false, why: 'Chat is turned off with KEELFLEET_CHAT.' };
  try {
    const over = JSON.parse(fs.readFileSync(path.join(dataDir, 'engines.json'), 'utf8'));
    if (over && over.chat === false) return { on: false, why: 'Chat is turned off in engines.json ("chat": false).' };
  } catch { /* no engines.json, or not JSON: loadEngines reports that */ }
  return { on: true, why: null };
}
// Whether an engine can run in chat mode here: null when it can, or why not (shown in the chat).
// help: the CLI's --help text (or null to skip the check, e.g. in tests). An engines.json that replaces the
// terminal command without giving a chat command keeps the agent in the terminal, so its flags are respected.
function chatSupport(engine, help) {
  if (!engine || !engine.chat) return `${(engine && engine.label) || 'This engine'} has no chat mode Keelfleet supports yet, so it runs in a terminal.`;
  const over = engine.overridden || [];
  if (over.some((k) => ['start', 'flags'].includes(k)) && !over.includes('chatStart')) return `Your engines.json sets its own ${engine.label} command, so it runs in a terminal. Add "chatStart" to use chat.`;
  if (over.includes('chatStart') || help == null) return null;
  const missing = (engine.chatNeeds || []).filter((x) => !String(help).includes(x));
  return missing.length ? `This ${engine.label} version doesn't support chat mode (missing ${missing.join(', ')}). Update it, or keep using the terminal.` : null;
}

// The model flag for an agent's chosen model ('' when it uses the CLI's default, or the engine has no flag).
// Model names are checked in lib/models.js and quoted here, so they can never change the command.
function modelArg(engine, model) {
  const m = String(model || '').trim();
  if (!m || !engine.modelFlag || checkModel(m)) return '';
  return `${engine.modelFlag} ${q(m)}`;
}
// Only Claude Code itself runs with Keelfleet's check in a terminal: another CLI that speaks its chat language doesn't (S03).
const checkedInTerminal = (engine) => !!engine && engine.bin === 'claude';
const isClaude = (engine) => !!engine && (engine.bin === 'claude' || engine.chat === 'claude');
// mode 'chat' uses the engine's chat command; session: resume that conversation (Claude --resume <id>, or
// the terminal's resumeSession after a chat); continueLast: pick up the latest conversation in the folder.
function commandFor(engine, { resume, ctx, mode = 'terminal', session = null, continueLast = false }) {
  const chat = mode === 'chat';
  let tmpl;
  if (chat) tmpl = session && engine.chatResume ? engine.chatResume : continueLast && engine.chatContinue ? engine.chatContinue : engine.chatStart;
  else tmpl = session && engine.resumeSession ? engine.resumeSession : resume && engine.resume ? engine.resume : engine.start;
  let cmd = tmpl.replace('{session}', session ? q(session) : '').replace('{flags}', () => !chat || ['claude', 'acp'].includes(engine.chat) || (engine.overridden || []).includes('chatStart') ? (engine.flags ? engine.flags(ctx, engine) : '') : engine.chatFlags ? engine.chatFlags(ctx) : '').replace(/\s+/g, ' ').trim();
  // The engine's own stop, on top of Keelfleet's check after each turn. (Claude Code has it in print mode, which chat uses.)
  if (chat && engine.chat === 'claude' && ctx && ctx.budgetUsd != null && !/--max-budget-usd/.test(cmd)) cmd += ` --max-budget-usd ${Math.max(0.01, ctx.budgetUsd).toFixed(2)}`;
  const m = chat && engine.chatModelInProtocol || ctx && ctx.modelFrom === 'role' && engine.modelFlag && cmd.includes(`${engine.modelFlag} `) ? '' : modelArg(engine, ctx && ctx.model);
  if (m) cmd += ` ${m}`;
  // Claude always gets read access to <project>/.keelfleet (role brief, memory, notes),
  // even when engines.json overrides start/resume/flags. No .claude settings are written.
  const claude = chat ? isClaude(engine) : checkedInTerminal(engine);
  // The settings hold the check of every command and file (K1). An engines.json with its own command or flags gets them, too (S03).
  if (claude && ctx && ctx.settings && engine.overridden && !cmd.includes(`--settings ${q(ctx.settings)}`)) {
    if (ctx.guarded && /(^|\s)--settings(\s|=)/.test(cmd)) throw new Error('Keelfleet can\'t start Claude Code safely: your engines.json gives it --settings, which would replace Keelfleet\'s check of what it runs. Move those settings to ~/.claude/settings.json, take --settings out of engines.json, then press Start again.');
    cmd += ` --settings ${q(ctx.settings)}`;
  }
  if (claude && ctx && ctx.keelfleetDir && !/(^|\s)--add-dir\s/.test(cmd)) cmd += ` --add-dir ${q(ctx.keelfleetDir)}`;
  // Claude may never read or edit Keelfleet's data folder (admin token, agent tokens, state, terminal logs),
  // nor any place with your keys (K1, lib/denylist.js), even when engines.json overrides the command. Nor may it edit the skill folders it loads from (ctx.locked). Added last, so these deny rules always apply.
  if (claude && ctx && ctx.dataDir) cmd += ` --disallowedTools ${[...denyRules(ctx.dataDir), ...claudeRules(), ...(ctx.locked || []).flatMap((d) => denyRules(d).filter((r) => r.startsWith('Edit')))].map(q).join(' ')}`;
  return cmd;
}
// The command for one question to an approver, or null when this CLI can't do that (then it is asked in its own
// conversation). An engines.json that replaces the engine's commands must bring its own "ask". help: its --help.
function askCommand(engine, { model = '', system = '', help = '' } = {}) {
  if (!engine || !engine.ask) return null;
  const over = engine.overridden || [];
  if (!over.includes('ask') && (over.some((k) => ['start', 'flags', 'chatStart', 'bin'].includes(k)) || (engine.askNeeds || []).some((f) => !String(help || '').includes(f)))) return null;
  const flags = [`--system-prompt ${q(system)}`, /--effort\b/.test(help || '') ? "--effort 'low'" : '', modelArg(engine, model)].filter(Boolean).join(' ');
  return engine.ask.includes('{flags}') ? engine.ask.replace('{flags}', () => flags) : `${engine.ask} ${flags}`;
}
// Claude Code permission rules for a folder: //abs/path is an absolute path, ~/path is under your home.
function denyRules(dir) {
  const abs = path.resolve(dir);
  const forms = [`/${abs}/**`];
  const home = os.homedir();
  if (abs.startsWith(home + path.sep)) forms.push(`~${abs.slice(home.length)}/**`);
  return forms.flatMap((p) => [`Read(${p})`, `Edit(${p})`]);
}

// A resumed CLI that has no earlier conversation to pick up (e.g. Claude's `--continue` in a folder whose
// history was cleared) prints this and quits. Keelfleet then starts the agent fresh instead of failing it.
// Terminal colour codes are removed and the text may be wrapped across lines.
function lostConversation(text) {
  const plain = String(text || '').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/\s+/g, ' ');
  return /no conversation found(?: to (?:continue|resume)| with session id)/i.test(plain);
}

module.exports = { loadEngines, commandFor, isClaude, checkedInTerminal, askCommand, chatSupport, chatAllowedByConfig, helpOf, helpCached, warmHelp, lostConversation, modelArg, denyRules, allowedFor, toolsFor, codexEffort, INSTALL_HELP, CLAUDE_ALLOWED };
