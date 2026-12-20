// RTK (github.com/rtk-ai/rtk), optional: it shortens the output of shell commands before an agent reads it.
// Keelfleet never installs it. When you turn it on, `rtk init` writes its setup for each engine into a private folder
// (its HOME points there, so your own ~/.claude, ~/.gemini and ~/.config are never touched), and only Keelfleet's
// agents are started with that setup. Its proxy, which would sit between agents and the model, is never used.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const INSTALL = process.platform === 'win32' ? 'winget install rtk-ai.rtk' : 'brew install rtk';
const ABOUT = 'https://github.com/rtk-ai/rtk';
// What to run for each engine, and the file that proves it worked. (RTK has no project-level setup for Gemini CLI
// and OpenCode, hence -g with a private HOME; for Codex its rules are used, because Codex skips untrusted hooks.)
const SETUP = {
  claude: { args: ['init', '-g', '--agent', 'claude', '--auto-patch', '--hook-only'], file: '.claude/settings.json' },
  gemini: { args: ['init', '-g', '--gemini', '--auto-patch', '--hook-only'], file: '.gemini/settings.json' },
  opencode: { args: ['init', '-g', '--opencode', '--auto-patch'], file: '.config/opencode/plugins/rtk.ts' },
  codex: { args: ['init', '--codex'], file: 'RTK.md' },
};
// P05: found once, then started by its full path: what your shell's startup files do to PATH doesn't decide which program runs.
const run = async (args, opts = {}) => { const bin = await which(); return bin ? start(bin, args, opts) : { ok: false, out: '', err: 'not found' }; };
const start = (bin, args, opts) => new Promise((resolve) => execFile(bin, args, { encoding: 'utf8', timeout: 20000, maxBuffer: 8e6, ...opts }, (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || '') })));
const quiet = { RTK_TELEMETRY_DISABLED: '1', RTK_ONRAMP_DISABLED: '1', CI: '1' };

// Another package is called rtk too: ours answers `rtk gain` with savings as JSON.
async function detect() {
  const v = await run(['--version']); if (!v.ok) return { installed: false, install: INSTALL, about: ABOUT };
  const g = await savings(); const version = (/(\d+\.\d+\.\d+)/.exec(v.out) || [])[1] || '';
  return g ? { installed: true, version, about: ABOUT } : { installed: false, other: true, install: INSTALL, about: ABOUT };
}
async function savings() {
  const r = await run(['gain', '--all', '--format', 'json'], { env: { ...process.env, ...quiet } });
  try { const s = JSON.parse(r.out).summary; return s && typeof s === 'object' ? { commands: Number(s.total_commands) || 0, saved: Number(s.total_saved) || 0, pct: Number(s.avg_savings_pct) || 0 } : null; } catch { return null; }
}
// What RTK saved since you turned it on (its numbers cover every project on this computer).
const since = (now, from) => (now ? { commands: Math.max(0, now.commands - ((from && from.commands) || 0)), saved: Math.max(0, now.saved - ((from && from.saved) || 0)) } : null);

const homeOf = (dataDir, engine) => path.join(dataDir, 'rtk', engine);
const fileOf = (dataDir, engine) => (SETUP[engine] ? path.join(homeOf(dataDir, engine), SETUP[engine].file) : null);
const ready = (dataDir, engine) => { const f = fileOf(dataDir, engine); return !!f && fs.existsSync(f); };
// Run `rtk init` for one engine in its private folder. Returns null, or what went wrong.
async function setUp(dataDir, engine, { timeout = 20000 } = {}) {
  const s = SETUP[engine]; if (!s) return `RTK has no setup for ${engine}.`;
  const home = homeOf(dataDir, engine); fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const env = { ...process.env, ...quiet, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), RTK_INIT_PROJECTS: path.join(home, 'projects.json') };
  const bin = await which(); if (!bin) return `rtk was not found. Install it with: ${INSTALL}`;
  const r = await new Promise((resolve) => execFile(bin, s.args, { cwd: home, env, encoding: 'utf8', timeout }, (err, out, errOut) => resolve({ ok: !err, err: String(errOut || (err && err.message) || out || '') })));
  if (!ready(dataDir, engine)) return `rtk init for ${engine} did not finish: ${r.err.trim().split('\n').pop().slice(0, 200) || 'it wrote no setup'}`;
  return null;
}
// Its full path, found with your own HOME (a login shell may not find it once HOME is changed).
const here = () => String(process.env.PATH || '').split(path.delimiter).filter(path.isAbsolute).map((d) => path.join(d, 'rtk')).find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return fs.statSync(f).isFile(); } catch { return false; } });
const which = () => (here() ? Promise.resolve(here()) : new Promise((resolve) => execFile(process.env.SHELL || 'bash', ['-lc', 'command -v rtk'], { encoding: 'utf8', timeout: 10000 }, (err, out) => { const p = String(out || '').trim().split('\n').pop(); resolve(!err && path.isAbsolute(p) ? p : null); })));

// The hooks `rtk init` wrote for Claude Code, to pass along with --settings: only its own entries, nothing else.
function claudeHooks(dataDir) {
  try {
    const h = JSON.parse(fs.readFileSync(fileOf(dataDir, 'claude'), 'utf8')).hooks || {};
    const list = (h.PreToolUse || []).filter((e) => (e.hooks || []).length && e.hooks.every((x) => /\brtk\b/.test(String(x.command || ''))));
    return list.length ? { PreToolUse: list } : null;
  } catch { return null; }
}
// The environment that makes one engine's agent use it ({} for Claude Code, which gets flags, and Codex, which gets rules).
function envFor(dataDir, engine) {
  if (!ready(dataDir, engine)) return {};
  const f = fileOf(dataDir, engine); const base = { RTK_TELEMETRY_DISABLED: '1' };
  if (engine === 'gemini') return { ...base, GEMINI_CLI_SYSTEM_DEFAULTS_PATH: f };
  if (engine === 'opencode') return { ...base, OPENCODE_CONFIG_DIR: path.dirname(path.dirname(f)) };
  return base;
}
const rulesFor = (dataDir, engine) => (engine === 'codex' && ready(dataDir, engine) ? fileOf(dataDir, engine) : null);
// RTK rewrites `git diff` to `rtk git diff`: what an agent may run without asking covers both spellings.
const allowed = (list) => list.filter((x) => /^Bash\((?!crew|pwd)/.test(x)).map((x) => x.replace(/^Bash\(/, 'Bash(rtk '));
module.exports = { detect, savings, since, setUp, ready, claudeHooks, envFor, rulesFor, allowed, fileOf, homeOf, SETUP, INSTALL, ABOUT };
