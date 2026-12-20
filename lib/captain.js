// Captain commands: the Captain tags teammates in plain text, sent with `crew cmd "<text>"`.
//   @Builder 1a2b3c          assign task 1a2b3c to Builder (any task id in the text)
//   @Builder Add CSV export   create that task and assign it to Builder
//   @Builder unassign         take Builder's open tasks off it (also: standby; add a task id for just one)
//   @Builder pause            stop Builder and keep it stopped (also: hold)
//   @Builder resume           unpause Builder, or if it is not paused, unblock it (also: unpause)
//   cancel 1a2b3c             cancel a task
// Several commands can go in one message, one per @tag. parse() is plain data in, plain data out.

const KEYWORDS = { pause: 'pause', hold: 'pause', unpause: 'unpause', resume: 'resume', unassign: 'unassign', standby: 'unassign' };
const TASK_ID = /^[0-9a-f]{4,}$/i;

// text: the Captain's message. names: the team's agent names (to match names with spaces, e.g. "@Backend dev").
// Returns { commands: [{ kind, agent?, taskId?, title?, raw }], errors: [string] }.
function parse(text, names = []) {
  const src = String(text || '');
  const commands = []; const errors = [];
  // longest names first, so "@Builder Two" is not read as "@Builder" + "Two"
  const sorted = [...names].sort((a, b) => b.length - a.length);
  const lower = src.toLowerCase();
  const tags = [];
  for (let i = src.indexOf('@'); i >= 0; i = src.indexOf('@', i + 1)) {
    if (i > 0 && /[\w.]/.test(src[i - 1])) continue; // an email address, not a tag
    const rest = lower.slice(i + 1);
    const name = sorted.find((n) => rest.startsWith(n.toLowerCase()) && !/[\w-]/.test(rest[n.length] || ''));
    const token = name || (src.slice(i + 1).match(/^[\w.-]+/) || [''])[0].replace(/[.]+$/, '');
    if (!token) continue;
    tags.push({ at: i, agent: name || token, end: i + 1 + token.length, known: !!name });
  }
  // cancel commands outside tags
  for (const m of src.matchAll(/\bcancel\s+(?:task\s+)?#?([0-9a-f]{4,})\b/gi)) commands.push({ kind: 'cancel', taskId: m[1], raw: m[0] });

  tags.forEach((t, k) => {
    const stop = k + 1 < tags.length ? tags[k + 1].at : src.length;
    let body = src.slice(t.end, stop).split(/\n|;/)[0].replace(/^[\s:,–—-]+/, '').trim();
    body = body.replace(/\bcancel\s+(?:task\s+)?#?[0-9a-f]{4,}\b/gi, '').trim(); // a cancel inside the segment was taken above
    const raw = src.slice(t.at, t.end) + (body ? ` ${body}` : '');
    // with a team list, the tag must name a teammate; without one, the token is taken as written
    if (names.length && !t.known) { errors.push(`No teammate called "${t.agent}". Run crew team for names.`); return; }
    const words = body.split(/\s+/).filter(Boolean);
    const first = (words[0] || '').toLowerCase().replace(/[.!,:]+$/, '');
    const ids = words.map((w) => w.replace(/^#|[.!,:)]+$/g, '')).filter((w) => TASK_ID.test(w) && /\d/.test(w));
    if (KEYWORDS[first]) {
      const kind = KEYWORDS[first];
      commands.push({ kind, agent: t.agent, ...(ids[0] && kind === 'unassign' ? { taskId: ids[0] } : {}), raw });
    } else if (ids.length) commands.push({ kind: 'assign', agent: t.agent, taskId: ids[0], raw });
    else if (body) commands.push({ kind: 'assign', agent: t.agent, title: body.replace(/^(?:please\s+)?(?:take|do|work on|handle)\s*:?\s+/i, '').replace(/^["']|["']$/g, '').replace(/\.+$/, '').trim(), raw });
    else errors.push(`@${t.agent}: say what to do (a task id, a new task title, unassign, pause or resume).`);
  });
  if (!commands.length && !errors.length) errors.push('No command found. Tag a teammate (@Name <task id or title> | unassign | pause | resume) or write cancel <task id>.');
  return { commands, errors };
}

// Who may answer a permission request: lib/approvers.js.
// R-NPM: is this question really an order to install something? The agent runs that itself, and you get a permission request. Returns the
// command, or null. A question about a package, or which of two to use, isn't one.
const INSTALL = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add)\b|(?:pip3?|pipx|brew|cargo|gem|go|bundle|poetry|composer|apt|apt-get)\s+(?:install|add|get)\b|yarn(?=\s*(?:[.`'"]|$)))(?:\s+(?:-{1,2}[\w-]+|[@\w][\w@/.^~-]*\d[\w.-]*))*/i;
const ORDER = /\b(?:(?:can|could|would|will) you|please|you (?:need|have|should|must)(?: to)?|(?:need|want|ask|asking) (?:you|the human) to|(?:run|execute|do) (?:it|this|that) (?:yourself|for me|manually)|for me|on your (?:side|machine|end|computer))\b/i;
function asksToInstall(text) {
  for (const s of String(text).split(/(?<=[.!?\n])\s+/)) { const m = INSTALL.exec(s); if (m && ORDER.test(s) && /\b(?:run|execute|type|do|start|install)\b/i.test(s.slice(0, m.index) + s.slice(m.index + m[0].length).slice(0, 80)) && !/\b(?:should I|shall I|may I|can I)\b/i.test(s)) return m[0].trim(); } return null;
}
module.exports = { asksToInstall, parse, KEYWORDS };
