// What the whole server shares: its settings, the saved state, and what it only keeps in memory while it runs. It needs none of
// the other server-* files, so each of them can start with it.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { ROLES, LEVELS, inferRole } = require('./roles');
const { loadEngines } = require('./engines');
const SC = require('./screen');
const ST = require('./status');
const TREE = require('./tree');
const { PRIORITIES: TASK_PRIORITIES } = require('./cards');
const SECRETS = require('./secrets');
const PERSIST = require('./persist');
const SLIM = require('./slim');
const FLOW = require('./flow');
const TRASH = require('./trash');
const SKILLS = require('./skills');
const PROCS = require('./procs');
const MASK = require('./mask');
const AGENTENV = require('./agentenv');
const QUOTA = require('./quota');
const BROWSERPATH = require('./browserpath');
const LOCK = require('./datalock');
const push = () => require('./server-push'); // asked for only when something happens: it needs this file first

// ---------- config ----------
const PORT = Number(process.env.KEELFLEET_PORT || 4777);
const HOST = process.env.KEELFLEET_HOST || '127.0.0.1'; // localhost only: terminals = code execution
const DATA_DIR = process.env.KEELFLEET_DATA || path.join(os.homedir(), '.keelfleet');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const CHATLOG = require('./chatlog').createChatLog(LOG_DIR);
const PLAYBOOK_DIR = path.join(DATA_DIR, 'playbooks');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
// Where "New project" creates blank projects (and the sample project) unless a location is given.
const PROJECTS_DIR = process.env.KEELFLEET_PROJECTS_DIR || path.join(os.homedir(), 'keelfleet-projects');
const TOKEN_FILE = path.join(DATA_DIR, 'token');
const AGENT_TOKENS_FILE = path.join(DATA_DIR, 'agent-tokens.json'); // agent tokens: never in state.json or a project
const ROOT = path.join(__dirname, '..');
const BIN_DIR = path.join(ROOT, 'bin');
const KEELFLEET_URL = `http://127.0.0.1:${PORT}`;
const SCROLLBACK_BYTES = 1024 * 1024;
const LOG_MAX_BYTES = 8 * 1024 * 1024;
const WORKING_WINDOW_MS = 4000;
// A chat agent says when a turn starts and ends; a terminal agent is working while its screen changes.
// With no open task, a terminal agent only counts as working while its CLI shows a busy indicator: a redraw of
// an idle screen is not work (A8).
const isWorking = (s, t = Date.now(), a = null) => !!s && (s.chat ? s.working
  : t - s.lastOutputAt < WORKING_WINDOW_MS && (!a || state.tasks.some((x) => x.agentId === a.id && x.status === 'doing') || !s.engine.ready || ST.busyScreen(SC.screenText(s.screen))));
const UNKNOWN_SCREEN_MS = Number(process.env.KEELFLEET_UNKNOWN_SCREEN_MS || 90000);
const START_SPACING_MS = Number(process.env.KEELFLEET_START_SPACING_MS || 4000);
const BRIEF_TIMEOUT_MS = 120000;
const RESTART_COOLDOWN_MS = 30000;
const COLS = 120, ROWS = 34;

// Keelfleet was called Helm and kept its data in ~/.helm: move that folder over once, so projects,
// agents, tasks and the browser token carry across. Only a folder holding our state.json is moved.
const LEGACY_DATA_DIR = path.join(os.homedir(), '.helm');
if (!process.env.KEELFLEET_DATA && !fs.existsSync(DATA_DIR) && fs.existsSync(path.join(LEGACY_DATA_DIR, 'state.json'))) {
  fs.renameSync(LEGACY_DATA_DIR, DATA_DIR);
  console.log(`Moved Helm data from ${LEGACY_DATA_DIR} to ${DATA_DIR}`);
}

