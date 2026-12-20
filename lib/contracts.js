// Contract watcher: when an agent finishes a task, find interface changes on its branch (removed, renamed or
// re-signatured functions and classes, changed routes) and which teammates' branches use them, so they can be
// told before the work is merged ("passes alone, fails together"). Matching is by name, line by line: it
// can miss changes and flag look-alikes, so its notes are heads-ups, never blocks.

const { tryGit, tryGitAsync } = require('./git');

const DEF_PATTERNS = [
  // JavaScript / TypeScript
  { lang: 'js', re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)\s*(\([^)]*\)?)/ },
  { lang: 'js', re: /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/ },
  { lang: 'js', re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { lang: 'ts', re: /^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/ },
  // Python
  { lang: 'py', re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*(\([^)]*\)?)/ },
  { lang: 'py', re: /^\s*class\s+([A-Za-z_]\w*)/ },
  // Java / Kotlin / C#
  { lang: 'java', re: /^\s*(?:public|protected|private|internal)\s+(?:static\s+|final\s+|abstract\s+|synchronized\s+|override\s+)*[\w<>\[\],.? ]+\s+([A-Za-z_]\w*)\s*(\([^)]*\)?)\s*(?:throws [\w., ]+)?\s*\{?\s*$/ },
  { lang: 'java', re: /^\s*(?:public|protected|private)?\s*(?:abstract\s+|final\s+)?(?:class|interface|record|enum)\s+([A-Za-z_]\w*)/ },
  // Go
  { lang: 'go', re: /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*(\([^)]*\))/ },
];

const ROUTE_PATTERNS = [
  /\b(?:app|router|server)\.(get|post|put|patch|delete|all)\(\s*['"`]([^'"`]+)/i,
  /@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*)?["']([^"']+)/,
  /@(?:app|router|bp|blueprint)\.(route|get|post|put|patch|delete)\(\s*['"]([^'"]+)/,
];

function parseDefs(lines) {
  const defs = new Map(); const routes = new Set();
  for (const line of lines) {
    for (const p of DEF_PATTERNS) {
      const m = line.match(p.re);
      if (m && !['if', 'for', 'while', 'switch', 'catch', 'return', 'new'].includes(m[1])) {
        defs.set(m[1], (m[2] || '').replace(/\s+/g, ' ').trim()); break;
      }
    }
    for (const r of ROUTE_PATTERNS) {
      const m = line.match(r);
      if (m) routes.add(`${m[1].toUpperCase()} ${m[2]}`);
    }
  }
  return { defs, routes };
}

// Interface changes in a unified diff (-U0): { changes: [{ kind, name, to?, text }], files }.
function changesInDiff(r) {
  if (!r.ok) return { changes: [], files: [] };
  const removed = [], added = [], files = new Set();
  for (const line of r.out.split('\n')) {
    if (line.startsWith('+++ b/')) files.add(line.slice(6));
    else if (line.startsWith('-') && !line.startsWith('---')) removed.push(line.slice(1));
    else if (line.startsWith('+') && !line.startsWith('+++')) added.push(line.slice(1));
  }
  const before = parseDefs(removed), after = parseDefs(added);
  const changes = [];
  for (const [name, sig] of before.defs) {
    if (!after.defs.has(name)) {
      // look for a likely rename: a new def with the same parameter list
      const renamed = [...after.defs].find(([n, s]) => !before.defs.has(n) && s && s === sig);
      changes.push(renamed
        ? { kind: 'renamed', name, to: renamed[0], text: `renamed \`${name}${sig}\` to \`${renamed[0]}${renamed[1]}\`` }
        : { kind: 'removed', name, text: `removed or moved \`${name}${sig}\`` });
    } else if (after.defs.get(name) !== sig && sig) {
      changes.push({ kind: 'signature', name, text: `changed \`${name}${sig}\` to \`${name}${after.defs.get(name)}\`` });
    }
  }
  for (const route of before.routes) if (!after.routes.has(route)) changes.push({ kind: 'route', name: route.split(' ')[1], text: `removed or changed route \`${route}\`` });
  return { changes, files: [...files] };
}
const diffArgs = (fromSha, toSha) => ['diff', '-U0', '--no-color', '--no-ext-diff', `${fromSha}..${toSha}`];
// Interface changes between two commits in a worktree.
const interfaceChanges = (dir, fromSha, toSha) => changesInDiff(tryGit(dir, diffArgs(fromSha, toSha)));
const interfaceChangesAsync = async (dir, fromSha, toSha) => changesInDiff(await tryGitAsync(dir, diffArgs(fromSha, toSha)));

// Which files in `dir` reference `name`? (word match, capped)
const grepArgs = (name) => ['grep', '-l', '-w', '-F', '--', name];
const usedIn = (r) => (r.ok ? r.out.split('\n').filter((f) => f && !f.startsWith('.keelfleet/')).slice(0, 8) : []);
function usages(dir, name) { return !name || name.length < 3 ? [] : usedIn(tryGit(dir, grepArgs(name))); }
async function usagesAsync(dir, name) { return !name || name.length < 3 ? [] : usedIn(await tryGitAsync(dir, grepArgs(name))); }

// What to tell each affected teammate, and what to note on the task. usage: [{ agent: { id, name }, hits: [{ change, files }] }].
// Returns { notes: [{ agentId, text }], comment } (comment null when nobody is affected).
const MAX_LISTED = 5;
function contractNotes({ author, task, usage }) {
  const affected = usage.filter((u) => u.hits.length);
  if (!affected.length) return { notes: [], comment: null };
  const line = (h) => `${h.change.text} (used in ${h.files.slice(0, 3).join(', ')}${h.files.length > 3 ? ', …' : ''})`;
  const notes = affected.map((u) => {
    const hits = u.hits.slice(0, MAX_LISTED);
    return { agentId: u.agent.id, text: `Heads-up: ${author.name} finished task ${task.id} "${task.title}" and, on their branch, ${hits.map(line).join('; ')}${u.hits.length > MAX_LISTED ? `; and ${u.hits.length - MAX_LISTED} more` : ''}. Your branch uses ${u.hits.length > 1 ? 'these' : 'it'}. Check your code still fits once their work is merged, and talk to them with crew ask or a task comment if it doesn't.` };
  });
  const comment = `Contract check: this changes code that teammates use. ${affected.map((u) => `${u.agent.name}: ${u.hits.slice(0, MAX_LISTED).map((h) => h.change.text).join('; ')}`).join(' · ')}. They were told.`;
  return { notes, comment };
}

module.exports = { interfaceChanges, interfaceChangesAsync, usages, usagesAsync, parseDefs, contractNotes };
