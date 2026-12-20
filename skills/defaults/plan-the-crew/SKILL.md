---
name: plan-the-crew
description: Size the team, slice the work by files and estimate cost. Use when planning a new goal, before crew propose.
license: MIT
---
# Plan the crew

The cheapest team that can do the job well is the right one. Every teammate reads its own copy of the context, and every
hand-over costs a review.

## 1. Look before you plan
- Read the goal, then the file list and the README. Open code only where the plan depends on it.
- Write down what "done" means in two to five checks a person could run. Can't? Ask one question with `crew ask`.

## 2. Pick the size
| Size | Looks like | Team |
| --- | --- | --- |
| small | one area, under about five files | one Builder |
| medium | two or three parts that meet at an interface | Architect, one or two Builders, Critic, QA |
| large | several parts, or risky data, money or sign-in | the same, one more Builder only if a slice would wait |

Between two sizes, take the smaller. `crew grow` can add a Builder later.

## 3. Slice by files
- A slice is something one agent can build and test alone. Every file has one owner; shared files (package.json, the main
  stylesheet, routes index) belong to one slice.
- Two slices that need the same file are one slice, or the contract is missing: plan a design task first.
- Give each slice a definition of done taken from your checks, and its files with `--files`.
- Every definition of done asks for automated tests of the slice's logic, code for the page included. Leaving out the Critic
  saves a review, never the tests: then they are what is left.
- Don't plan review or test tasks. The Critic and QA are asked by themselves.

## 4. Estimate, then ask
- Keelfleet adds a cost range to your proposal. If the range looks high for the goal, drop a role or a slice before asking.
- Send at most five ranked steps: `crew propose "<roles>" --plan "<steps>" --size <size>`. End your turn.

## Mistakes to avoid
- A design task for a small goal. The Builder can decide.
- Slices cut by layer when every feature touches each layer: cut by feature instead.
- Slices that can't be tested until another one is finished.
