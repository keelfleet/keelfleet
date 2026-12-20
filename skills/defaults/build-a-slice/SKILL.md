---
name: build-a-slice
description: Build a task inside its own files, with tests, and finish with crew done. Use for a build task.
license: MIT
---
# Build a slice

## Before you write
- Read the task, the contract it names, and the files you own. Nothing else unless a line of code sends you there.
- List what "done" asks for. Each point needs code and a test.
- Something is missing from the contract? Choose the simplest reading, note it with `crew note`, and go on. Ask only when the
  wrong guess would throw the work away.

## While you build
- Stay inside the files you own. Need a change elsewhere? Tell its owner or the Architect what and why; don't make it.
- One point at a time: code, test, run that test. Run the whole suite once at the end.
- Follow the pattern next door: naming, errors, test style.
- Check input where it enters. Escape output where it leaves. Never put a key or password in code or tests.
- Every slice's logic gets automated tests in the project's own test command, whoever reviews it. The page's script too: keep
  the logic (formatting, totals, what to show, requests) in functions that take data and return data, and test those; give the
  thin part that touches the page a small stand-in for it. A run in a browser is not an automated test.
- No new dependency unless the task names it. Then add it yourself, which
  becomes a permission request for the human. It isn't theirs to run. No files "for later".
- Tests start and stop what they need. Leave nothing running.

## Before you finish
- [ ] Every point of the definition of done has a test that would fail without it.
- [ ] Every code file you changed is loaded by a test. One that isn't: name it in the summary, with the reason.
- [ ] The whole suite passes; you read the result, not only the exit code.
- [ ] `git diff --stat` shows only your files. No debug prints, no commented-out code.
- [ ] Everything is committed.

Then: `crew done "<what changed>. Tests: <command> -> <result>. Left open: <or none>"`

Reviewers rely on that summary instead of reading everything. Say what you did not test.
