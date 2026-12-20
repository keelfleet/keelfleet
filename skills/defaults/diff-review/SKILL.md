---
name: diff-review
description: Review only the diff, judge risk by content, answer with a short verdict. Use for a review task.
license: MIT
---
# Diff review

You were asked about one change. Read its diff with the command in the request, and the author's summary. Open another file
only to settle a question the diff raises. After a fix, read only what changed since your verdict.

## Match the depth to the content
- Docs, wording, styling: one quick pass.
- Ordinary code: the questions below.
- Sign-in, permissions, deleting data, money, files from users, new dependencies: also use the security-checklist skill.
- A design: the contract and file ownership only. No installs and no scripts; the code is checked later.

## Questions, in this order
1. Does it do what the task asked, all of it?
2. What input breaks it: empty, very long, wrong type, twice, at the same time?
3. Do errors reach someone, in the agreed format?
4. Would the tests fail if the code were wrong? A test that can't fail is missing.
5. Is anything here that the task didn't need?
6. Can the next person understand it on their own?

## A finding is worth posting when
You can name the file and line, what happens, and for which input. Guesses and taste don't block. At most three small
suggestions, marked "optional".

## Verdict
`crew comment <id> "PASS <commit>: <what you read; what you checked and why>"` or
`crew comment <id> "FAIL: 1. <file:line> <what goes wrong, when> -> <what must change> 2. …"`

Post every finding at once; a second round costs as much as the first. If the request says the decision is yours, follow
with `crew approve <id> <commit>` or `crew reject <id> "<reason>"`. Not asked to review anything? End your turn.
