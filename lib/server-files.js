// The files agents read (memory, notes, lessons, their brief) and the worktree each of them works in.
// Given first: these modules need each other, and functions are there before the rest of a file has run.
module.exports = { folderMissing, migrateLegacyProject, keelfleetDir, scratchDir, logFile, ensureProjectFiles, ensureNotes, writeRoleFile, ensurePlaybook, ensureWorktree, memoryFile, notesFile, roleFile, briefSig, briefing, branchOf, appendNotes, written, lessonsFile, missingError };
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const G = require('./git');
const { ROLES, LEVELS, roleBrief } = require('./roles');
const RTK = require('./rtk');
const FLOW = require('./flow');
const MASK = require('./mask');
const PLAIN = require('./plainfile');
const BROWSERPATH = require('./browserpath');
const { PLAYBOOK_DIR, teamOf, stamp, DATA_DIR, BROWSER } = require('./server-state');
const { skillText, taskKinds } = require('./server-skills');
const { rtkOn } = require('./server-start');

// ---------- files agents read (context that never gets lost) ----------
// The folder of a project that was moved or deleted outside Keelfleet is never re-created: it is shown as
// missing until it is relocated (or the project removed).
function folderMissing(p) { return !fs.existsSync(p.path); }
function missingError(p) { return `The folder of "${p.name}" is missing: ${p.path}. If you moved it, use Relocate in the project's settings.`; }
function keelfleetDir(p) { return path.join(p.path, '.keelfleet'); }
function memoryFile(p) { return path.join(keelfleetDir(p), 'memory.md'); }
function logFile(p) { return path.join(keelfleetDir(p), 'log.md'); }
function lessonsFile(p) { return path.join(keelfleetDir(p), 'lessons.md'); }
function notesFile(p, a) { return path.join(keelfleetDir(p), 'agents', `${a.slug}.md`); }
function roleFile(p, a) { return path.join(keelfleetDir(p), 'roles', `${a.slug}.md`); }
// A3: each agent's own scratch folder, inside the project: temporary files, clones and worktrees go here.
function scratchDir(p, a) { return path.join(keelfleetDir(p), 'tmp', a.slug); }
const playbookFile = (roleKey) => path.join(PLAYBOOK_DIR, `${roleKey}.md`);

// Agent branches: keelfleet/<slug>. Agents made before the rename keep their helm/<slug> branch (a.branch).
function branchOf(a) { return a.branch || `keelfleet/${a.slug}`; }

// Before the rename each project kept its files (memory, notes, agent worktrees) in <project>/.helm.
// Move that folder to .keelfleet once, repair the moved git worktrees, and keep existing agent branches.
function migrateLegacyProject(p) {
  const oldDir = path.join(p.path, '.helm'), newDir = keelfleetDir(p);
  const team = teamOf(p.id);
  // Only Keelfleet's own old folder. A project can have a .helm of its own.
  const ours = () => fs.existsSync(path.join(oldDir, 'memory.md')) && fs.existsSync(path.join(oldDir, 'agents')) && !(G.isRepo(p.path) && G.tryGit(p.path, ['ls-files', '--', '.helm']).out);
  if (fs.existsSync(oldDir) && !fs.existsSync(newDir) && ours()) {
    try { fs.renameSync(oldDir, newDir); } catch (e) { console.error(`Could not move ${oldDir}:`, e.message); return; }
    const wtRoot = path.join(newDir, 'worktrees');
    const wts = fs.existsSync(wtRoot) ? fs.readdirSync(wtRoot).map((d) => path.join(wtRoot, d)) : [];
    if (wts.length && G.isRepo(p.path)) G.tryGit(p.path, ['worktree', 'repair', ...wts]);
    for (const wt of wts) fs.rmSync(path.join(wt, '.helm-agent.json'), { force: true });
    for (const a of team) if (a.cwd && a.cwd.startsWith(oldDir + path.sep)) a.cwd = newDir + a.cwd.slice(oldDir.length);
    if (G.isRepo(p.path)) G.excludeKeelfleetDir(p.path);
    console.log(`Moved ${oldDir} to ${newDir}`);
  }
  if (!G.isRepo(p.path)) return;
  const hasBranch = (b) => G.tryGit(p.path, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).ok;
  for (const a of team) if (a.isolate && !a.branch && hasBranch(`helm/${a.slug}`) && !hasBranch(`keelfleet/${a.slug}`)) a.branch = `helm/${a.slug}`;
}

