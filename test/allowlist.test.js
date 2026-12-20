// H1: the commands Claude agents may run without asking (lib/engines.js). Run: npm test
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const E = require('../lib/engines');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kf-allow-'));
const ctx = { keelfleetDir: '/p/.keelfleet' };
// The rules after --allowedTools, as they appear on the command line.
const allowed = (cmd) => {
  const m = cmd.match(/--allowedTools ((?:'[^']*' ?)+)/);
  return m ? m[1].trim().split(/' '/).map((s) => s.replace(/^'|'$/g, '')) : [];
};
const withEngines = (json) => {
  const d = fs.mkdtempSync(path.join(base, 'e-'));
  fs.writeFileSync(path.join(d, 'engines.json'), JSON.stringify(json));
  return E.loadEngines(d);
};

test('the default list pre-approves nothing that runs arbitrary code or reads any file', () => {
  const rules = allowed(E.commandFor(E.loadEngines(path.join(base, 'none')).claude, { resume: false, ctx }));
  assert.deepEqual(rules, E.CLAUDE_ALLOWED);
  for (const bad of ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(git:*)', 'Bash(node:*)', 'Bash(python3:*)', 'Bash(npx:*)', 'Bash(npm run:*)',
    'Bash(find:*)', 'Bash(sed:*)', 'Bash(awk:*)', 'Bash(cat:*)', 'Bash(echo:*)', 'Bash(mkdir:*)', 'Bash(test:*)']) {
    assert.ok(!rules.includes(bad), `${bad} is not pre-approved`);
  }
  // Every rule names a command: no bare tool names, which would cover every path.
  for (const r of rules) assert.match(r, /^Bash\(/, r);
});

test('crew, read-only git, commit and the common test runners are pre-approved', () => {
  const rules = allowed(E.commandFor(E.loadEngines(path.join(base, 'none')).claude, { resume: true, ctx }));
  for (const ok of ['Bash(crew:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git add:*)', 'Bash(git commit:*)',
    'Bash(npm test:*)', 'Bash(pytest:*)', 'Bash(go test:*)', 'Bash(cargo test:*)']) assert.ok(rules.includes(ok), ok);
});

test('engines.json "allowedTools" replaces the list, quoted', () => {
  const en = withEngines({ claude: { allowedTools: ['Bash(crew:*)', "Bash(make it's:*)"] } });
  const cmd = E.commandFor(en.claude, { resume: false, ctx });
  assert.match(cmd, /--allowedTools 'Bash\(crew:\*\)' 'Bash\(make it'\\''s:\*\)'( |$)/);
  assert.doesNotMatch(cmd, /npm test/, 'the default list is replaced, not extended');
  // An empty list pre-approves nothing.
  assert.doesNotMatch(E.commandFor(withEngines({ claude: { allowedTools: [] } }).claude, { resume: false, ctx }), /--allowedTools/);
});

test('an invalid "allowedTools" falls back to the default list', () => {
  for (const bad of ['Bash(*)', [1, 2], ['ok', ''], { a: 1 }]) {
    const rules = allowed(E.commandFor(withEngines({ claude: { allowedTools: bad } }).claude, { resume: false, ctx }));
    assert.deepEqual(rules, E.CLAUDE_ALLOWED, JSON.stringify(bad));
  }
});

test('lostConversation spots "No conversation found to continue", even coloured or wrapped', () => {
  const { lostConversation } = require('../lib/engines');
  assert.ok(lostConversation('No conversation found to continue'));
  assert.ok(lostConversation('\x1b[31mNo conversation found\r\n to continue\x1b[0m'));
  assert.ok(lostConversation('error: no conversation found to resume'));
  assert.ok(!lostConversation('Conversation found; continuing'));
  assert.ok(!lostConversation(''));
  assert.ok(!lostConversation(undefined));
});
