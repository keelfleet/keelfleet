#!/usr/bin/env node
// A stand-in agent CLI for tests. It shows a permission prompt like Claude/Codex do, then a
// ready screen, then echoes each submitted line. Lines starting with "!" run as shell commands
// (so tests can make the agent call `crew`).
const { execSync } = require('child_process');
const out = (s) => process.stdout.write(s);
if (process.env.FAKE_ENGINE_LOG) require('fs').appendFileSync(process.env.FAKE_ENGINE_LOG, `${JSON.stringify(process.argv.slice(2))}\n`); // how it was started, for tests
// --no-conversation: act like `claude --continue` in a folder with no saved conversation.
if (process.argv.includes('--no-conversation')) { process.stderr.write('No conversation found to continue\n'); process.exit(1); }
process.stdin.setRawMode && process.stdin.setRawMode(true);
process.stdin.resume();

let phase = 'prompt';
let line = '';
function showPrompt() {
  out('\x1b[2J\x1b[H');
  out(`Do you want to allow reading from ${process.cwd()}/../../?\r\n`);
  out('  ❯ 1. Yes, allow reading during this session\r\n');
  out('    2. No\r\n');
  out('Esc to cancel\r\n');
}
function showReady() { out('\x1b[2J\x1b[H'); out('Fake agent ready\r\n> \r\n? for shortcuts\r\n'); }

showPrompt();
process.stdin.on('data', (buf) => {
  let s = buf.toString('utf8');
  if (phase === 'prompt') {
    if (s.includes('1') || s.includes('\r')) { phase = 'ready'; showReady(); }
    else if (s.includes('\x1b')) { out('Cancelled\r\n'); process.exit(0); }
    return;
  }
  s = s.replace(/\x1b\[200~|\x1b\[201~/g, '');
  for (const ch of s) {
    if (ch === '\r' || ch === '\n') {
      if (!line.trim()) { line = ''; continue; }
      out(`\r\nGOT: ${line}\r\n`);
      if (line.startsWith('!')) {
        try { out(execSync(line.slice(1), { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\n/g, '\r\n')); }
        catch (e) { out(String((e.stdout || '') + (e.stderr || '')).replace(/\n/g, '\r\n')); }
      }
      out('\r\n? for shortcuts\r\n');
      line = '';
    } else line += ch;
  }
});
