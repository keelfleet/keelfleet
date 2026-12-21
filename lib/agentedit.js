// Checks for editing a teammate after it was made (its name, role, level and, for a custom engine, its command)
// and for renaming a project.
// Pure functions, unit-tested in test/agentedit.test.js.

const { checkModel, cleanModel, checkEffort } = require('./models');
const MAX_NAME = 60;
const MAX_COMMAND = 2000;
const MAX_FORMER_NAMES = 10;

// Why `name` can't be this agent's name, or null. team: the project's agents; selfId: the agent being renamed.
function nameError(name, team = [], selfId = null) {
  const n = String(name || '').normalize('NFKC').replace(/\p{Cf}/gu, '').trim(); // without what can't be seen
  if (!n) return 'A name is required.';
  if (n.length > MAX_NAME) return `Keep the name under ${MAX_NAME} characters.`;
  if (/[\r\n\t]/.test(n)) return 'The name must be on one line.';
  if (/^(you|keelfleet\b.*)$/i.test(n)) return `"${n}" can't be a teammate's name: Keelfleet uses it for ${/^you$/i.test(n) ? 'you' : 'itself'}.`; // so nobody can pass for you or for Keelfleet
  const clash = team.find((x) => x.id !== selfId && x.name.toLowerCase() === n.toLowerCase());
  return clash ? `This project already has a teammate called ${clash.name}.` : null;
}

// Why `command` can't be a custom agent's command, or null.
function commandError(command) {
  const c = String(command || '').trim();
  if (!c) return 'A command is required.';
  if (c.length > MAX_COMMAND) return `Keep the command under ${MAX_COMMAND} characters.`;
  if (/[\r\n]/.test(c)) return 'The command must be on one line.';
  return null;
}

// The names an agent had before, newest first, without its current name. A running terminal keeps the name it
// started with in KEELFLEET_AGENT, so `crew` there still sends that name until the agent restarts.
function withFormerName(formerNames = [], was, now) {
  const list = [was, ...formerNames].filter((x) => x && x !== now);
  return [...new Set(list)].slice(0, MAX_FORMER_NAMES);
}

// Is `given` (the name crew sent) this agent's name, now or before a rename?
function knownName(agent, given) {
  return given === agent.name || (agent.formerNames || []).includes(given);
}

// Edit agent (name, role, level): what changes, and whether the human must confirm first.
// agent: { id, name, roleKey, level }; body: { name?, roleKey?, level? }; team: the project's agents (agent included);
// roles / levels: the ROLES and LEVELS tables. Returns { error } or { changes, confirm }: changes holds only the
// fields that differ; confirm is the question to ask, or null.
function planEdit(agent, body = {}, team = [], { roles = {}, levels = {} } = {}) {
  const changes = {};
  if (body.name !== undefined) {
    const n = String(body.name).trim();
    if (n !== agent.name) { const bad = nameError(n, team, agent.id); if (bad) return { error: bad }; changes.name = n; } // an older name stays allowed
  }
  if (body.roleKey !== undefined && body.roleKey !== agent.roleKey) {
    if (!roles[body.roleKey]) return { error: `There is no role called "${body.roleKey}".` };
    changes.roleKey = body.roleKey;
  }
  if (body.level !== undefined && body.level !== agent.level) {
    if (!levels[body.level]) return { error: `The level must be one of: ${Object.values(levels).map((l) => l.label).join(', ')}.` };
    changes.level = body.level;
  }
  // What it runs on. '' = by role, 'default' = the CLI's own; tools: 'all' = everything your CLI has (E3, E4, E8).
  if (body.model !== undefined && cleanModel(body.model) !== (agent.model || '')) { const bad = checkModel(body.model); if (bad) return { error: bad }; changes.model = cleanModel(body.model); }
  if (body.effort !== undefined && String(body.effort) !== (agent.effort || '')) { const bad = checkEffort(body.effort); if (bad) return { error: bad }; changes.effort = String(body.effort); }
  if (body.tools !== undefined && (body.tools === 'all' ? 'all' : 'role') !== (agent.tools || 'role')) changes.tools = body.tools === 'all' ? 'all' : 'role';
  const name = changes.name || agent.name;
  let confirm = null;
  if (changes.level === 'manager') {
    confirm = `Make ${name} a Manager? Managers direct the team: they can assign work to anyone, give team commands and give final approval.`;
  } else if (changes.level && agent.level === 'manager' && !team.some((x) => x.id !== agent.id && x.level === 'manager')) {
    confirm = `${name} is the only Manager. Demote it to ${levels[changes.level].label}? The project will have no Captain until you promote someone.`;
  }
  return { changes, confirm };
}

// Why `name` can't be this project's display name, or null. projects: every project; selfId: the one being renamed.
function projectNameError(name, projects = [], selfId = null) {
  const n = String(name || '').trim();
  if (!n) return 'A project name is required.';
  if (n.length > 80) return 'Keep the project name under 80 characters.';
  if (/[\r\n\t]/.test(n)) return 'The project name must be on one line.';
  const clash = projects.find((p) => p.id !== selfId && String(p.name).trim().toLowerCase() === n.toLowerCase());
  return clash ? `There is already a project called "${clash.name}". Pick another name.` : null;
}

module.exports = { nameError, commandError, withFormerName, knownName, planEdit, projectNameError, MAX_NAME, MAX_COMMAND };
