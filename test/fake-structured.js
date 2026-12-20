#!/usr/bin/env node
// A stand-in for Claude Code's structured mode (claude -p --input-format stream-json --output-format
// stream-json --permission-prompt-tool stdio), for end-to-end tests. Messages it understands:
//   !perm <command>   asks permission to run <command> (Bash), runs it if allowed
//   !run <command>    runs <command> without asking (like an allowlisted tool), e.g. a crew call
//   !skill <name>     opens a skill (the Skill tool), asking first
//   !spend <dollars>  a turn that costs that much (others cost $0.01)
//   anything else     answers "echo: <first words>"
// FAKE_STRUCT_LOG=<file>: each start appends its argv there (one JSON line), so tests can check the flags.
// --garbage: prints plain text instead of JSON (to test the fall back to the terminal).
// --resume missing: exits like Claude does when the conversation is gone.
const fs = require('fs');
const crypto = require('crypto');
const { execSync } = require('child_process');

const argv = process.argv.slice(2);
if (process.env.FAKE_STRUCT_LOG) fs.appendFileSync(process.env.FAKE_STRUCT_LOG, `${JSON.stringify({ argv, cwd: process.cwd(), pid: process.pid })}\n`);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const at = argv.indexOf('--resume');
const resumeId = at >= 0 ? argv[at + 1] : null;
if (resumeId === 'missing' || (argv.includes('--continue') && process.env.FAKE_STRUCT_NO_CONTINUE)) {
  process.stderr.write(`No conversation found with session ID: ${resumeId || '(latest)'}\n`);
  process.exit(1);
}
if (argv.includes('--garbage')) {
  let n = 0;
  const t = setInterval(() => { process.stdout.write(`this is not json ${n}\n`); if (++n > 60) clearInterval(t); }, 5);
  process.stdin.resume();
  return;
}
const session = resumeId || crypto.randomUUID();
let inited = false; let turns = 0; let used = 0; let cost = 0; let spend = 0;
const model = argv.includes('--model') ? argv[argv.indexOf('--model') + 1] : 'fake';
const pending = new Map(); // request_id -> resolve
const queue = [];
let busy = false;
let interrupted = false;
process.on('SIGINT', () => { interrupted = true; });

function init() { if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: session, cwd: process.cwd(), model: 'fake', tools: ['Bash'] }); } }
const say = (text) => out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: session });
const run = (cmd) => { try { return { ok: true, text: execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }) }; } catch (e) { return { ok: false, text: String(e.stdout || '') + String(e.stderr || e.message) }; } };
function toolUse(id, command) { out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }, parent_tool_use_id: null, session_id: session }); }
function toolResult(id, ok, text) { out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: text || '(no output)', is_error: !ok }] }, parent_tool_use_id: null, session_id: session }); }

async function turn(text) {
  init();
  interrupted = false;
  const money = /^!spend ([\d.]+)$/.exec(text.trim()); if (money) spend = Number(money[1]);
  const k = /^!skill (\S+)$/.exec(text.trim());
  if (k) {
    const id = `toolu_${crypto.randomBytes(6).toString('hex')}`; const rid = crypto.randomUUID(); const input = { skill: k[1] };
    out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Skill', input }] }, parent_tool_use_id: null, session_id: session });
    out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: 'Skill', input, tool_use_id: id } });
    const answer = await new Promise((resolve) => pending.set(rid, resolve)); toolResult(id, answer.behavior === 'allow', answer.message || 'opened');
  }
  const m = /^!(perm|run) ([\s\S]+)$/.exec(text.trim());
  if (m) {
    const id = `toolu_${crypto.randomBytes(6).toString('hex')}`;
    toolUse(id, m[2]);
    let allowed = true;
    if (m[1] === 'perm') {
      const rid = crypto.randomUUID();
      out({ type: 'control_request', request_id: rid, request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: m[2], description: 'fake' }, description: m[2], tool_use_id: id } });
      const answer = await new Promise((resolve) => pending.set(rid, resolve));
      allowed = answer.behavior === 'allow';
      if (!allowed) toolResult(id, false, answer.message || 'denied');
    }
    if (allowed) { const r = run(m[2]); toolResult(id, r.ok, r.text); }
    say(allowed ? `done: ${m[2]}` : `not allowed: ${m[2]}`);
  } else say(`echo: ${text.trim().split(/\s+/).slice(0, 8).join(' ')}`);
  // Running totals for the conversation, the way Claude Code reports them: 1,000 new, 8,000 cached, 200 out a turn.
  turns++; const part = interrupted ? 0 : 1; used += part;
  if (spend) { cost += spend; spend = 0; } else cost += 0.01 * part;
  out({ type: 'result', modelUsage: { [model]: { inputTokens: 1000 * used, outputTokens: 200 * used, cacheReadInputTokens: 8000 * used, cacheCreationInputTokens: 500 * used, costUSD: cost } }, total_cost_usd: cost, subtype: interrupted ? 'error_during_execution' : 'success', is_error: false, result: '', session_id: session, num_turns: 1 });
}
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) await turn(queue.shift());
  busy = false;
}
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'user') { queue.push(typeof msg.message.content === 'string' ? msg.message.content : ''); pump(); }
    else if (msg.type === 'control_response') { const r = msg.response || {}; const f = pending.get(r.request_id); if (f) { pending.delete(r.request_id); f(r.response || {}); } }
  }
});
// FAKE_NEXT_DIR=<folder>: a file there named like the working folder holds a message the agent acts on by itself.
if (process.env.FAKE_NEXT_DIR) {
  const next = require('path').join(process.env.FAKE_NEXT_DIR, require('path').basename(process.cwd()));
  setInterval(() => { if (busy) return; let t; try { t = fs.readFileSync(next, 'utf8'); fs.rmSync(next); } catch { return; } queue.push(t); pump(); }, 100).unref();
}
process.stdin.on('end', () => process.exit(0));