// What changes while Keelfleet runs, and more than one part of it needs. closing, closingLive: when it was told to close, and what
// ran then; frozen: nothing is written any more; heldNow: the projects of the skill proposals that wait for you.
const life = { token: '', closing: 0, closingLive: [], frozen: false, restoring: false, saveTimer: null, heldNow: [] };
// C1: a second Keelfleet on this data folder stops here, before it touches anything of the first one's.
const lock = LOCK.take(DATA_DIR);
if (!lock.ok) { console.error(`\n  Keelfleet is already running with the data in ${DATA_DIR}${lock.pid ? ` (process ${lock.pid})` : ''}. Open that one, or close it first.${lock.file ? ` If no Keelfleet is running, delete ${lock.file}.` : ''}\n`); process.exit(1); }
if (lock.warn) console.error(`  ${lock.warn}`);
process.on('exit', lock.release);

fs.mkdirSync(LOG_DIR, { recursive: true, mode: SECRETS.DIR_MODE });
fs.mkdirSync(PLAYBOOK_DIR, { recursive: true, mode: SECRETS.DIR_MODE });
SECRETS.tightenModes(DATA_DIR); // terminal logs, state and tokens are private to your user
try { fs.chmodSync(path.join(BIN_DIR, 'crew'), 0o755); } catch { /* ignore */ }
MASK.learn(Object.entries(process.env).filter(([k]) => /TOKEN|SECRET|PASSW|API_?KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL/i.test(k) && AGENTENV.secretVar(k, process.env[k])).map(([, v]) => v).filter((v) => /\d/.test(v) && /[A-Za-z]/.test(v) && v.length >= 16)); // K3: known by value
life.token = process.env.KEELFLEET_TOKEN || (fs.existsSync(TOKEN_FILE)
  ? fs.readFileSync(TOKEN_FILE, 'utf8').trim()
  : (() => { const t = crypto.randomBytes(18).toString('hex'); fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 }); return t; })());
const ENGINES = loadEngines(DATA_DIR);
// ---------- state ----------
const id = () => crypto.randomBytes(6).toString('hex');
const now = () => Date.now(); const BOOTED = now();
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';
const stamp = (t = now()) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

