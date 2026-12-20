---
name: fix-from-review
description: Fix exactly what a review found, in one round, without rewrites. Use when a task is sent back from review.
license: MIT
---
# Fix from review

One round: read all findings, fix them together, send it back once.

1. `crew comments <id>` shows every finding. List the ones marked as must change; the rest is optional.
2. For each one, reproduce it first: a failing test, or the exact input. That test stays.
3. Make the smallest change that makes the test pass, in the place where the mistake is, not where it shows.
4. Look for the same mistake in the rest of your own diff. Fix it there too. Stop at your diff.
5. Run the whole suite, commit as a new commit (the reviewer reads only what changed), and finish.

`crew done "Fixed: <finding> -> <what changed>, test <name>; … Tests: <command> -> <result>"`

## Don't
- Rewrite, rename or reformat anything the review didn't ask about. The second review then has to read it all again.
- Weaken or delete a test to make it pass.
- Fix half and promise the rest.

## You disagree
Answer with a reason and a file and line: `crew comment <id> "Not changed: <finding>. <why>"`. Fix the others. When both
readings are possible, the contract decides; if it is silent, ask the Captain once.

The same finding came back? You fixed the symptom. Explain to yourself why the first fix wasn't enough before you type.
