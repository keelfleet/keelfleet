// Chat view: one event format for every engine, and an adapter per engine that speaks the CLI's structured mode.
// See docs/design-chat-view.md. Adapters are pure: they take the CLI's output lines and return chat events, the
// lines to write back, and actions for the server. They never touch processes or files, so recorded sessions
// (test/fixtures/chat) can replay through them in unit tests.
//
// Chat events: { type, ...fields }. The server adds id, at and agentId.
//   message            role: 'agent' | 'you' | 'keelfleet', text (Markdown)
//   tool_call          toolId, name, title (one line), input (clipped), files, parentId
//   tool_result        toolId, ok, text (clipped), exitCode, files
//   permission_request promptId, tool, title, detail, routedTo, sensitive (added by the server after routing)
//   status             state: 'starting' | 'working' | 'idle' | 'stopped', text
//   error              text, fatal
// Actions: { type: 'session', id } | { type: 'ready' } | { type: 'turn', state: 'start' | 'end' }
//   | { type: 'permission', key, tool, title, detail, input, sensitiveText } | { type: 'limit', text }
//   | { type: 'usage', session, models: { name: { input, output, cacheRead, cacheWrite, cost } }, running, cost } (lib/usage.js)
//   | { type: 'context', tokens } (how much the model read for its last step) | { type: 'output', chars } (command output the agent was given) | { type: 'lost' } (the conversation to resume is gone) | { type: 'bad', why, fatal } (the stream doesn't look right;
//   fatal: the protocol failed, not just a stray line)

const { mask } = require('./mask');
const CLIP = 4000;
const clip = (s, n = CLIP) => {
  let t = String(s == null ? '' : s);
  if (t.length <= n) return t;
  t = mask(t); if (t.length <= n) return t; // G15: before the cut, or half a key would no longer look like one
  const head = t.slice(0, Math.floor(n * 0.7)); const tail = t.slice(-Math.floor(n * 0.25));
  return `${head}\n… (${t.length - head.length - tail.length} characters not shown) …\n${tail}`;
};
const oneLine = (s, n = 160) => { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); const m = mask(t); return m.length > n ? `${m.slice(0, n - 1)}…` : m; }; // KF-F04: before any cut, and also a short one
const LIMIT = /usage limit|limit reached|rate limit(?:ed)?|out of credits|quota exceeded|try again (?:at|in|after)/i;

// The text of a tool result: a string, or a list of { type: 'text', text } blocks.
function resultText(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (b && b.type === 'text' ? b.text : b && b.type ? `[${b.type}]` : '')).filter(Boolean).join('\n');
  return c == null ? '' : JSON.stringify(c);
}
// A file path as the agent's working folder sees it.
const rel = (p, cwd) => { const s = String(p || ''); return cwd && s.startsWith(`${cwd}/`) ? s.slice(cwd.length + 1) : s; };

// One line that says what a Claude tool call does, and the files it touches.
function describeTool(name, input = {}, cwd = '') {
  const i = input || {};
  const file = i.file_path || i.notebook_path || i.path;
  switch (name) {
    case 'Bash': return { title: oneLine(i.command), files: [] };
    case 'Read': return { title: `Read ${rel(file, cwd)}`, files: [] };
    case 'Edit': case 'MultiEdit': case 'Write': case 'NotebookEdit': return { title: `${name === 'Write' ? 'Write' : 'Edit'} ${rel(file, cwd)}`, files: file ? [rel(file, cwd)] : [] };
    case 'Grep': return { title: `Search for ${oneLine(i.pattern, 80)}${i.path ? ` in ${rel(i.path, cwd)}` : ''}`, files: [] };
    case 'Glob': return { title: `Find ${oneLine(i.pattern, 80)}`, files: [] };
    case 'WebFetch': return { title: `Fetch ${oneLine(i.url, 120)}`, files: [] };
    case 'WebSearch': return { title: `Search the web: ${oneLine(i.query, 100)}`, files: [] };
    case 'Task': case 'Agent': return { title: `Subagent: ${oneLine(i.description || i.prompt, 100)}`, files: [] };
    case 'TodoWrite': return { title: 'Update its to-do list', files: [] };
    default: {
      const first = Object.values(i).find((v) => typeof v === 'string');
      return { title: oneLine(first ? `${name}: ${first}` : name), files: [] };
    }
  }
}
const clipInput = (input) => clip(JSON.stringify(input || {}, null, 2), 1500);

