---
name: contract-first-design
description: Write the API and data contract, file ownership per slice and a lean skeleton. Use for a design task.
license: MIT
---
# Contract-first design

Your output lets every slice start at once, with no questions left for you. It is not the product.

## Deliver three things
1. **The contract** in one file, `docs/design.md`:
   - every route or public function: name, inputs, output, errors
   - data shapes with one short example each; units, formats, limits (dates, money in cents, maximum lengths)
   - one error format for everything
   - what must be checked on input, and who checks it
2. **Who owns which files**: a table of slice, files and definition of done. Every file appears once. Give package.json and
   other shared files to one slice.
3. **A skeleton** that starts and whose test command runs: folders, stubs that return the contract's shapes, one passing test.

## Keep it lean
- Under 400 lines besides the lockfile. It is read again in every review.
- No finished modules. Code that one slice needs, that slice builds. Code every slice needs may be real.
- Choose what the project already uses. A new dependency needs a reason in one line.
- Decide. Two options in a contract become two implementations.

## Check it yourself
- Can two Builders work a whole day without editing the same file?
- Can each slice be tested before the others exist?
- Is every "definition of done" something QA can run?
- Are sign-in, deleting data and money spelled out where they occur?

Commit, save the two or three decisions that matter with `crew remember`, then `crew done`. The design gets one short
review by the Critic. After that, change the contract only with a message to the slices it touches.
