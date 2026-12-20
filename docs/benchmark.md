# What a team costs: before and after

Two fixed tasks, given to a real team of Claude Code agents, before and after the changes described under
[Spending fewer tokens](../README.md#spending-fewer-tokens). Measured in December 2026. Costs are Claude Code's own
estimate at API prices, not a bill.

| Task | | Tokens | Cost | Minutes | Turns | From cache |
| --- | --- | --- | --- | --- | --- | --- |
| **Simple**: temperature converter, Captain + Builder | before | 1,266,134 | $1.27 | 3.8 | 9 | 91.5% |
| | after, run 1 | 424,606 | $0.43 | 1.5 | 8 | 90.7% |
| | after, run 2 | 450,067 | $0.44 | 1.5 | 8 | 91.1% |
| | **saving (mean)** | **65%** | **66%** | | | |
| **Complex**: bookmarks API, 5 agents | before | 17,739,605 | $9.58 | 8.4 | 61 | 97.1% |
| | after, run 1 | 1,669,949 | $1.72 | 4.5 | 25 | 90.5% |
| | after, run 2 | 1,867,991 | $1.63 | 4.2 | 26 | 91.9% |
| | **saving (mean)** | **90%** | **83%** | | | |

Every run finished and the project's own tests passed. The four "after" projects also passed a separate check written
from the task text, not by the agents (14 checks for the converter, 24 or 25 for the API, depending on whether it has
PUT, PATCH or both). The "before" projects were not kept, so they did not get that check.

## Cost by teammate, complex task

| Teammate | Before | After, run 1 | After, run 2 | Model before → after |
| --- | --- | --- | --- | --- |
| Captain | $2.77 | $0.52 | $0.53 | opus → opus |
| Critic | $1.95 | $0.45 | $0.34 | opus → opus |
| Architect | $1.94 | $0.12 | $0.13 | opus → sonnet |
| Tester | $1.58 | $0.20 | $0.20 | opus → sonnet |
| Builder | $1.33 | $0.43 | $0.44 | opus → sonnet |

## How far to trust this

- "Before" is one run of each task and "after" is two. Agents don't do the same thing twice, so read the savings as
  approximate.
- Part of the complex saving comes from smaller plans. Before, the Captain split the goal into several tasks (8 on the
  board at the end, the goal included); after, it gave the whole API to one Builder (2 on the board). Work that really
  needs splitting will save less.
- "After" includes turns that were still running when the goal was done. "Before" does not, so it is slightly too low.
- The work was rated high risk in both complex "after" runs, so the Critic and the Tester both checked it before it
  was approved.
- All agents were in Chat with Claude Code. Other engines and terminals were not measured.
- The "before" agents loaded the MCP servers and skills set up on the computer used. With fewer of those, "before"
  would have been cheaper and the saving smaller.
- RTK was not measured: it was not installed, and Keelfleet never installs it. To measure it, turn it on in a project of
  your own and compare the Usage view.

## Size of each role's brief

Estimated tokens, read once at the start of a conversation and kept in it.

| Role | Before | After |
| --- | --- | --- |
| Engineering manager | 1,250 | 627 |
| Product manager | 870 | 416 |
| Tech lead | 757 | 454 |
| Code reviewer | 681 | 437 |
| Developer | 600 | 352 |
| QA | 590 | 372 |
| Researcher | 560 | 357 |
| Junior | 521 | 340 |
| DevOps | 516 | 328 |
| Docs | 508 | 313 |
| Generalist | 488 | 306 |

The rest moved to `crew help <topic>`, which an agent reads when it needs it.

## Repeat it

**This spends your plan**: every agent is a real CLI, signed in as you.

```sh
node scripts/benchmark.js simple
node scripts/benchmark.js complex --max-usd 15 --out result.json
node scripts/benchmark.js simple --server ../another-checkout   # measure another version
node scripts/benchmark.js simple --sandbox                     # the same in sandbox mode
```

It works in a temporary project with its own data and port. The script plays the human: it accepts the proposed team,
allows requests rated low risk, refuses the others, and approves finished work and the merge. It stops at `--max-usd`
(default $5 and $15), after `--minutes` (default 45), or when nobody has worked for 5 minutes.
