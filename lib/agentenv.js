// The environment an agent gets (K2, S03): only the variables named here, without your secrets. A variable is a secret when its
// name says so or its value looks like a token. You let more names through per project, or for all of them with
// KEELFLEET_AGENT_ENV. Pure: plain data in, plain data out.
const { find } = require('./mask');

const SECRET_NAME = [
  /^AWS_/, /^(GITHUB|GH|GITLAB|NPM|NODE_AUTH|HF|HUGGING_?FACE\w*)_(PAT|AUTH)$/, /(^|_)(TOKEN|API_?KEY|APIKEY|SECRET|SECRETS|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|CREDENTIALS)$/, /_(SECRET|PRIVATE|ACCESS|SIGNING|ENCRYPTION|SERVICE_ROLE|MASTER)_KEY(_ID)?$/, /(^|_)(SECRET|TOKEN|PASSWORD)_/, /^(PGPASSWORD|MYSQL_PWD|REDISCLI_AUTH)$/,
  /(?<!(^|_)PUBLIC)_(KEY|KEYS|PASS|PWD)$/, /^(KEY|PASS)$/, // G14: STRIPE_KEY, DB_PASS
];
// Keelfleet's own (KF-F08): by name, never by how a name begins. An agent gets them with the server's values, set after this filter
// (lib/server-start.js), so whatever your own shell has under one of these names, or under another KEELFLEET_ name, is left out.
const OURS = new Set(['URL', 'AGENT_TOKEN', 'DATA', 'RUN', 'AGENT', 'PROJECT', 'MEMORY', 'NOTES', 'ROLE', 'SCRATCH', 'BROWSER', 'SANDBOX'].map((n) => `KEELFLEET_${n}`));
// Names that end like a secret but hold a number or a switch.
const HARMLESS = /^(PWD|OLDPWD|MAX_THINKING_TOKENS|CLAUDE_CODE_MAX_OUTPUT_TOKENS|TOKENIZERS_PARALLELISM)$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

// What an agent's CLI and ordinary build tools need. Everything else in your shell stays with you.
const LISTED = new Set([
  'PATH HOME USER LOGNAME SHELL SHLVL _ PWD OLDPWD LANG LANGUAGE TZ TMPDIR TMP TEMP HOSTNAME ZDOTDIR __CF_USER_TEXT_ENCODING', // the basics
  'TERM TERMINFO TERMINFO_DIRS COLORTERM COLUMNS LINES NO_COLOR FORCE_COLOR CLICOLOR CLICOLOR_FORCE CI TERM_PROGRAM TERM_PROGRAM_VERSION', // the terminal
  'HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS REQUESTS_CA_BUNDLE CURL_CA_BUNDLE', // the network
  'XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME XDG_CONFIG_DIRS XDG_DATA_DIRS', // where settings are
  'GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL GIT_COMMITTER_NAME GIT_COMMITTER_EMAIL EMAIL GIT_TERMINAL_PROMPT', // who commits
  'NVM_DIR NVM_BIN NVM_INC FNM_DIR FNM_MULTISHELL_PATH VOLTA_HOME N_PREFIX PNPM_HOME BUN_INSTALL DENO_INSTALL COREPACK_HOME NODE_ENV', // where tools are: JavaScript
  'PYENV_ROOT PYENV_SHELL VIRTUAL_ENV CONDA_PREFIX CONDA_EXE CONDA_DEFAULT_ENV PIPX_HOME PIPX_BIN_DIR POETRY_HOME UV_CACHE_DIR RBENV_ROOT RBENV_SHELL GEM_HOME GEM_PATH ASDF_DIR ASDF_DATA_DIR', // Python, Ruby
  'JAVA_HOME M2_HOME MAVEN_HOME GRADLE_HOME GRADLE_USER_HOME SDKMAN_DIR KOTLIN_HOME ANDROID_HOME ANDROID_SDK_ROOT DOTNET_ROOT GOPATH GOROOT GOBIN GOCACHE GOMODCACHE CARGO_HOME RUSTUP_HOME HOMEBREW_PREFIX HOMEBREW_CELLAR HOMEBREW_REPOSITORY DEVELOPER_DIR SDKROOT', // others
  'CLAUDE_CONFIG_DIR ANTHROPIC_BASE_URL ANTHROPIC_MODEL CLAUDE_CODE_MAX_OUTPUT_TOKENS CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC MAX_THINKING_TOKENS BASH_MAX_OUTPUT_LENGTH BASH_DEFAULT_TIMEOUT_MS BASH_MAX_TIMEOUT_MS DISABLE_TELEMETRY DISABLE_AUTOUPDATER', // Claude Code
  'CODEX_HOME OPENAI_BASE_URL GEMINI_MODEL GEMINI_CLI_SYSTEM_DEFAULTS_PATH GOOGLE_CLOUD_PROJECT GOOGLE_CLOUD_LOCATION GOOGLE_GENAI_USE_VERTEXAI OPENCODE_CONFIG OPENCODE_CONFIG_DIR OPENCODE_PERMISSION RTK_TELEMETRY_DISABLED', // the other CLIs
].join(' ').split(' '));
const listed = (n) => LISTED.has(n) || /^LC_[A-Z]+$/.test(n);
// These give access to a program of yours (a socket), or make other programs load code. No setting lets them through.
const NEVER = /^(KEELFLEET_TOKEN|\w*(_SOCK|_SOCKET)|SSH_AGENT_PID|GPG_AGENT_INFO|DOCKER_HOST|CONTAINER_HOST|DBUS_\w+|XDG_RUNTIME_DIR|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|TMUX|STY|LD_\w+|DYLD_\w+|NODE_OPTIONS|BASH_ENV|ENV|BASH_FUNC_.*|PROMPT_COMMAND|PYTHONSTARTUP|PYTHONPATH|PYTHONHOME|PERL5OPT|PERL5LIB|PERLLIB|RUBYOPT|RUBYLIB|NODE_PATH|NPM_CONFIG_(NODE_OPTIONS|SCRIPT_SHELL)|npm_config_(node_options|script_shell)|LUA_(C)?PATH|VSCODE_IPC_\w+|VSCODE_GIT_\w+|JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS|GIT_(?!AUTHOR_|COMMITTER_|TERMINAL_PROMPT$)\w+|SSH_ASKPASS|SUDO_ASKPASS)$/;

