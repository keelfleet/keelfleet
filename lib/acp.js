const path = require('path');

// Chat adapter for CLIs that speak the Agent Client Protocol (ACP) version 1 over stdio: Gemini CLI (gemini --acp)
// and OpenCode (opencode acp). Same interface as the Claude and Codex adapters in lib/chat.js; what was checked,
// and where, is in docs/chat-engines.md. Pure: lines in, { events, writes, actions } out.
// Keelfleet owns every "always": the CLI is only ever told "once" or "no", so it never stores an approval.

// threadId: resume that session. continueLast: the newest session of this folder (after a terminal run).
// titleIsCommand: a run request carries its whole command as the title (Gemini CLI). major: the only major version
// whose permission settings Keelfleet knows (OpenCode); another one is refused, so nothing runs unasked.
function acpAdapter({ cwd = '', model = '', threadId = null, continueLast = false, label = 'The CLI', titleIsCommand = false, major = null, modelInProtocol = false, cacheInInput = false } = {}, { clip, oneLine, limit }) {
  let nextId = 1; const waiting = new Map(); const pending = new Map(); const queue = []; const tools = new Map();
  let session = null; let ready = false; let busy = false; let seenJson = false; let resumed = false; let replaying = false; let caps = {}; let said = ''; let cost = null;
  const line = (o) => JSON.stringify({ jsonrpc: '2.0', ...o });
  const request = (method, params) => { const id = nextId++; waiting.set(id, method); return line({ id, method, params }); };
  const rel = (p) => { const s = String(p || ''); return cwd && s.startsWith(`${cwd}/`) ? s.slice(cwd.length + 1) : s; };
  const startTurn = (text) => { busy = true; said = ''; return request('session/prompt', { sessionId: session, prompt: [{ type: 'text', text: String(text) }] }); };
  const fresh = () => request('session/new', { cwd, mcpServers: [] });
  const reopen = (id) => {
    const how = caps.sessionCapabilities && caps.sessionCapabilities.resume ? 'session/resume' : caps.loadSession ? 'session/load' : null;
    if (!how) return null;
    session = id; replaying = how === 'session/load'; // load repeats the old conversation: the chat already has it
    return request(how, { sessionId: id, cwd, mcpServers: [] });
  };
  const errText = (e) => oneLine((e && (e.message || JSON.stringify(e))) || 'unknown error', 300);

  const flush = (out) => { if (said.trim()) out.events.push({ type: 'message', role: 'agent', text: clip(said.trim(), 20000) }); said = ''; };
  // A tool call arrives in pieces: keep what is known about it.
  const merge = (u) => { const t = tools.get(u.toolCallId) || { id: u.toolCallId, shown: false, ended: false }; for (const k of ['title', 'kind', 'name', 'rawInput', 'rawOutput', 'content', 'locations', 'status']) if (u[k] != null) t[k] = u[k]; tools.set(u.toolCallId, t); return t; };
  const commandOf = (t) => {
    const c = t.rawInput && typeof t.rawInput === 'object' && t.rawInput.command;
    if (c) return Array.isArray(c) ? c.join(' ') : String(c);
    return titleIsCommand && t.kind === 'execute' && t.title ? String(t.title) : '';
  };
  const filesOf = (t) => [...new Set([...(t.locations || []).map((l) => l && l.path), ...(t.content || []).filter((c) => c && c.type === 'diff').map((c) => c.path)].filter(Boolean))];
  const textOf = (t) => {
    const parts = (t.content || []).map((c) => (c.type === 'content' && c.content && c.content.type === 'text' ? c.content.text : c.type === 'diff' ? `${rel(c.path)} changed` : '')).filter(Boolean);
    if (parts.length) return parts.join('\n');
    const r = t.rawOutput; return r == null ? '' : typeof r === 'string' ? r : typeof r.output === 'string' ? r.output : JSON.stringify(r);
  };
  function show(t, out) {
    if (t.shown) return; t.shown = true; flush(out);
    const command = commandOf(t); const files = filesOf(t).map(rel);
    out.events.push({ type: 'tool_call', toolId: t.id, name: command ? 'command' : t.kind || 'tool', title: oneLine(command || t.title || t.name || 'tool'), input: clip(command || (t.rawInput ? JSON.stringify(t.rawInput, null, 1) : ''), 1500), files, ...(command ? { command } : {}) });
  }
  function finish(t, out) {
    if (t.ended) return; t.ended = true; show(t, out);
    out.actions.push({ type: 'output', chars: textOf(t).length });
    out.events.push({ type: 'tool_result', toolId: t.id, ok: t.status === 'completed', text: clip(t.denied ? 'Not allowed.' : textOf(t)), files: filesOf(t).map(rel), denied: !!t.denied });
  }
  const next = (out) => { if (queue.length && ready) { out.writes.push(startTurn(queue.shift())); out.actions.push({ type: 'turn', state: 'start' }); } };
  // Tokens of one turn. Gemini CLI counts cached tokens as input too (cacheInInput) and names the models it used;
  // OpenCode gives a price for the conversation, and tokens for the turn's last step only.
  function usageOf(r) {
    const u = r.usage; const cached = u.cachedReadTokens || 0;
    const used = ((r._meta && r._meta.quota && r._meta.quota.model_usage) || []).slice().sort((a, b) => ((b.token_count || {}).input_tokens || 0) - ((a.token_count || {}).input_tokens || 0))[0];
    const name = (used && used.model) || model || `${label} default`;
    return { type: 'usage', session, running: false, models: { [name]: { input: Math.max(0, (u.inputTokens || 0) - (cacheInInput ? cached : 0)), output: (u.outputTokens || 0) + (u.thoughtTokens || 0), cacheRead: cached, cacheWrite: u.cachedWriteTokens || 0 } }, ...(cost != null ? { cost } : {}) };
  }
  function endTurn(out) {
    flush(out); busy = false; pending.clear(); tools.clear();
    out.actions.push({ type: 'turn', state: 'end' });
    next(out);
  }

  function response(m, out) {
    const what = waiting.get(m.id); waiting.delete(m.id); const r = m.result || {};
    if (what === 'initialize') {
      if (m.error || r.protocolVersion !== 1) { out.actions.push({ type: 'bad', fatal: true, why: m.error ? `initialize failed: ${errText(m.error)}` : `${label} speaks version ${r.protocolVersion} of the chat protocol; Keelfleet knows version 1` }); return; }
      const v = String((r.agentInfo && r.agentInfo.version) || '');
      if (major != null && v.split('.')[0] !== String(major)) { out.actions.push({ type: 'bad', fatal: true, why: `${label} ${v || '(unknown version)'} is not supported in chat yet: Keelfleet can only make version ${major} ask before it runs commands` }); return; }
      caps = r.agentCapabilities || {};
      const list = caps.sessionCapabilities && caps.sessionCapabilities.list;
      const w = threadId ? reopen(threadId) : continueLast && list ? request('session/list', { cwd }) : null;
      if (!w && (threadId || continueLast)) out.actions.push({ type: 'lost' });
      out.writes.push(w || fresh());
    } else if (what === 'session/list') {
      const last = !m.error && Array.isArray(r.sessions) && r.sessions[0]; const w = last && last.sessionId ? reopen(last.sessionId) : null;
      if (!w) out.actions.push({ type: 'lost' });
      out.writes.push(w || fresh());
    } else if (what === 'session/new' || what === 'session/load' || what === 'session/resume') {
      replaying = false; tools.clear(); said = '';
      if (m.error) {
        if (what !== 'session/new') { session = null; out.actions.push({ type: 'lost' }); out.writes.push(fresh()); } else out.actions.push({ type: 'bad', fatal: true, why: `could not start a conversation: ${errText(m.error)}` });
        return;
      }
      resumed = what !== 'session/new'; if (!resumed) session = r.sessionId;
      if (!session) { out.actions.push({ type: 'bad', fatal: true, why: 'it started a conversation without an id' }); return; }
      ready = true; out.actions.push({ type: 'session', id: session }, { type: 'ready' });
      if (model && modelInProtocol) out.writes.push(request('session/set_model', { sessionId: session, modelId: model }));
      next(out);
    } else if (what === 'session/set_model') {
      if (m.error) out.events.push({ type: 'error', text: `${label} can't use the model ${model}: ${errText(m.error)}. It runs on its default model.` });
    } else if (what === 'session/prompt') {
      if (r.usage) out.actions.push(usageOf(r));
      if (m.error) {
        flush(out); const text = errText(m.error); out.events.push({ type: 'error', text });
        if (limit.test(text)) out.actions.push({ type: 'limit', text: oneLine(text, 200) });
      } else if (r.stopReason === 'refusal') { flush(out); out.events.push({ type: 'error', text: `${label} refused to continue this turn.` }); }
      endTurn(out);
    }
  }
  function update(u, out) {
    if (!u || replaying) return;
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': if (u.content && u.content.type === 'text') said += u.content.text; break;
      case 'tool_call': case 'tool_call_update': {
        if (!u.toolCallId) break; const t = merge(u);
        if (t.status === 'in_progress' && (t.kind !== 'execute' || commandOf(t))) show(t, out);
        if (t.status === 'completed' || t.status === 'failed') finish(t, out);
        break;
      }
      case 'usage_update': if (u.cost && u.cost.currency === 'USD') cost = u.cost.amount; break; // for the whole conversation; sent on with the turn's tokens
      default: break; // thoughts, plans, modes and command lists are not shown
    }
  }
  function permission(m, out) {
    const p = m.params || {}; const call = p.toolCall || {}; const key = `acp-${m.id}`;
    const t = merge({ ...call, toolCallId: call.toolCallId || key }); show(t, out);
    pending.set(key, { id: m.id, options: p.options || [], tool: t });
    const command = commandOf(t); const files = filesOf(t);
    const url = t.kind === 'fetch' ? (t.rawInput && t.rawInput.url) || t.title : undefined;
    // An editing request may touch several files: the one furthest out decides how risky it is.
    const outside = files.find((f) => cwd && !path.resolve(cwd, String(f)).startsWith(`${cwd}/`));
    const about = (t.content || []).map((c) => (c.type === 'content' && c.content && c.content.text) || '').filter(Boolean).join(' ');
    const where = outside || files[0] || (t.rawInput && (t.rawInput.filepath || t.rawInput.parentDir)) || null;
    // A connected service (MCP): Gemini CLI says so; OpenCode just names a tool of no known kind.
    const mcp = (call._meta && call._meta['gemini-cli'] && call._meta['gemini-cli'].mcp) || ((!t.kind || t.kind === 'other') && !where);
    out.actions.push({ type: 'permission', key, tool: command ? 'command' : mcp ? `mcp__${t.title || ''}` : t.kind === 'execute' ? 'command' : t.kind || 'other', title: oneLine(command || t.title || 'Use a tool'), detail: oneLine(about, 300),
      input: { path: where, files, url }, ...(command ? { command } : {}),
      ...(!command && !(call._meta && call._meta['gemini-cli'] && call._meta['gemini-cli'].mcp) && /\bactivate[_ ]skill\b|^skill\b/i.test(`${t.name || ''} ${t.title || ''}`.trim()) ? { skill: t.rawInput || {} } : {}),
      sensitiveText: [command, t.title, about, ...files, t.rawInput ? JSON.stringify(t.rawInput) : ''].join('\n') });
  }

  return {
    kind: 'acp',
    get busy() { return busy; }, get queued() { return queue.length; }, get ok() { return ready; }, get resumed() { return resumed; },
    start() { return { writes: [request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'keelfleet', title: 'Keelfleet', version: '0.3.0' } })] }; },
    send(text) { if (!ready || busy) { queue.push(String(text)); return { writes: [] }; } return { writes: [startTurn(text)] }; },
    answer(key, allow) {
      const p = pending.get(key); if (!p) return { writes: [] }; pending.delete(key);
      const pick = p.options.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'));
      if (!allow) p.tool.denied = true;
      // Without a matching option (only "always" offered, say) the safe answer is no.
      return { writes: [line({ id: p.id, result: { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } } })] };
    },
    interrupt() {
      if (!session || !busy) return { writes: [], signal: null };
      const open = [...pending.values()]; pending.clear();
      return { writes: [line({ method: 'session/cancel', params: { sessionId: session } }), ...open.map((p) => line({ id: p.id, result: { outcome: { outcome: 'cancelled' } } }))], signal: null };
    },
    onLine(raw) {
      const out = { events: [], writes: [], actions: [] }; const s = String(raw).trim(); if (!s) return out;
      let m; try { m = JSON.parse(s); } catch { if (!seenJson) out.actions.push({ type: 'bad', why: `unexpected output: ${oneLine(s, 120)}` }); return out; }
      if (!m || typeof m !== 'object' || (m.id === undefined && typeof m.method !== 'string')) { if (!seenJson) out.actions.push({ type: 'bad', why: 'output is not ACP JSON' }); return out; }
      seenJson = true;
      if (typeof m.method !== 'string') { if (waiting.has(m.id)) response(m, out); return out; }
      if (m.method === 'session/update') update(m.params && m.params.update, out);
      else if (m.method === 'session/request_permission' && m.id !== undefined) permission(m, out);
      else if (m.id !== undefined) out.writes.push(line({ id: m.id, error: { code: -32601, message: `Keelfleet does not handle ${m.method}` } }));
      return out;
    },
  };
}
module.exports = { acpAdapter };