const emptyState = () => ({ projects: [], agents: [], tasks: [], events: [], lessons: [], questions: [], prompts: [], merges: [], trash: [] });
// An unreadable state.json is moved aside, never overwritten, and the newest good backup is used.
const loaded = PERSIST.loadState(STATE_FILE, BACKUP_DIR);
const state = { ...emptyState(), ...loaded.state }; // always this one object: a restore fills it anew
const recovered = loaded.recovered; { const n = PERSIST.tidy(state); if (n) console.error(`${n} broken or double entries in ${STATE_FILE} were left out.`); }
if (recovered) {
  console.error(`Could not read ${STATE_FILE} (${recovered.error}). It was kept as ${recovered.corruptPath}.`);
  console.error(recovered.backup ? `Restored the backup ${recovered.backup}.` : 'No backup was found, so Keelfleet starts empty.');
}
// Agent tokens live in agent-tokens.json. Tokens saved in state.json by older versions move there once.
const agentTokens = SECRETS.loadTokens(AGENT_TOKENS_FILE);
// Brings loaded state (at startup, or restored from a backup) up to date: nothing is running yet.
function normalizeState() {
  delete state.engines; // engines now come from code defaults + ~/.keelfleet/engines.json
  for (const k of ['events', 'lessons', 'questions', 'prompts', 'merges', 'trash']) state[k] = state[k] || [];
  for (const p of state.projects) { p.policy = { route: 'captain', ...(p.policy || {}) }; delete p.policy.testCommand; p.tree = TREE.normalize(p.tree); }
  for (const a of state.agents) {
    a.status = 'stopped'; a.queued = false; a.switching = undefined; a.freshFor = undefined; // what would end these is gone
    if (/^fatal:/.test(a.baseBranch || '')) a.baseBranch = undefined; // C6: git's message, saved as a branch name
    if (a.token) { agentTokens[a.id] = agentTokens[a.id] || a.token; delete a.token; }
    if (!agentTokens[a.id]) agentTokens[a.id] = SECRETS.newToken();
    a.roleKey = ROLES[a.roleKey] ? a.roleKey : inferRole(a.name, a.purpose);
    a.level = LEVELS[a.level] ? a.level : ROLES[a.roleKey].level;
  }
  for (const aid of Object.keys(agentTokens)) if (!state.agents.some((a) => a.id === aid)) delete agentTokens[aid];
  SECRETS.saveTokens(AGENT_TOKENS_FILE, agentTokens); MASK.learn([life.token, ...Object.values(agentTokens)]); // S04: also after a restore
  for (const pr of state.prompts) if (pr.status === 'open') pr.status = 'stale';
  for (const p of state.projects) { p.allow = Array.isArray(p.allow) ? p.allow : []; if (p.demo) p.demo = { ...p.demo, status: 'stopped' }; // nothing runs yet
    for (const x of p.teamPlans || []) for (const r of x.roles || []) if (!ROLES[r.roleKey]) r.roleKey = 'developer'; } // W5: an older version took "constructor" for a role
  // Tasks from before top-level tasks were marked: what you gave the Captain is one (A18).
  for (const t of state.tasks) if (t.top === undefined) t.top = FLOW.wouldBeTop(t, state.agents.find((x) => x.id === t.agentId));
  for (const t of state.tasks) { t.comments = t.comments || []; t.approvals = t.approvals || []; t.priority = TASK_PRIORITIES.includes(t.priority) ? t.priority : 'medium'; if (t.status === 'review' && !t.stage) t.stage = 'human'; }
  state.trash = TRASH.prune(state.trash, now()); // blankSaid() follows with the first write or snapshot
}
normalizeState();
const tokenOf = (a) => agentTokens[a.id];
function giveToken(a) { agentTokens[a.id] = SECRETS.newToken(); MASK.learn([agentTokens[a.id]]); SECRETS.saveTokens(AGENT_TOKENS_FILE, agentTokens); }
function dropToken(aid) { life.quota.drop(aid); for (const m of [skillsLoaded, startedHere, carried, lookedAt]) m.delete(aid); for (const k of readParts.keys()) if (k.startsWith(`${aid}:`)) readParts.delete(k); // R5
  if (agentTokens[aid]) { delete agentTokens[aid]; SECRETS.saveTokens(AGENT_TOKENS_FILE, agentTokens); } }

SLIM.pruneState(state, now());
setInterval(() => { const n = state.trash.length; state.trash = TRASH.prune(state.trash, now()); if (SLIM.pruneState(state, now()) || n !== state.trash.length) save(); }, 3600e3).unref();

// What programs said about a problem is blanked when it comes in. This is the second look, before it is saved or sent, and on what an
// older version or a backup has. Only these fields: your own text and commands are yours.
const SAID = [[() => state.agents, ['lastError', 'limitHit', 'chatFallback', 'chatNote', 'flag']], [() => state.projects.map((p) => p.demo), ['error', 'output']], [() => state.merges.flatMap((m) => [m, ...(m.branches || [])]), ['error']]];
function blankSaid() { for (const [list, keys] of SAID) for (const x of list()) for (const k of keys) if (x && x[k]) x[k] = MASK.maskAll(x[k]); }
// At most one write every SAVE_MS, however often state changes (M5): a burst of changes is one write.
const SAVE_MS = 300;
let lastWritten = null, saveFailed = false;
function save() { if (!life.saveTimer) life.saveTimer = setTimeout(() => { life.saveTimer = null; writeState(); }, saveFailed ? 10000 : SAVE_MS); }
// R3: a full disk is said once and tried again every 10 seconds; it must not throw into whatever changed the state.
function writeState() {
  if (life.frozen) return; blankSaid();
  const json = JSON.stringify(state); // compact: indenting a large state took ~6 ms per write
  if (json === lastWritten && fs.existsSync(STATE_FILE)) return; // P3: a push often changes nothing that is saved
  try {
    putState(json); lastWritten = json;
    if (saveFailed) { saveFailed = false; push().logEvent('project', 'Keelfleet can save its state again.'); }
  } catch (e) {
    const first = !saveFailed; saveFailed = true; console.error('Could not save state:', e.message);
    if (first) push().logEvent('error', `Keelfleet can't save its state in ${DATA_DIR} (${e.message}). Free some space or fix the folder: what happens until then is lost if Keelfleet closes.`); else save();
  }
}
function putState(json) {
  try { PERSIST.backupState(STATE_FILE, BACKUP_DIR); } catch (e) { console.error('Could not back up state:', e.message); }
  const tmp = STATE_FILE + '.tmp';
  fs.writeFileSync(tmp, json, { mode: SECRETS.FILE_MODE });
  fs.renameSync(tmp, STATE_FILE);
}

