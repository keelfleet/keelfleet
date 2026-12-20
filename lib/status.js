// One short status line per agent: what it is doing, which task, for how long, and what blocks it.
// Built only from what Keelfleet already sees: the agent's terminal screen, its tasks, prompts and questions.

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const shortPath = (p) => { const parts = String(p).replace(/^["'`]|["'`]$/g, '').split('/').filter(Boolean); return parts.slice(-2).join('/') || p; };
const TEST_CMD = /\b(?:npm (?:run )?test|npm t\b|yarn test|pnpm test|pytest|jest|vitest|mocha|go test|cargo test|mvn test|gradle test|node --test|rspec|phpunit|make test)\b/;

// Tool lines as each CLI prints them. Each returns { tool, arg }.
const TOOL_LINES = [
  // Claude Code: "⏺ Bash(npm test)", "⏺ Update(src/app.js)", "● Read(README.md)"
  (l) => { const m = l.match(/^\s*[⏺●]\s*([A-Z][A-Za-z]+)\((.*?)\)?\s*$/); return m && { tool: m[1], arg: m[2] }; },
  // Codex: "• Running npm test", "• Ran npm test", "• Edited src/app.js (+3 -1)", "• Explored"
  (l) => { const m = l.match(/^\s*•\s+(Running|Ran|Edited|Editing|Added|Deleted|Explored|Exploring|Updated Plan|Searched|Searching|Read|Reading)\b\s*(.*)$/); return m && { tool: m[1], arg: m[2].replace(/\s*\([+-]\d+[^)]*\)\s*$/, '') }; },
  // Codex explore details: "  └ Read server.js", "    Search foo in lib"
  (l) => { const m = l.match(/^\s*(?:└|├)\s*(Read|Search|List)\s+(.*)$/); return m && { tool: m[1], arg: m[2] }; },
  // Gemini CLI: "✓  Shell npm test", "⊷  ReadFile src/a.js", "│ ✓  Edit app.js: …"
  (l) => { const m = l.match(/^[\s│]*[✓✔⊷✕x?o]\s+(Shell|ReadFile|ReadManyFiles|ReadFolder|WriteFile|Edit|SearchText|FindFiles|GoogleSearch|WebFetch|Save Memory)\b\s*(.*?)[\s│]*$/); return m && { tool: m[1], arg: m[2].replace(/:.*$/, '') }; },
];
// "Busy" indicators with no tool shown: Claude's spinner, Codex's "Working (12s • esc to interrupt)", Gemini's "(esc to cancel, 5s)".
const SPINNER = /^\s*[✻✶✳✢✽·*⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏•]\s*\S.*(?:esc to interrupt|esc to cancel)/i;
// A Claude assistant prose line ("⏺ I'll fix the test next.") ends the previous tool call.
const PROSE = /^\s*[⏺●]\s+(?![A-Z][A-Za-z]+\()\S/;

function verbFor(tool, arg) {
  const t = tool.toLowerCase(); const a = clip(arg, 60);
  if (/^(bash|shell|running|ran)$/.test(t)) return a ? (TEST_CMD.test(a) ? `running tests (${clip(a, 32)})` : `running ${clip(a, 40)}`) : 'running a command';
  if (/^(edit|update|multiedit|write|writefile|create|edited|editing|added|notebookedit)$/.test(t)) return a ? `editing ${shortPath(a)}` : 'editing files';
  if (t === 'deleted') return a ? `deleting ${shortPath(a)}` : 'deleting files';
  if (/^(read|reading|readfile|readmanyfiles|view)$/.test(t)) return a ? `reading ${shortPath(a)}` : 'reading files';
  if (/^(grep|glob|search|searched|searching|searchtext|findfiles|ls|list|readfolder|explored|exploring)$/.test(t)) return 'searching the code';
  if (/^(webfetch|fetch|websearch|googlesearch)$/.test(t)) return 'researching on the web';
  if (/^(task|agent)$/.test(t)) return 'running a subagent';
  if (/^(todowrite|updated plan|plan)$/.test(t)) return 'planning';
  return `using ${tool}`;
}

// What the agent is doing right now, from the visible screen. Returns a short phrase or null.
function readActivity(text) {
  const lines = String(text || '').split('\n').filter((l) => l.trim());
  const tail = lines.slice(-30);
  let spinner = false;
  for (let i = tail.length - 1; i >= 0; i--) {
    const l = tail[i];
    if (SPINNER.test(l)) { spinner = true; continue; }
    for (const f of TOOL_LINES) { const hit = f(l); if (hit) return verbFor(hit.tool, hit.arg); }
    if (PROSE.test(l)) break;
  }
  return spinner ? 'thinking' : null;
}

// Is the CLI showing that it is busy (its spinner or an "esc to interrupt" hint)?
const busyScreen = (text) => String(text || '').split('\n').slice(-12).some((l) => SPINNER.test(l) || /\besc to (?:interrupt|cancel)\b.*\)?\s*$/i.test(l) && /\d+s|working|thinking/i.test(l));

function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60); if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

const LABEL = { paused: 'Paused', working: 'Working', idle: 'Idle', blocked: 'Blocked', review: 'In review', starting: 'Starting', stopped: 'Stopped', error: 'Error' };

// Decide state, task and blocker. Input is plain data so this is easy to test:
// { error, paused (who paused it), pausedAt, queued, live, ready, screenBlock, prompt, question, limitHit, doing, review, reviewWaitingFor, working, activity,
//   startedAt, lastOutputAt }
// First match wins. A doing task outranks an older review (the agent is back at work).
function describe(x) {
  const task = x.doing || x.review || null;
  const risk = task && task.risk ? task.risk.level || task.risk : null;
  const base = { task: task ? { id: task.id, title: task.title, risk } : null, activity: null, blocker: null, anchor: null };
  if (x.error) return { ...base, state: 'error', blocker: { kind: 'error', text: `couldn't start: ${clip(x.error, 60)}` } };
  if (x.paused) return { ...base, state: 'paused', blocker: { kind: 'paused', text: `paused by ${x.paused === true ? 'the team' : x.paused}` }, anchor: x.pausedAt || null };
  if (x.queued) return { ...base, state: 'starting', blocker: { kind: 'queued', text: 'in the start queue' } };
  if (x.prompt) {
    const pr = x.prompt;
    // "Do you want to proceed? Command: rm -rf build" → the command is the useful part on one line.
    const ask = String(pr.question || '').replace(/^(?:Do you want to proceed\?|Proceed\?|Allow\?)\s*Command:\s*/i, '');
    const text = pr.kind === 'login' ? 'needs sign-in' : `permission: "${clip(ask, 48)}"${pr.routedTo === 'captain' ? ' (Captain deciding)' : pr.routedTo === 'lead' ? ` (${pr.approverName || 'its lead'} deciding)` : ' (needs you)'}`;
    return { ...base, state: 'blocked', blocker: { kind: pr.kind === 'login' ? 'login' : 'permission', text }, anchor: pr.at || null };
  }
  if (x.question) return { ...base, state: 'blocked', blocker: { kind: 'question', text: `needs your answer: "${clip(x.question.text, 48)}"` }, anchor: x.question.at || null };
  if (x.live && x.screenBlock) return { ...base, state: 'blocked', blocker: { kind: 'screen', text: 'prompt on screen' } };
  if (!x.doing && x.review) return { ...base, state: 'review', blocker: { kind: 'review', text: x.checkedBy ? `waiting on ${x.checkedBy}'s review` : `waiting for ${x.reviewWaitingFor || 'review'}` }, anchor: x.review.stageAt || null };
  if (!x.live) return { ...base, state: 'stopped', anchor: x.lastOutputAt || null };
  if (!x.ready) return { ...base, state: 'starting', blocker: { kind: 'starting', text: 'waiting for its ready screen' }, anchor: x.startedAt || null };
  if (x.limitHit) return { ...base, state: 'blocked', blocker: { kind: 'limit', text: 'at its usage limit' } };
  if (x.working) return { ...base, state: 'working', activity: x.activity || null };
  return { ...base, state: 'idle', anchor: x.lastOutputAt || null };
}

// The line's parts, without the duration (the browser appends a live one).
// A finished task carries its risk level (low, medium, high: see lib/risk.js) right after its title.
function parts(d, { live = true } = {}) {
  const out = [LABEL[d.state] || d.state];
  if (d.task) { out.push(`"${clip(d.task.title, 40)}"`); if (d.task.risk) out.push(d.task.risk === 'large' ? 'large change' : `${d.task.risk} risk`); }
  else if (live && ['working', 'idle', 'blocked'].includes(d.state)) out.push('no task');
  if (d.activity) out.push(d.activity);
  if (d.blocker) out.push(d.blocker.text);
  return out;
}

// Keeps "since" stable across snapshots: it moves only when the state, task or blocker changes,
// unless the server knows the exact time (prompt opened, last output, review requested…).
function makeTracker() {
  const seen = new Map();
  return {
    since(agentId, d, t) {
      const key = `${d.state}|${d.task ? d.task.id : ''}|${d.blocker ? d.blocker.kind : ''}`;
      const prev = seen.get(agentId);
      const since = d.anchor != null ? Math.min(d.anchor, t) : prev && prev.key === key ? prev.since : t;
      seen.set(agentId, { key, since });
      return since;
    },
    forget(agentId) { seen.delete(agentId); },
  };
}

function statusLine(d, since, t, opts) {
  const p = parts(d, opts);
  return { state: d.state, task: d.task, activity: d.activity, blocker: d.blocker, parts: p, since, text: [...p, duration(t - since)].join(' · ') };
}

module.exports = { readActivity, busyScreen, describe, parts, duration, makeTracker, statusLine };