// ---------- Claude Code: claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio ----------
function claudeAdapter({ cwd = '' } = {}) {
  const pending = new Map(); // request_id -> the tool input (an allow must send it back as updatedInput)
  let seenJson = false; let busy = false; let modelName = '';
  const line = (o) => JSON.stringify(o);
  // Claude's totals per model run on for the whole conversation; its own cost estimate comes with them.
  function usageOf(m) {
    const of = (u, cost) => ({ input: u.inputTokens ?? u.input_tokens, output: u.outputTokens ?? u.output_tokens, cacheRead: u.cacheReadInputTokens ?? u.cache_read_input_tokens, cacheWrite: u.cacheCreationInputTokens ?? u.cache_creation_input_tokens, cost });
    if (m.modelUsage && Object.keys(m.modelUsage).length) return { type: 'usage', session: m.session_id, running: true, models: Object.fromEntries(Object.entries(m.modelUsage).map(([k, u]) => [k, of(u, u.costUSD)])) };
    return m.usage ? { type: 'usage', session: m.session_id, running: false, models: { [modelName || 'claude']: of(m.usage) }, cost: m.total_cost_usd } : null;
  }
  return {
    kind: 'claude',
    get busy() { return busy; },
    get ok() { return seenJson; },
    start() { return { writes: [] }; }, // Claude reads stdin right away; it writes nothing until the first message
    send(text) { busy = true; return { writes: [line({ type: 'user', message: { role: 'user', content: String(text) }, parent_tool_use_id: null, session_id: '' })] }; },
    answer(key, allow, by = 'Keelfleet', why = '') {
      if (!pending.has(key)) return { writes: [] };
      const input = pending.get(key); pending.delete(key);
      const response = allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: `${by} denied this request${why ? `: ${why}` : '.'}` };
      return { writes: [line({ type: 'control_response', response: { subtype: 'success', request_id: key, response } })] };
    },
    interrupt() { return { writes: [], signal: 'SIGINT' }; },
    compact(keep) { return this.send(`/compact ${keep}`); }, // its own command: it shortens the conversation
    onLine(raw) {
      const out = { events: [], writes: [], actions: [] };
      const s = String(raw).trim(); if (!s) return out;
      let m; try { m = JSON.parse(s); } catch { if (!seenJson) out.actions.push({ type: 'bad', why: `unexpected output: ${oneLine(s, 120)}` }); return out; }
      if (!m || typeof m !== 'object' || typeof m.type !== 'string') { if (!seenJson) out.actions.push({ type: 'bad', why: 'output is not stream-json' }); return out; }
      seenJson = true;
      const parent = m.parent_tool_use_id || null;
      switch (m.type) {
        case 'system':
          if (m.subtype === 'init' && m.session_id) { busy = true; modelName = m.model || modelName; out.actions.push({ type: 'session', id: m.session_id }, { type: 'turn', state: 'start' }); }
          // (system/permission_denied is followed by a failed tool_result with the same text: that one is shown)
          else if (m.subtype === 'api_retry') out.events.push({ type: 'status', state: 'working', text: `Retrying after an API error (attempt ${m.attempt || '?'} of ${m.max_retries || '?'})` });
          break;
        case 'assistant':
          if (!busy) { busy = true; out.actions.push({ type: 'turn', state: 'start' }); }
          if (!parent && m.message && m.message.usage) { const u = m.message.usage; out.actions.push({ type: 'context', tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) }); }
          for (const b of (m.message && Array.isArray(m.message.content) ? m.message.content : [])) {
            if (b.type === 'text' && String(b.text || '').trim()) out.events.push({ type: 'message', role: 'agent', text: clip(b.text, 20000), parentId: parent });
            else if (b.type === 'tool_use') { const d = describeTool(b.name, b.input, cwd); out.events.push({ type: 'tool_call', toolId: b.id, name: b.name, title: d.title, input: clipInput(b.input), files: d.files, parentId: parent, ...(b.name === 'Bash' && b.input && b.input.command ? { command: String(b.input.command) } : {}) }); }
          }
          break;
        case 'user':
          for (const b of (m.message && Array.isArray(m.message.content) ? m.message.content : [])) {
            if (b.type === 'tool_result') out.actions.push({ type: 'output', chars: resultText(b.content).length });
            if (b.type === 'tool_result') out.events.push({ type: 'tool_result', toolId: b.tool_use_id, ok: !b.is_error, text: clip(resultText(b.content)), parentId: parent });
          }
          break;
        case 'control_request': {
          const r = m.request || {};
          if (r.subtype === 'can_use_tool') {
            pending.set(m.request_id, r.input || {});
            const d = describeTool(r.tool_name, r.input, cwd);
            out.actions.push({ type: 'permission', key: m.request_id, tool: r.tool_name, title: d.title || r.tool_name, detail: oneLine(r.description || (r.input && r.input.description) || '', 300), input: r.input || {}, ...(r.tool_name === 'Bash' && r.input && r.input.command ? { command: String(r.input.command) } : {}),
              sensitiveText: [r.tool_name, JSON.stringify(r.input || {}), r.description || '', r.blocked_path || ''].join('\n') });
          } else {
            // A request Keelfleet doesn't handle (hooks, MCP): answer with an error so Claude never waits on it.
            out.writes.push(line({ type: 'control_response', response: { subtype: 'error', request_id: m.request_id, error: `Keelfleet does not handle ${r.subtype || 'this request'}` } }));
          }
          break;
        }
        case 'result':
          // Messages sent during a turn are read in that same turn, so one result can answer several of them:
          // counting sends against results left an agent "Working" for ever (A8). If Claude goes on with another
          // turn, its next message says so.
          busy = false;
          { const u = usageOf(m); if (u) out.actions.push(u); }
          if (m.subtype === 'error_max_budget_usd') { out.actions.push({ type: 'budget' }, { type: 'turn', state: 'end' }); break; }
          if (m.is_error) {
            const text = String(m.result || (m.errors || []).join(' ') || m.subtype || 'The turn failed.');
            out.events.push({ type: 'error', text: clip(text, 1000) });
            if (LIMIT.test(text)) out.actions.push({ type: 'limit', text: oneLine(text, 200) });
          }
          out.actions.push({ type: 'turn', state: 'end' });
          break;
        case 'rate_limit_event': {
          const info = m.rate_limit_info || {};
          if (info.status && info.status !== 'allowed' && info.status !== 'allowed_warning') out.actions.push({ type: 'limit', text: `Usage limit reached (${info.rateLimitType || 'limit'})` });
          break;
        }
        default: break; // stream_event, control_response to our own requests, and anything newer: ignored
      }
      return out;
    },
  };
}