const madeByAgents = (pid) => state.tasks.filter((t) => t.projectId === pid && t.createdBy !== 'You' && !['done', 'cancelled'].includes(t.status)); // counted, because there is a limit
life.quota = QUOTA.createQuota();
const P = (pid) => state.projects.find((x) => x.id === pid);
const A = (aid) => state.agents.find((x) => x.id === aid);
const teamOf = (pid) => state.agents.filter((x) => x.projectId === pid);
const managerOf = (pid, exceptId) => teamOf(pid).find((x) => x.level === 'manager' && x.id !== exceptId);
// ---------- skills per role (lib/skills.js, docs/design-role-skills.md) ----------
const SK = SKILLS.createSkills({ dataDir: DATA_DIR, defaultsDir: path.join(ROOT, 'skills', 'defaults') });
const skillsLoaded = new Map(); // agentId -> { skills, how: native | brief | none, why, copies } since its last start or task
// ---------- worktrees ----------
const BROWSER = BROWSERPATH.detect();
// ---------- live sessions ----------
const sessions = new Map(); // agentId -> session
// ---------- start queue (agents start a few seconds apart) ----------
const startQueue = [];
const pendingRestart = new Set();
const afterRestart = new Map(); // agentId -> { opts }: what it was given while it was restarting
const RESTART_NOTE = 'You were restarted by your manager. Check git status and your notes, then continue your task.';
const starting = new Map(); // agents whose CLI check is running, between the queue and spawnAgent