function ensureProjectFiles(p) {
  if (folderMissing(p)) throw new Error(missingError(p));
  if (!PLAIN.straight(p.path, keelfleetDir(p))) throw new Error(`${keelfleetDir(p)} is a link. Keelfleet leaves what it points to alone; delete the link.`);
  for (const d of ['agents', 'roles', 'reviews', 'tmp']) fs.mkdirSync(path.join(keelfleetDir(p), d), { recursive: true });
  if (!fs.existsSync(memoryFile(p))) {
    PLAIN.write(memoryFile(p), `# ${p.name}: shared memory\n\nEvery agent reads this before starting. Keep it short and current:\ngoals, decisions, conventions, how to run and test, gotchas.\n\n## Goal\n\n## Decisions\n\n## Conventions\n\n## How to run and test\n`, p.path);
  }
  if (!fs.existsSync(lessonsFile(p))) PLAIN.write(lessonsFile(p), `# ${p.name}: project lessons\n\nApproved lessons that apply to anyone working on this project.\n\n`, p.path);
  G.excludeKeelfleetDir(p.path, ['.keelfleet/', '.claude/']);
}
function ensureNotes(p, a) {
  const f = notesFile(p, a);
  if (!fs.existsSync(f)) PLAIN.write(f, `# ${a.name}: working notes\n\nRole: ${ROLES[a.roleKey].label} (${LEVELS[a.level].label})\n\n## Current task\n\n## Progress\n\n## Next steps\n\n## Log\n`, p.path);
  return f;
}
function ensurePlaybook(roleKey) {
  const f = playbookFile(roleKey);
  if (!fs.existsSync(f)) fs.writeFileSync(f, `# ${ROLES[roleKey].label}: learned playbook\n\nLessons approved from past work by agents in this role, across all projects.\n\n`, { mode: 0o600 });
  return f;
}
function writeRoleFile(p, a) {
  // Copy the role playbook into the project's .keelfleet folder, which every agent can already read.
  const copy = path.join(keelfleetDir(p), 'playbooks', `${a.roleKey}.md`);
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  PLAIN.write(copy, fs.readFileSync(ensurePlaybook(a.roleKey), 'utf8'), p.path);
  PLAIN.write(roleFile(p, a), roleBrief(a.roleKey, { name: a.name, purpose: a.purpose, levelOverride: a.level, playbookPath: copy, lessons: lessonsFile(p) }), p.path);
}
function appendNotes(p, a, line) { try { PLAIN.append(ensureNotes(p, a), `- [${stamp()}] ${MASK.mask(line)}\n`, p.path); } catch { /* ignore */ } }
// ---------- worktrees ----------
function ensureWorktree(p, a) {
  if (!a.isolate || !G.isRepo(p.path)) return p.path;
  const wt = path.join(keelfleetDir(p), 'worktrees', a.slug);
  if (!PLAIN.straight(p.path, wt)) throw new Error(`${wt} is a link, or in a linked folder. Delete the link, then start ${a.name} again.`); // nothing is written through a link an agent left
  if (!a.baseBranch && !G.currentBranch(p.path)) throw new Error(`"${p.name}" has no commits yet, so there is nothing to start a branch from. Make a first commit in ${p.path}, then start ${a.name} again.`);
  const base = a.baseBranch || G.currentBranch(p.path); G.addWorktree(p.path, wt, branchOf(a), base); a.baseBranch = base;
  return wt;
}