// ---------- Codex CLI: codex app-server (JSON-RPC over stdio, without the "jsonrpc" field) ----------
// Approval decisions come from the request's availableDecisions; Deny sends "decline" when it is offered and
// "cancel" (which also stops the turn) when it isn't.
// threadId: resume that thread. continueLast: resume the newest thread for this folder (after a terminal run).
// writableRoots: extra folders the sandbox may write (the terminal's --add-dir).
function codexAdapter({ cwd = '', model = '', effort = '', threadId = null, continueLast = false, writableRoots = [], sandboxed = false } = {}) {
  let nextId = 1; const waiting = new Map(); // our request id -> what it was
  const pending = new Map(); // approval key -> { id, decisions }
  const queue = []; let thread = null; let modelName = model; let turn = null; let busy = false; let ready = false; let seenJson = false; let resumed = !!threadId;
  const line = (o) => JSON.stringify(o);
  const request = (method, params, what = method) => { const id = nextId++; waiting.set(id, what); return line({ id, method, params }); };
  const threadParams = () => ({ cwd, approvalPolicy: sandboxed ? 'untrusted' : 'on-request', sandbox: sandboxed ? 'danger-full-access' : 'workspace-write', // its own sandbox can't start inside Keelfleet's (S03), so it asks instead
    ...(model ? { model } : {}),
    ...(writableRoots.length && !sandboxed ? { config: { 'sandbox_workspace_write.writable_roots': writableRoots, 'sandbox_workspace_write.exclude_slash_tmp': true } } : {}) });
  const startTurn = (text) => { busy = true; return request('turn/start', { threadId: thread, input: [{ type: 'text', text: String(text) }], ...(effort ? { effort } : {}) }); };
  const short = (cmd) => { const m = /^\S*(?:sh|zsh|bash) -l?c '([\s\S]*)'$/.exec(String(cmd || '')); return m ? m[1].replace(/'\\''/g, "'") : String(cmd || ''); };
  function itemEvent(item, done) {
    const t = item.type;
    if (t === 'agentMessage') return done && String(item.text || '').trim() ? { type: 'message', role: 'agent', text: clip(item.text, 20000) } : null;
    if (t === 'commandExecution') {
      if (!done) return { type: 'tool_call', toolId: item.id, name: 'command', title: oneLine(short(item.command)), input: clip(short(item.command), 1500), files: [], command: short(item.command) };
      return { type: 'tool_result', toolId: item.id, ok: item.status === 'completed' && (item.exitCode === 0 || item.exitCode == null), exitCode: item.exitCode ?? null,
        text: clip(item.status === 'declined' ? 'Declined.' : item.aggregatedOutput || ''), denied: item.status === 'declined' };
    }
    if (t === 'fileChange') {
      const files = (item.changes || []).map((c) => rel(c.path, cwd));
      if (!done) return { type: 'tool_call', toolId: item.id, name: 'edit', title: `Edit ${files.join(', ') || 'files'}`, input: '', files };
      return { type: 'tool_result', toolId: item.id, ok: item.status === 'completed', text: clip((item.changes || []).map((c) => `${c.kind || 'update'} ${rel(c.path, cwd)}${c.diff ? `\n${c.diff}` : ''}`).join('\n\n')), files, denied: item.status === 'declined' };
    }
    if (t === 'mcpToolCall' || t === 'dynamicToolCall' || t === 'webSearch') {
      const title = t === 'webSearch' ? `Search the web: ${oneLine(item.query, 100)}` : `${item.server ? `${item.server} · ` : ''}${item.tool || item.name || 'tool'}`;
      return done ? { type: 'tool_result', toolId: item.id, ok: item.status !== 'failed', text: clip(item.result ? JSON.stringify(item.result) : item.error ? JSON.stringify(item.error) : '') }
        : { type: 'tool_call', toolId: item.id, name: t, title, input: clipInput(item.arguments || {}), files: [] };
    }
    return null; // userMessage, reasoning, plan and the rest are not shown
  }
  return {
    kind: 'codex',
    get busy() { return busy; },
    get queued() { return queue.length; },
    get ok() { return seenJson; },
    start() { return { writes: [request('initialize', { clientInfo: { name: 'keelfleet', title: 'Keelfleet', version: '0.3.0' } }, 'initialize')] }; },
    send(text) {
      if (!ready || busy) { queue.push(String(text)); return { writes: [] }; }
      return { writes: [startTurn(text)] };
    },
    answer(key, allow) {
      const p = pending.get(key); if (!p) return { writes: [] };
      pending.delete(key);
      const offered = (p.decisions || []).filter((d) => typeof d === 'string');
      const decision = allow ? 'accept' : (!p.decisions || offered.includes('decline') ? 'decline' : 'cancel');
      return { writes: [line({ id: p.id, result: { decision } })] };
    },
    setEffort(e) { effort = e; }, // from its next turn on
    compact() { return { writes: thread && ready && !busy ? [request('thread/compact/start', { threadId: thread })] : [] }; },
    interrupt() { return { writes: thread && turn && busy ? [request('turn/interrupt', { threadId: thread, turnId: turn })] : [], signal: null }; },
    onLine(raw) {
      const out = { events: [], writes: [], actions: [] };
      const s = String(raw).trim(); if (!s) return out;
      let m; try { m = JSON.parse(s); } catch { if (!seenJson) out.actions.push({ type: 'bad', why: `unexpected output: ${oneLine(s, 120)}` }); return out; }
      if (!m || typeof m !== 'object' || (m.id === undefined && typeof m.method !== 'string')) { if (!seenJson) out.actions.push({ type: 'bad', why: 'output is not app-server JSON' }); return out; }
      seenJson = true;
      // A response to one of our requests.
      if (m.method === undefined && m.id !== undefined && waiting.has(m.id)) {
        const what = waiting.get(m.id); waiting.delete(m.id);
        if (what === 'initialize') {
          if (m.error) { out.actions.push({ type: 'bad', fatal: true, why: `initialize failed: ${oneLine(m.error.message || JSON.stringify(m.error))}` }); return out; }
          out.writes.push(line({ method: 'initialized' }));
          out.writes.push(threadId ? request('thread/resume', { threadId, ...threadParams() }, 'thread/resume')
            : continueLast ? request('thread/list', { cwd, limit: 1, sortKey: 'updated_at' }, 'thread/list') : request('thread/start', threadParams(), 'thread/start'));
        } else if (what === 'thread/list') {
          const t = !m.error && m.result && Array.isArray(m.result.data) && m.result.data[0];
          if (t && t.id) { resumed = true; out.writes.push(request('thread/resume', { threadId: t.id, ...threadParams() }, 'thread/resume')); }
          else { out.actions.push({ type: 'lost' }); out.writes.push(request('thread/start', threadParams(), 'thread/start')); }
        } else if (what === 'thread/start' || what === 'thread/resume') {
          if (m.error) {
            if (what === 'thread/resume') { resumed = false; out.actions.push({ type: 'lost' }); out.writes.push(request('thread/start', threadParams(), 'thread/start')); }
            else out.actions.push({ type: 'bad', fatal: true, why: `could not start a thread: ${oneLine(m.error.message || JSON.stringify(m.error))}` });
            return out;
          }
          thread = m.result && m.result.thread && m.result.thread.id;
          modelName = (m.result && m.result.model) || model || 'Codex default';
          ready = true;
          out.actions.push({ type: 'session', id: thread }, { type: 'ready' });
          if (queue.length) out.writes.push(startTurn(queue.shift()));
        } else if (what === 'turn/start' && m.error) {
          busy = false;
          out.events.push({ type: 'error', text: `Codex could not start the turn: ${oneLine(m.error.message || JSON.stringify(m.error), 300)}` });
          out.actions.push({ type: 'turn', state: 'end' });
        }
        return out;
      }
      // A request from Codex: approvals Keelfleet routes; anything else gets an error so Codex never waits on it.
      if (m.method !== undefined && m.id !== undefined) {
        const p = m.params || {};
        if (m.method === 'item/commandExecution/requestApproval' || m.method === 'item/fileChange/requestApproval') {
          const key = `codex-${m.id}`;
          pending.set(key, { id: m.id, decisions: p.availableDecisions || null });
          const isCmd = m.method.includes('commandExecution');
          const title = isCmd ? oneLine(short(p.command) || 'Run a command') : `Edit files${p.grantRoot ? ` under ${rel(p.grantRoot, cwd)}` : ''}`;
          out.actions.push({ type: 'permission', key, tool: isCmd ? 'command' : 'edit', title, detail: oneLine(p.reason || '', 300), input: { command: p.command || null, cwd: p.cwd || null, grantRoot: p.grantRoot || null }, ...(isCmd && p.command ? { command: short(p.command) } : {}),
            sensitiveText: [p.command || '', p.cwd || '', p.reason || '', p.grantRoot || ''].join('\n') });
        } else out.writes.push(line({ id: m.id, error: { code: -32601, message: `Keelfleet does not handle ${m.method}` } }));
        return out;
      }
      const p = m.params || {};
      switch (m.method) {
        case 'turn/started': busy = true; turn = p.turn && p.turn.id; out.actions.push({ type: 'turn', state: 'start' }); break;
        case 'turn/completed': {
          busy = false; turn = null;
          const st = p.turn && p.turn.status;
          if (st === 'failed') {
            const text = (p.turn.error && (p.turn.error.message || JSON.stringify(p.turn.error))) || 'The turn failed.';
            out.events.push({ type: 'error', text: clip(text, 1000) });
            if (LIMIT.test(text)) out.actions.push({ type: 'limit', text: oneLine(text, 200) });
          }
          out.actions.push({ type: 'turn', state: 'end' });
          if (queue.length && ready) out.writes.push(startTurn(queue.shift()));
          break;
        }
        case 'item/started': case 'item/completed': { const e = p.item && itemEvent(p.item, m.method === 'item/completed'); if (e) out.events.push(e); if (e && e.type === 'tool_result') out.actions.push({ type: 'output', chars: String(p.item.aggregatedOutput || '').length }); break; }
        case 'thread/tokenUsage/updated': { // totals for the whole thread; its input includes what came from the cache
          const u = p.tokenUsage && p.tokenUsage.total; if (!u) break;
          out.actions.push({ type: 'usage', session: thread, running: true, models: { [modelName]: { input: Math.max(0, u.inputTokens - (u.cachedInputTokens || 0) - (u.cacheWriteInputTokens || 0)), output: u.outputTokens, cacheRead: u.cachedInputTokens, cacheWrite: u.cacheWriteInputTokens } } });
          break;
        }
        case 'error': {
          const text = (p.error && (p.error.message || JSON.stringify(p.error))) || p.message || 'Codex reported an error.';
          out.events.push({ type: 'error', text: clip(text, 1000) });
          if (LIMIT.test(text)) out.actions.push({ type: 'limit', text: oneLine(text, 200) });
          break;
        }
        default: break;
      }
      return out;
    },
    get resumed() { return resumed; },
  };
}

const acpAdapter = (opts) => require('./acp').acpAdapter(opts, { clip, oneLine, limit: LIMIT }); // Gemini CLI and OpenCode
const ADAPTERS = { claude: claudeAdapter, codex: codexAdapter, acp: acpAdapter };
const createAdapter = (kind, opts) => (ADAPTERS[kind] ? ADAPTERS[kind](opts) : null);

// A chat event as one plain line, for the Terminal tab of an agent that runs in chat mode.
function plainLine(e) {
  switch (e.type) {
    case 'message': return `${e.role === 'agent' ? '●' : e.role === 'you' ? '› You:' : '› Keelfleet:'} ${e.text}`;
    case 'tool_call': return `  ▸ ${e.title}`;
    case 'tool_result': return `    ${e.ok ? '✓' : '✗'} ${oneLine(e.text, 300) || (e.ok ? 'done' : 'failed')}`;
    case 'permission_request': return e.answer ? `  ? ${e.title} → ${e.answer} by ${e.by}` : `  ? Permission: ${e.title} (waiting for ${e.routedTo === 'captain' ? 'the Captain' : e.routedTo === 'lead' ? e.approver || 'its lead' : 'you'})`;
    case 'status': return `  … ${e.text || e.state}`;
    case 'error': return `  ! ${e.text}`;
    default: return '';
  }
}

module.exports = { createAdapter, claudeAdapter, codexAdapter, acpAdapter, describeTool, plainLine, clip, oneLine, resultText, ADAPTERS };