const carried = new Map(); // agentId -> the hand-off its last start took along: a start that fails gives it back (C20)
// ---------- switching an agent to another engine (e.g. when one subscription runs out) ----------
const LIMIT = /usage limit|limit reached|You've (?:used|hit) (?:9\d|100)% of your|rate limit(?:ed)?|out of credits|quota exceeded|try again (?:at|in|after)/i;
// ---------- permission requests: how risky, and who answers (lib/cmdrisk.js, lib/approvers.js) ----------
const asks = new Set(); // runs going on now: ended with the server
// ---------- waking the Captain (A11) ----------
const readParts = new Map(); // `${agent}:${request}` -> the parts of a long command it has read
const news = new Map();
// ---------- usage and budgets (lib/usage.js) ----------
// Counted per agent, task and model in p.usage, saved with the state. Only agents in Chat can be measured:
// a terminal has no numbers to read.
const runUsage = new Map(); // projectId -> what was spent since Keelfleet started
// ---------- what agents leave running (F8, lib/procs.js) ----------
const RUN_MARK = crypto.createHash('sha256').update(path.resolve(DATA_DIR)).digest('hex').slice(0, 12); // this Keelfleet's own agents, not another's
const CHANGES_DIR = /\b(cd|pushd|popd)\b/;
const tracker = PROCS.makeTracker({ file: path.join(DATA_DIR, 'running.json'), prefix: RUN_MARK, onChange: () => push().pushState() });
// ---------- changes ----------
const changes = new Map();
const lookedAt = new Map(); // agentId -> when its branch was last looked at, also when nothing was new
// P8: git work on finishing, integrating and merging doesn't block the server, so something else can happen in between. What
// must not be mixed takes turns, project by project. (Not from within a turn: it would wait for itself.)
const turns = new Map(); // projectId -> the end of its last turn
// ---------- tasks and the two-stage review ----------
const CHECK_QUIET_MS = Number(process.env.KEELFLEET_CHECK_QUIET_MS || 15000); // how long a checker may be quiet before it is reminded
const COMPACT_TOKENS = Number(process.env.KEELFLEET_COMPACT_TOKENS || 40000);
// ---------- risk-based routing (see lib/risk.js) ----------
const DESIGN_LINES = 400;
// J3: with or without a Critic on the team.
const TESTS_RULE = 'Its logic has automated tests in the project\'s own test command, the code that runs in the browser too: keep that logic in functions that work without a page, or give them a small stand-in for it.';
// H6: the first task of a lead on a goal that gets split.
const DESIGN_RULE = `The others build on this at the same time, so deliver only what each of them needs to start: the contract, a table of who owns which files, and minimal stubs. No finished modules unless every slice needs that very code; under ${DESIGN_LINES} lines besides a lockfile.`;
// ---------- contract watcher (lib/contracts.js) ----------
// C9: after Keelfleet starts nobody runs yet. That is no reason to go on without them: they get a minute once the team starts.
const startedHere = new Map(); // agentId -> when it first ran since Keelfleet started
// ---------- finishing a project: the merge into the main branch (A18, A19, A21, A22) ----------
// One short line per agent card: state, task, how long, what's blocking. See lib/status.js.
const statusTracker = ST.makeTracker();
// ---------- demos (A23; the process is in lib/demo.js) ----------
// You press Demo: the Captain works out the command (crew demo "<command>"), Keelfleet runs it from the main branch
// on a free port and shows the link. The command that worked is remembered, so the next demo starts at once.
const DEMO_ASK = /\b(?:demo|(?:run|start|launch|serve|open) (?:it|the (?:\w+ )?(?:app|api|site|server|page))(?: \w+){0,3} (?:locally|link|url|browser)|show me (?:it|the app|the api)(?: running| working)?|run the (?:app|api) for me)\b/i;
// F9: the demo's process is written down, so one that outlived a Keelfleet that was killed is stopped at the next start.
const DEMO_FILE = path.join(DATA_DIR, 'demos.json');
// ---------- websocket ----------
const allClients = new Set();

module.exports = { blankSaid, madeByAgents, state, PLAYBOOK_DIR, teamOf, save, stamp, life, SK, P, ENGINES, DATA_DIR, skillsLoaded, id, now, BROWSER, LOG_DIR, SCROLLBACK_BYTES, LOG_MAX_BYTES, sessions, CHATLOG, A, COMPACT_TOKENS, startQueue, pendingRestart, afterRestart, starting, START_SPACING_MS, carried, BIN_DIR, KEELFLEET_URL, tokenOf, startedHere, RUN_MARK, COLS, ROWS, UNKNOWN_SCREEN_MS, BRIEF_TIMEOUT_MS, allClients, CHANGES_DIR, LIMIT, asks, runUsage, news, tracker, isWorking, lookedAt, changes, turns, managerOf, DESIGN_LINES, BOOTED, CHECK_QUIET_MS, statusTracker, WORKING_WINDOW_MS, HOST, ROOT, PROJECTS_DIR, TOKEN_FILE, slug, giveToken, dropToken, writeState, BACKUP_DIR, STATE_FILE, emptyState, normalizeState, DEMO_ASK, DEMO_FILE, RESTART_COOLDOWN_MS, RESTART_NOTE, TESTS_RULE, DESIGN_RULE, readParts, PORT, recovered };