// The first message of a conversation. In Chat it carries the role brief and what the team has written down, so the
// agent needs no extra steps to read them; a terminal takes one line, so there it names the files.
const fileText = (f, p) => { try { return PLAIN.read(f, p.path).trim(); } catch { return ''; } };
// What was added to a file that starts as a template: its headings and opening lines say nothing.
function written(f, p) { return fileText(f, p).split('\n').filter((l) => /^\s*(?:[-*]|\d+\.)\s+\S/.test(l) || /^\s{2,}\S/.test(l)).join('\n'); }
const clipEnd = (t, n, f) => (t.length > n ? `(older entries are in ${f})\n…${t.slice(-n)}` : t);
// J1: where a brief has an agent look, and where never. J2: the browser is looked up once, here.
const READ_RULE = 'Read only files inside your own folder, and the ones Keelfleet names to you. Never look in your home folder, its dotfiles, .claude, or folders above the project, not even to see what is there.';
// T1: what a conversation was told about its agent. While that is the same, a resumed one gets only its task.
function briefSig(a) { return crypto.createHash('sha256').update(JSON.stringify([a.name, a.roleKey, a.level, a.purpose || ''])).digest('hex').slice(0, 16); }
const trimEnd = (t) => String(t).trim().replace(/(?<!\.)\.$/, ''); // "Do it." + ". Work only …" (T12)
// again: this conversation has its brief already. more: something else follows in the same message.
function briefing(p, a, task, { inline = false, step = false, again = false, more = false } = {}) {
  const parts = again ? [`You are still ${a.name}, and how you work hasn't changed (your role brief is at ${roleFile(p, a)} if you need it).`] : [`You are ${a.name}, the ${ROLES[a.roleKey].label.toLowerCase()} (${LEVELS[a.level].label.toLowerCase()} level) on a team of AI agents coordinated by Keelfleet.`];
  const rtk = RTK.rulesFor(DATA_DIR, a.engine); const sep = inline ? '\n\n' : ' ';
  if (again) { /* it has the rest */ } else if (inline) {
    parts.push(fileText(roleFile(p, a), p));
    const memory = written(memoryFile(p), p); const lessons = [written(path.join(keelfleetDir(p), 'playbooks', `${a.roleKey}.md`), p), written(lessonsFile(p), p)].filter(Boolean).join('\n');
    parts.push(memory ? `Shared project memory (${memoryFile(p)}):\n${clipEnd(memory, 3000, memoryFile(p))}` : `The shared project memory (${memoryFile(p)}) is still empty.`);
    if (lessons) parts.push(`Lessons:\n${clipEnd(lessons, 3000, lessonsFile(p))}`);
  } else {
    parts.push(`First read your role brief at ${roleFile(p, a)}: it explains how to work in your role and the \`crew\` commands you can run in your shell.`,
      `Then read the shared project memory at ${memoryFile(p)} and your notes.`);
  }
  if (!again) parts.push(`$KEELFLEET_SCRATCH is ${scratchDir(p, a)}. Your notes are at ${notesFile(p, a)}: crew note adds to them, so the work survives a restart.`);
  if (!again) parts.push(READ_RULE);
  if (!again && ['qa', 'developer', 'junior', 'lead', 'reviewer'].includes(a.roleKey)) parts.push(BROWSERPATH.text(BROWSER));
  if (!again && rtk && rtkOn(a.engine)) parts.push(`RTK is installed here to shorten command output: follow ${rtk} when you run shell commands.`);
  if (fileText(notesFile(p, a), p).split('\n').slice(-3).some((l) => /HAND-OFF/.test(l))) parts.push('Your notes end with a HAND-OFF line: you were just moved to a new AI engine mid-task. Continue from that point (check git status and git log in your branch first).');
  const plans = task ? (p.teamPlans || []).filter((x) => x.kind !== 'grow' && x.taskId === task.id) : []; const planned = plans.some((x) => x.status === 'accepted'); const asked = plans.some((x) => x.status === 'open'); // T2
  if (step) { /* the note that follows says what this conversation is for */ } else if (task && FLOW.isTop(task)) parts.push(`Your top-level task (id ${task.id}), from the human: ${trimEnd(task.title)}${task.detail ? `. Details: ${trimEnd(task.detail)}` : ''}. You manage it: ${planned ? "the human accepted your plan, so don't propose one again. Carry on from where the work stands (crew tasks):" : asked ? 'your plan is waiting for the human, so end your turn. Once it is accepted,' : 'first crew propose (plan and team), and end your turn. Once it is accepted,'} give the team its parts with crew task add and end your turn while they work. When every part is approved, run crew done as your role brief says; the human then approves it and the merge.`);
  else if (task) parts.push(`Your task (id ${task.id}): ${trimEnd(task.title)}${task.detail ? `. Details: ${trimEnd(task.detail)}` : ''}. Work only in your current directory (your own branch). When it is finished, commit, then run \`crew done "<what you changed and how you tested it>"\`.`);
  else if (!more) parts.push('Then say briefly that you are ready and wait for a task.');
  if (task && !step) { const how = skillText(a, task, taskKinds(a, task)).trim(); if (how) parts.push(how); }
  return parts.join(sep);
}
