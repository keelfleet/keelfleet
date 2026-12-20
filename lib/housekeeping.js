// Project housekeeping: moving a project whose folder moved, and finding what removed agents left behind
// (worktrees, branches, terminal logs). Pure functions, unit-tested in test/housekeeping.test.js.
const path = require('path');

const within = (p, root) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// A path under oldRoot, moved to the same place under newRoot. Paths elsewhere are returned unchanged.
function movePath(p, oldRoot, newRoot) {
  if (!p || !within(p, oldRoot)) return p;
  return path.join(newRoot, path.relative(oldRoot, p));
}

// Why a project can't be moved to `target`, or null. info: { exists, isDir, otherProject (name or null), same }.
function relocateError(target, { exists, isDir, otherProject, same }) {
  if (!target || !path.isAbsolute(target)) return 'Give the full path of the project\'s folder.';
  if (!exists) return `Folder not found: ${target}`;
  if (!isDir) return `${target} is not a folder.`;
  if (otherProject) return `That folder is already the project "${otherProject}".`;
  if (same) return 'The project is already in that folder.';
  return null;
}

// Agent branches are keelfleet/<slug> (helm/<slug> before the rename).
const AGENT_BRANCH = /^(keelfleet|helm)\//;

// What a project holds that no agent uses any more.
// - worktreeDirs: folders in <project>/.keelfleet/worktrees.
// - branches: [{ name, merged }] local branches; merged: whether it is in the checked-out branch.
// - inUse: { cwds: [...], branches: [...] } of the project's agents; current: the checked-out branch.
// Returns { worktrees: [path], branches: [{ name, merged }] }. Only agent branches are ever listed.
function leftovers({ worktreeDirs = [], branches = [], inUse = {}, current = '' }) {
  const cwds = new Set(inUse.cwds || []); const used = new Set(inUse.branches || []);
  return {
    worktrees: worktreeDirs.filter((d) => !cwds.has(d)).sort(),
    branches: branches.filter((b) => AGENT_BRANCH.test(b.name) && !used.has(b.name) && b.name !== current).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// Terminal log files (<agentId>.log / .screen) of agents that no longer exist. files: names in the logs folder.
function orphanLogs(files, agentIds) {
  const ids = new Set(agentIds);
  return files.filter((f) => { const m = /^([a-f0-9]+)\.(log|screen|chat\.jsonl)$/.exec(f); return m && !ids.has(m[1]); }).sort();
}

// Of what the browser asked to delete, only what is still a leftover: the browser can never name another path.
function pick(asked, allowed) {
  const ok = new Set(allowed);
  return [...new Set((Array.isArray(asked) ? asked : []).map(String))].filter((x) => ok.has(x));
}

module.exports = { movePath, relocateError, leftovers, orphanLogs, pick, AGENT_BRANCH };
