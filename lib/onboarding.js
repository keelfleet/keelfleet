// First-run onboarding: the welcome slides, the guided tour of the UI, and the sample project.
// Shared by the browser (served as /onboarding.js, window.KeelfleetOnboarding) and the server and tests (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.KeelfleetOnboarding = factory();
}(typeof self !== 'undefined' ? self : this, () => {
  const STORAGE_KEY = 'keelfleet-onboarding-v1'; // 'done' | 'skipped'

  // Key concepts, one per slide of the welcome window.
  const CONCEPTS = [
    { title: 'Welcome to Keelfleet', text: 'Keelfleet runs a team of AI coding agents (Claude Code, Codex, Gemini CLI and others) side by side, like a real team. You give the work; they plan, build, test and review it.' },
    { title: 'A team with roles', text: 'Each teammate has a role (manager, developer, QA, researcher…) and a level. Managers and leads assign and approve work; members do it. Keelfleet enforces who may do what.' },
    { title: 'Tasks and review', text: 'Work is a task card: to do, in progress, blocked, in review, done. Each teammate builds on its own git branch. Finished work is reviewed by risk: small safe changes pass on their own, risky ones come to you.' },
    { title: 'The Captain', text: 'A manager agent, the Captain, keeps the team moving: it assigns tasks, answers routine permission requests, unblocks teammates and asks you only when it matters.' },
    { title: 'Two views, nothing lost', text: 'Simple shows your team in plain words. Developer feels like an IDE, with terminals and diffs. Notes, memory and lessons are saved in the project, so closing Keelfleet loses nothing.' },
  ];

  // The guided tour: each step points at one part of the screen. view: which view must be showing.
  const TOUR = [
    { target: '#sidebar', view: 'simple', title: 'Your projects', text: 'Every project, and under it its tasks, agents, docs and discussions. Click anything to open it; drag items into folders to organize them.' },
    { target: '#project-switch', view: 'simple', title: 'Switch projects', text: 'The current project. Open it to jump to another project, or start a new one. Each project has its own team and tasks.' },
    { target: '.seg', view: 'simple', title: 'Simple or Developer', text: 'Pick how you want to see the team: in plain words, or as an IDE with terminals and diffs.' },
    { target: '#s-needs-wrap', view: 'simple', title: 'Needs you', text: 'Blocked teammates come first, then approvals and reviews, then anything that can wait. When it is empty, nothing needs you.' },
    { target: '.s-team-wrap', view: 'simple', title: 'Your team', text: 'Your crew by rank: you, the Captain, leads and reviewers, then everyone else. A line appears only when someone is waiting (orange) or blocked (red), pointing at who holds it up. Click a teammate to open its chat; switch to Cards for one card per teammate.' },
    { target: '#s-board', view: 'simple', title: 'Task board', text: 'Drag a card to another column to change its status, or onto a teammate to assign it. Click a card for details and comments.' },
    { target: '#s-task-form', view: 'simple', title: 'Give the team a task', text: 'Describe what you want in plain words. Send it to someone, or let the Captain decide.' },
    { target: '#btn-bell', view: 'simple', title: 'Needs you', text: 'The bell counts what is waiting for you, in either view, and takes you there.' },
    { target: '#btn-more', view: null, title: 'More', text: 'Theme, desktop notifications, this tour, and the command palette: press Ctrl/⌘+Shift+P (or Ctrl/⌘+K) for every command.' },
  ];

  // Show the welcome on a first visit with nothing set up. Someone who already has projects, or who
  // finished or skipped onboarding before, is not interrupted.
  function shouldShow({ seen, projects }) { return !seen && !projects; }

  // The tour as plain state: { steps, i, done }. `has(step)` says whether a step's target exists on screen;
  // steps whose target is missing are left out rather than pointing at nothing.
  function startTour(has = () => true, steps = TOUR) {
    const list = steps.filter((s) => has(s));
    return { steps: list, i: 0, done: !list.length };
  }
  const next = (t) => (t.done ? t : t.i + 1 >= t.steps.length ? { ...t, done: true } : { ...t, i: t.i + 1 });
  const back = (t) => (t.done ? t : { ...t, i: Math.max(0, t.i - 1) });
  const stop = (t) => ({ ...t, done: true });
  const current = (t) => (t.done ? null : t.steps[t.i]);
  const progress = (t) => (t.done ? '' : `${t.i + 1} of ${t.steps.length}`);

  // ---------- the sample project ----------
  // A tiny, working Node project with a team and a few tasks, so there is something to look at.
  const SAMPLE = {
    name: 'Sample: Todo CLI',
    folder: 'keelfleet-sample',
    files: {
      'README.md': '# Todo CLI (Keelfleet sample)\n\nA tiny command-line todo list, used to try Keelfleet.\n\n```bash\nnode src/cli.js add "Buy milk"\nnode src/cli.js list\nnode src/cli.js done 1\nnpm test\n```\n',
      'package.json': `${JSON.stringify({ name: 'keelfleet-sample-todo', version: '0.1.0', private: true, description: 'A tiny todo CLI to try Keelfleet with', scripts: { test: 'node --test test/' }, license: 'MIT' }, null, 2)}\n`,
      'src/todo.js': "// Todo list kept in memory; cli.js saves it to todo.json.\nfunction create(items = []) { return { items: items.map((x) => ({ ...x })) }; }\nfunction add(list, text) {\n  const t = String(text || '').trim();\n  if (!t) throw new Error('A todo needs some text.');\n  const id = list.items.reduce((m, x) => Math.max(m, x.id), 0) + 1;\n  list.items.push({ id, text: t, done: false });\n  return id;\n}\nfunction done(list, id) {\n  const item = list.items.find((x) => x.id === Number(id));\n  if (!item) throw new Error(`No todo ${id}.`);\n  item.done = true;\n}\nconst open = (list) => list.items.filter((x) => !x.done);\nmodule.exports = { create, add, done, open };\n",
      'src/cli.js': "#!/usr/bin/env node\nconst fs = require('fs');\nconst T = require('./todo');\nconst FILE = 'todo.json';\nconst list = T.create(fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : []);\nconst [cmd, ...rest] = process.argv.slice(2);\nif (cmd === 'add') console.log(`Added ${T.add(list, rest.join(' '))}`);\nelse if (cmd === 'done') T.done(list, rest[0]);\nelse for (const x of list.items) console.log(`${x.done ? '[x]' : '[ ]'} ${x.id}. ${x.text}`);\nfs.writeFileSync(FILE, JSON.stringify(list.items, null, 2));\n",
      'test/todo.test.js': "const test = require('node:test');\nconst assert = require('node:assert');\nconst T = require('../src/todo');\n\ntest('add gives each todo the next id', () => {\n  const l = T.create();\n  assert.equal(T.add(l, 'a'), 1);\n  assert.equal(T.add(l, 'b'), 2);\n});\n\ntest('done hides a todo from the open list', () => {\n  const l = T.create();\n  T.add(l, 'a'); T.add(l, 'b'); T.done(l, 1);\n  assert.deepEqual(T.open(l).map((x) => x.text), ['b']);\n});\n",
      'docs/roadmap.md': '# Roadmap\n\n- Clear completed todos\n- Due dates\n- Colours in `list`\n',
      '.gitignore': 'node_modules/\ntodo.json\n',
    },
    agents: [
      { key: 'captain', name: 'Captain', roleKey: 'manager', purpose: 'Plan the roadmap, assign work and review it', shared: true },
      { key: 'builder', name: 'Builder', roleKey: 'developer', purpose: 'Build features in src/' },
      { key: 'qa', name: 'QA', roleKey: 'qa', purpose: 'Test every change and report clearly' },
    ],
    tasks: [
      { key: 'clear', title: "Add a 'clear' command that removes completed todos", detail: 'node src/cli.js clear. Add a test in test/todo.test.js.', priority: 'high', agent: 'builder', folder: 'next' },
      { key: 'due', title: 'Support due dates on todos', detail: 'add "text" --due 2026-01-31; list shows overdue items first.', priority: 'medium', folder: 'next' },
      { key: 'edge', title: 'Test edge cases: empty text, unknown ids', priority: 'medium', agent: 'qa' },
      { key: 'docs', title: 'Document every command in the README', priority: 'low' },
      { key: 'setup', title: 'Set up the project and its tests', priority: 'medium', agent: 'builder', status: 'done' },
    ],
    folders: [{ key: 'next', group: 'tasks', name: 'Next release' }],
    memory: '## Goal\nA small, well-tested todo CLI.\n\n## Conventions\n- Keep logic in src/todo.js and the command line in src/cli.js.\n- Every change comes with a test.\n\n## How to run and test\n- npm test\n',
  };

  return { STORAGE_KEY, CONCEPTS, TOUR, SAMPLE, shouldShow, startTour, next, back, stop, current, progress };
}));
