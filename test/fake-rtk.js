#!/usr/bin/env node
// A stand-in for RTK (github.com/rtk-ai/rtk): answers --version and gain, and writes what `rtk init` writes under $HOME
// (or the current folder for --codex). FAKE_RTK_LOG: one JSON line per call, with the HOME it was given.
const fs = require('fs'); const path = require('path');
const argv = process.argv.slice(2); const home = process.env.HOME; const is = (x) => argv.includes(x);
if (process.env.FAKE_RTK_LOG) fs.appendFileSync(process.env.FAKE_RTK_LOG, `${JSON.stringify({ argv, home, cwd: process.cwd() })}\n`);
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const hook = (event, cmd) => JSON.stringify({ hooks: { [event]: [{ matcher: 'Bash', hooks: [{ type: 'command', command: cmd }] }] } });
if (is('--version')) console.log('rtk 0.99.0');
else if (argv[0] === 'gain') console.log(JSON.stringify({ summary: { total_commands: 12, total_saved: 34000, avg_savings_pct: 70 } }));
else if (argv[0] === 'init') {
  if (is('--codex')) put('RTK.md', '# RTK\nPrefix shell commands with rtk.\n');
  else if (is('--gemini')) put(path.join(home, '.gemini', 'settings.json'), hook('BeforeTool', 'rtk hook gemini'));
  else if (is('--opencode')) put(path.join(home, '.config', 'opencode', 'plugins', 'rtk.ts'), '// plugin\n');
  else put(path.join(home, '.claude', 'settings.json'), hook('PreToolUse', 'rtk hook claude'));
}
