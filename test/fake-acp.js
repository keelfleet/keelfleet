#!/usr/bin/env node
// A stand-in for CLIs that speak ACP over stdio (gemini --acp, opencode acp), for tests. --as gemini | opencode
// picks whose shapes it copies (from their published sources, see docs/chat-engines.md). Messages it understands:
//   !perm <command>   asks permission, runs it when allowed       !run <command>   runs it without asking
//   !edit <path>      asks to edit that file                      !hang            a turn that only ends when cancelled
// --version-is <v>: the version it reports. --garbage: plain text. --die: exits at once.
const { execSync } = require('child_process');
const crypto = require('crypto');
const arg = (n) => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
if (process.env.FAKE_ACP_LOG) require('fs').appendFileSync(process.env.FAKE_ACP_LOG, `${JSON.stringify({ argv: process.argv.slice(2), permission: process.env.OPENCODE_PERMISSION || null })}\n`);
if (process.argv.includes('--die')) { process.stderr.write('Please sign in first\n'); process.exit(1); }
if (process.argv.includes('--garbage')) { for (let i = 0; i < 60; i++) process.stdout.write(`plain text ${i}\n`); }
const oc = arg('--as') === 'opencode';
const out = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
let sid = null; let n = 100; const waits = new Map(); let cancel = null;
const up = (update) => out({ method: 'session/update', params: { sessionId: sid, update } });
const say = (text) => { for (const part of text.match(/[\s\S]{1,12}/g) || []) up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } }); };
const ask = (toolCall) => new Promise((resolve) => { const id = n++; waits.set(id, resolve); out({ id, method: 'session/request_permission', params: { sessionId: sid, toolCall, options: oc
  ? [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'always', kind: 'allow_always', name: 'Always allow' }, { optionId: 'reject', kind: 'reject_once', name: 'Reject' }]
  : [{ optionId: 'proceed_always', kind: 'allow_always', name: 'Allow for this session' }, { optionId: 'proceed_once', kind: 'allow_once', name: 'Allow' }, { optionId: 'cancel', kind: 'reject_once', name: 'Reject' }] } }); });
async function prompt(text) {
  const m = /^!(perm|run|edit|hang) ?([\s\S]*)$/.exec(text.trim());
  if (!m) { say(`echo: ${text.trim().split(/\s+/).slice(0, 8).join(' ')}`); return 'end_turn'; }
  if (m[1] === 'hang') { await new Promise((r) => { cancel = r; }); return 'cancelled'; }
  const toolCallId = `call_${crypto.randomBytes(4).toString('hex')}`; const edit = m[1] === 'edit';
  const call = edit ? { toolCallId, title: m[2], kind: 'edit', status: 'pending', locations: [{ path: m[2] }], content: [{ type: 'diff', path: m[2], oldText: '', newText: 'x' }] }
    : { toolCallId, title: m[2], kind: 'execute', status: 'pending', ...(oc ? { rawInput: { command: m[2] } } : { content: [], locations: [] }) };
  up({ sessionUpdate: 'tool_call', ...call, ...(oc ? { title: 'bash', rawInput: {} } : {}) });
  if (m[1] !== 'run') {
    const r = await ask(call); const o = r.outcome || {};
    if (o.outcome !== 'selected' || !/once/.test(o.optionId)) { up({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' }); if (o.outcome === 'cancelled') return 'cancelled'; say(`not allowed: ${m[2]}`); return 'end_turn'; }
  }
  up({ sessionUpdate: 'tool_call_update', status: 'in_progress', ...(oc ? { rawInput: { command: m[2] } } : {}), toolCallId });
  let text2 = 'edited'; let ok = true; if (!edit) try { text2 = execSync(m[2], { encoding: 'utf8' }); } catch (e) { ok = false; text2 = String(e.stderr || e.message); }
  up({ sessionUpdate: 'tool_call_update', toolCallId, status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: text2 || '(no output)' } }] });
  say(`done: ${m[2]}`); return 'end_turn';
}
let buf = '';
process.stdin.on('data', (d) => {
  buf += d; let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l); } catch { continue; }
    if (!m.method) { const f = waits.get(m.id); if (f) { waits.delete(m.id); f(m.result || {}); } continue; }
    const p = m.params || {}; const ok = (result) => out({ id: m.id, result });
    if (m.method === 'initialize') ok({ protocolVersion: 1, agentInfo: { name: oc ? 'OpenCode' : 'gemini-cli', version: arg('--version-is') || (oc ? '1.19.6' : '0.74.1') }, agentCapabilities: { loadSession: true, sessionCapabilities: oc ? { close: {}, list: {}, resume: {} } : { close: {} } }, authMethods: [] });
    else if (m.method === 'session/new') { sid = `ses_${crypto.randomBytes(4).toString('hex')}`; ok({ sessionId: sid }); }
    else if (m.method === 'session/load') { if (p.sessionId === 'gone') { out({ id: m.id, error: { code: -32602, message: 'Session not found' } }); continue; } sid = p.sessionId; say('an old reply, repeated by load'); ok({}); }
    else if (m.method === 'session/resume') { sid = p.sessionId; ok({}); }
    else if (m.method === 'session/list') ok({ sessions: [] });
    else if (m.method === 'session/cancel') { if (cancel) { cancel(); cancel = null; } }
    else if (m.method === 'session/prompt') prompt(p.prompt.map((b) => b.text).join('')).then((stopReason) => ok({ stopReason, ...(oc ? { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } : {}) }));
    else if (m.id !== undefined) ok({});
  }
});
process.stdin.on('end', () => process.exit(0));