// Why a variable is kept from agents: 'name', 'value' or null. An address with a password in it counts as a value.
function secretVar(name, value = '') {
  if (HARMLESS.test(name)) return null;
  if (name === 'KEELFLEET_TOKEN' || SECRET_NAME.some((re) => re.test(name.toUpperCase()))) return 'name';
  return find(value).length || /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^@\s/]+@/i.test(String(value)) ? 'value' : null;
}
// allow: names the project lets through. KEELFLEET_TOKEN (the admin token) never is.
function scrub(env, allow = []) {
  const ok = new Set(allow); const out = {}; const removed = [];
  for (const [k, v] of Object.entries(env)) { if (secretVar(k, v) && (k === 'KEELFLEET_TOKEN' || !ok.has(k))) removed.push(k); else out[k] = v; }
  return { env: out, removed: removed.sort() };
}
// What an agent gets of env. removed: your secrets, to show you. other: what isn't on the list.
function forAgent(env, allow = []) {
  const ok = new Set(allow); const out = {}; const removed = []; const other = [];
  for (const [k, v] of Object.entries(env)) {
    if (!NEVER.test(k) && !(/^KEELFLEET_/.test(k) && !OURS.has(k)) && (ok.has(k) || (listed(k) && !secretVar(k, v)))) out[k] = v;
    else if (secretVar(k, v)) removed.push(k); else other.push(k);
  }
  return { env: out, removed: removed.sort(), other: other.sort() };
}
// What you typed in the project's settings → { names } or { error }.
function parseAllow(x) {
  const names = [...new Set((Array.isArray(x) ? x : String(x || '').split(/[\s,]+/)).map((s) => String(s).trim()).filter(Boolean))];
  const bad = names.find((n) => !NAME.test(n) || n.length > 100); if (bad) return { error: `"${bad.slice(0, 60)}" is not the name of an environment variable. Give names only, like ANTHROPIC_API_KEY, never the value.` };
  if (names.some((n) => /^KEELFLEET_/.test(n))) return { error: "Keelfleet's own variables can't be passed on." };
  const never = names.find((n) => NEVER.test(n)); if (never) return { error: `${never} can't be passed on: it gives access to a program of yours, or makes other programs load code.` };
  if (names.length > 40) return { error: 'At most 40 variables.' };
  return { names };
}
// Your login shell runs its own files (.zprofile, .profile) before the agent's CLI starts, and they may set a secret again.
// So the command line the shell runs clears them, and what isn't on the list, once more: text for that shell, made by bin/clean-env inside it.
const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
function cleanText(env, allow = [], fish = false) { const r = forAgent(env, allow); return [...r.removed, ...r.other].sort().filter((n) => NAME.test(n)).map((n) => (fish ? `set -e ${n};` : `unset ${n};`)).join(' '); }
function wrap(cmd, { node, script, allow = [], shell = '' }) {
  const fish = /(^|\/)fish$/.test(shell); const run = [node, script, fish ? 'fish' : 'sh', ...allow].map(q).join(' ');
  return fish ? `eval (${run} | string collect); ${cmd}` : `eval "$(${run})"; ${cmd}`;
}
module.exports = { OURS, secretVar, scrub, forAgent, parseAllow, cleanText, wrap };
