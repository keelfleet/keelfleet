#!/usr/bin/env node
// A stand-in for `claude -p --output-format json` with one question on stdin (lib/requests.js). Its answer depends on
// the command between the marks: "please-deny" → DENY, "please-escalate" → ESCALATE, "no-answer" → words it can't
// read, "hang" → never answers, anything else → ALLOW. FAKE_ASK_LOG=<file>: each question is appended as a JSON line.
const fs = require('fs');
let text = ''; process.stdin.on('data', (d) => { text += d; }).on('end', () => {
  const argv = process.argv.slice(2); const model = argv.includes('--model') ? argv[argv.indexOf('--model') + 1] : 'fake';
  if (process.env.FAKE_ASK_LOG) fs.appendFileSync(process.env.FAKE_ASK_LOG, `${JSON.stringify({ argv, text, model })}\n`);
  if (/\bhang\b/.test(text)) return void setInterval(() => {}, 1000);
  const result = /please-deny/.test(text) ? 'DENY: use the fixture instead' : /please-escalate/.test(text) ? 'ESCALATE: not sure' : /no-answer/.test(text) ? 'Let me think about it' : 'ALLOW';
  process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result, session_id: `ask-${process.pid}`, modelUsage: { [model]: { inputTokens: 900, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.002 } } }));
});
