// Is an engine's CLI installed, and is it signed in? Installed: its command is on the PATH of a login shell.
// Signed in: the CLI's own status command, or whether its sign-in file or key variable exists. Only exit codes
// and existence are looked at; no credential is ever read, and the commands' output is thrown away.

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SIGN_IN = {
  claude: { command: 'claude auth status', env: ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX'] },
  codex: { command: 'codex login status', env: ['OPENAI_API_KEY', 'CODEX_API_KEY'] },
  gemini: { files: ['.gemini/oauth_creds.json', '.gemini/gemini-credentials.json'], env: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'] },
  // OpenCode works with many providers, each with its own key, and some models need none: it can't be told from here.
};
const TTL_MS = 30000;
const cache = new Map();
const runs = (cmd, env) => new Promise((resolve) => execFile(process.env.SHELL || 'bash', ['-lc', cmd], { timeout: 15000, env }, (err) => resolve(!err)));

// → { installed, signedIn: true | false | null (can't tell), ok, why }
async function engineStatus(key, engine, { env = process.env, home = os.homedir(), run = runs } = {}) {
  const label = (engine && engine.label) || key;
  if (!engine || !engine.bin) return { installed: false, signedIn: null, ok: false, why: `${label} isn't an agent engine` };
  if (!(await run(`command -v ${JSON.stringify(engine.bin)}`, env))) return { installed: false, signedIn: null, ok: false, why: 'not installed' };
  const how = (engine.overridden || []).includes('bin') ? null : SIGN_IN[key];
  let signedIn = null;
  if (how) {
    signedIn = (how.env || []).some((k) => env[k]) || (how.files || []).some((f) => fs.existsSync(path.join(home, f)));
    if (!signedIn && how.command) signedIn = await run(`${how.command} >/dev/null 2>&1`, env);
  }
  return { installed: true, signedIn, ok: signedIn !== false, why: signedIn === false ? 'not signed in' : '' };
}
// All engines at once, remembered for half a minute.
async function allStatus(engines, { fresh = false, env } = {}) {
  const keys = Object.keys(engines).filter((k) => k !== 'shell');
  const out = await Promise.all(keys.map((k) => {
    const c = cache.get(k); if (!fresh && c && Date.now() - c.at < TTL_MS) return c.p;
    const p = engineStatus(k, engines[k], env ? { env } : {}); cache.set(k, { at: Date.now(), p }); return p;
  }));
  return Object.fromEntries(keys.map((k, i) => [k, out[i]]));
}
async function oneStatus(key, engines, opts) { return (await allStatus({ [key]: engines[key] }, opts))[key]; }
module.exports = { engineStatus, allStatus, oneStatus };
