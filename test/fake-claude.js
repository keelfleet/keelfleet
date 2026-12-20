// The stand-in of fake-structured.js with the habits a real CLI can have, chosen by flags in front of its own:
//   --slow-exit <ms>   takes that long to close when asked to         --stubborn   doesn't close when asked to at all
//   --keep-cap         stops a conversation that cost more than --max-budget-usd, as Claude Code does
//   --chop             its output arrives in pieces of a few bytes, cutting characters in two
//   --late             on "bye" it exits at once, while its last line is still on its way
const has = (x) => process.argv.includes(x); const after = (x) => Number(process.argv[process.argv.indexOf(x) + 1]);
if (has('--slow-exit')) process.on('SIGTERM', () => setTimeout(() => process.exit(0), after('--slow-exit')));
if (has('--stubborn')) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); const on = process.stdin.on.bind(process.stdin); process.stdin.on = (e, f) => (e === 'end' ? process.stdin : on(e, f)); }
const write = process.stdout.write.bind(process.stdout);
if (has('--keep-cap') && has('--max-budget-usd')) {
  process.stdout.write = (s) => { const m = JSON.parse(s); if (m.type === 'result' && m.total_cost_usd >= after('--max-budget-usd')) { m.subtype = 'error_max_budget_usd'; m.is_error = true; } return write(`${JSON.stringify(m)}\n`); };
}
if (has('--chop')) {
  const fs = require('fs');
  process.stdout.write = (s) => { const b = Buffer.from(s); for (let i = 0; i < b.length;) { const n = i + 1; fs.writeSync(1, b.subarray(i, Math.min(b.length, i = n + 400))); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3); } return true; };
}
if (has('--late')) process.stdout.write = (s) => { if (!/echo: bye/.test(s)) return write(s); require('child_process').spawn('sh', ['-c', 'sleep 0.2; printf "%s" "$1"', 'sh', s], { stdio: ['ignore', 'inherit', 'ignore'], detached: true }).unref(); process.exit(0); };
require('./fake-structured.js');
