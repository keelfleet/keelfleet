// Where each engine looks for skills, and how to make it see an agent's own skills and no others
// (docs/design-role-skills.md, Engines: what was checked, and how).
const fs = require('fs');
const path = require('path');
const { readLinked } = require('./plainfile');
const os = require('os');
const { MARK } = require('./skills');

const FOLDER = { claude: '.claude/skills', codex: '.agents/skills', gemini: '.agents/skills', opencode: '.agents/skills' };
const home = (env) => env.HOME || os.homedir();
const claudeHome = (env) => env.CLAUDE_CONFIG_DIR || path.join(home(env), '.claude');
const dirs = (d) => { try { return fs.readdirSync(d).filter((n) => fs.existsSync(path.join(d, n, 'SKILL.md'))); } catch { return []; } };
const mine = (d, n) => fs.existsSync(path.join(d, n, MARK));
const readJson = (f) => { try { return JSON.parse(readLinked(f)) || {}; } catch { return {}; } };
function commands(dir, rel = '', deep = 0) { // commands count as skills: folder/name.md is folder:name
  let l = []; try { l = fs.readdirSync(path.join(dir, rel)); } catch { return []; }
  return l.flatMap((n) => { const r = rel ? `${rel}/${n}` : n; if (/\.md$/.test(n)) return [r.slice(0, -3).replace(/\//g, ':')]; let d = false; try { d = fs.statSync(path.join(dir, r)).isDirectory(); } catch { /* gone */ } return d && deep < 4 ? commands(dir, r, deep + 1) : []; });
}
// Claude Code lists your own skills and commands, the project's, and some that come with it. An agent gets only its own.
const CLAUDE_OWN = ['plugin-authoring', 'doctor'];
function claudeOthers(folders, env = process.env) {
  const out = new Set(CLAUDE_OWN); const at = claudeHome(env);
  for (const d of [at, ...folders.map((f) => path.join(f, '.claude'))]) { for (const n of dirs(path.join(d, 'skills'))) if (!mine(path.join(d, 'skills'), n)) out.add(n); for (const n of commands(path.join(d, 'commands'))) out.add(n); }
  return [...out];
}
// A plugin's skills can't be hidden without switching off the whole plugin, and with it maybe a safety hook of yours.
function claudePlugins(folders, env = process.env) {
  const at = claudeHome(env);
  return [path.join(at, 'settings.json'), ...folders.flatMap((f) => ['settings.json', 'settings.local.json'].map((n) => path.join(f, '.claude', n)))].some((f) => Object.values(readJson(f).enabledPlugins || {}).some(Boolean));
}
const claudeSettings = (others) => ({ disableBundledSkills: true, disableSkillShellExecution: true, skillOverrides: Object.fromEntries(others.map((n) => [n, 'off'])) });
// Codex: every other skill is switched off by its path, and the ones that come with it all at once.
function codexOthers(cwd, env = process.env) {
  const l = [path.join(cwd, '.agents/skills'), path.join(home(env), '.agents/skills'), path.join(env.CODEX_HOME || path.join(home(env), '.codex'), 'skills'), '/etc/codex/skills'];
  return l.flatMap((d) => dirs(d).filter((n) => !mine(d, n)).map((n) => path.join(d, n, 'SKILL.md')));
}
// (A skill's agents/openai.yaml may ask for connected services: an agent could write one into its own copy.)
const codexSettings = (others) => ['skills.bundled.enabled=false', 'features.skill_mcp_dependency_install=false', ...(others.length ? [`skills.config=[${others.map((p) => `{path=${JSON.stringify(p)},enabled=false}`).join(',')}]`] : [])];
const opencodeRules = (names) => ({ '*': 'deny', ...Object.fromEntries(names.map((n) => [n, 'allow'])) });

// Which skill a tool call opens: its name, or null. copies: { folder name: skill name }, what this agent was given.
const str = (x) => (typeof x === 'string' ? x : JSON.stringify(x || ''));
function opens({ name, title, input, command }, copies) {
  if (command || /^(?:Bash|command|Read|read)$/.test(name || '')) { // an engine that reads the file itself (Codex)
    const m = /(?:^|[\s"'/:])\.(?:agents|claude)\/skills\/([a-z0-9-]+)\/SKILL\.md/.exec(`${command || ''} ${title || ''} ${str(input)}`); return m && copies[m[1]] ? { name: copies[m[1]], as: m[1] } : null;
  }
  if (name !== 'Skill' && !/\bactivate[_ ]skill\b|^skill\b|\bskill$/i.test(`${title || ''}`) && !/^(?:skill|activate_skill)$/i.test(name || '')) return null;
  let i = input; if (typeof i === 'string') { try { i = JSON.parse(i); } catch { i = {}; } } i = i || {};
  const said = [i.skill, i.name, i.id, i.skill_name, i.command].find((x) => typeof x === 'string' && x.trim()); const as = said ? said.trim().replace(/^\//, '').split(/\s/)[0] : Object.keys(copies).find((n) => new RegExp(`(?:^|[^a-z0-9-])${n}(?:$|[^a-z0-9-])`).test(title || '')) || null;
  return { name: (as && copies[as]) || null, as };
}
module.exports = { FOLDER, claudeOthers, claudePlugins, claudeSettings, codexOthers, codexSettings, opencodeRules, opens };
