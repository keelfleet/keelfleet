# Where a team's tokens go, and what Keelfleet does about it

In a live run with seven agents, the three builders used about 1.5M of 13M tokens. The rest went to coordination and
review: the same code read again, on the most expensive model. A later run cost less, but a third of it went to the design:
two teammates installed, probed and mutated a skeleton before anything was built. These are the rules that came out of both.

## Reviews

| Rule | How it works | Code |
| --- | --- | --- |
| A change is read once | A task is rated and reviewed on its own commits. Commits that were approved already, or came in from a teammate's branch, are left out. A conflict solved in a merge counts for whoever solved it | `ownChange` in `lib/git.js` |
| A second look reads only the fix | Keelfleet keeps the last commit each reviewer gave a verdict on, and asks for `git diff <that commit>..<commit under review>` plus the task note | `lib/reviews.js` |
| Risk is about content | Auth, deleting data, dependencies, config and security-sensitive code are high risk. Size alone is a "large change": the same careful route, but not the top model | `lib/risk.js` |
| A design is read once | The design task of a goal gets one reviewer, the Critic on `sonnet` (without one: another lead, else the Captain, else you). It reads the contract and who owns which files. Keelfleet refuses installs and scripts in that review. The skeleton's code is read once, in the review of the integrated whole | `designRoute` in `lib/risk.js`, `reviewStop` in `lib/server-watch.js` |
| The Critic's top model is the exception | `opus` only for a change that is high-risk by its content, or a second look after a `FAIL`; never for a design | `isHard` in `lib/reviews.js` |
| QA tests what was asked for | Each slice is tested against its task's own description, and the integrated app gets one pass | `criteriaOf` in `lib/server-slices.js` |
| Probe scripts have a limit | One per risky area: auth, deleting data, security, money, CSV. One more for the script that shows a bug found before, and one for QA to open a page. The same file is probed once per area and goal, whoever did it; QA goes first. A review runs probes three times at most: two, and a final one; one command that runs several counts once. A probe is changed by writing the file again: a `sed -i` on one is refused. Keelfleet counts the scripts run from the scratch folder, refuses any over the limit, and adds the count to the verdict | `depth` and `newAreas` in `lib/reviews.js`, `lib/probes.js` |
| Tests don't depend on who reviews | With or without a Critic, every slice is told to bring automated tests for its logic, code that runs in the browser included. QA hears which changed files no test names, and its `PASS` is only taken with a "No tests: …" line | `TESTS_RULE` in `lib/server-state.js`, `testsText` in `lib/server-review.js`, `lib/untested.js` |
| Nobody reviews without being asked | A Critic or QA with no review and no task can read and message, nothing else; the Captain is told. Its `PASS` or `FAIL` on work it wasn't asked to check is refused. What you ask for yourself always goes through | `reviewStop` in `lib/server-watch.js` |
| Two rounds at most | After two rounds of fixes, a third `FAIL` brings the task to you with what is still disputed. Merge conflicts don't count. When you send it back, the count starts again | `overRounds` in `lib/reviews.js` |
| Nobody reviews twice | The Captain can't give the Critic a separate "review X" task while other work is open: Keelfleet asks for each review itself | `reviewTwice` in `lib/server-review.js` |

## The Captain's two models

With the model set by role, a Claude Code Captain in Chat has two conversations:

- **Planning**, on `opus`: the goal, the plan, slicing, and everything you write yourself.
- **Routine steps**, on `sonnet` with less effort: news, handing out planned tasks, questions from the team, reading a diff or a design, the integration, the final report. It starts anew for each goal.

Keelfleet chooses per message, and changes over when a turn has ended. The new conversation gets a short note: the goal,
the plan, the team and where each task stands. If a routine step needs planning, the Captain runs `crew think "<why>"`.
**Edit agent…** shows both models. Choose a model there yourself and it is used for everything, in one conversation.
`KEELFLEET_CAPTAIN_STEPS=off` turns this off.

### What the Captain cost in the v6 run

$1.25 of $3.46. Where it went, and what the changes since should do to it. The second column is an estimate from the
same token counts and prices, not a new measurement.

| Step | v6 | Expected | Why |
| --- | --- | --- | --- |
| Planning, slicing, handing out (6 turns on `opus`) | $0.63 | about $0.63 | Stays on `opus` |
| Reading the design, as there was no Critic (`opus`) | $0.16 | about $0.08 | On `sonnet`, at half the price, as a design review: the contract only, no tests. A design given with `--files` used to count as a slice, so QA checked it too, for another $0.16 |
| Integrating (`opus`) | $0.30 | about $0.07 | On `sonnet`: $0.15 for the same tokens, and about half of that again because nothing is read or run again when QA tests the whole next. In v6 it read 50,000 characters of code |
| News and routine steps (`sonnet`) | $0.16 | about $0.16 | Unchanged |
| **All** | **$1.25** | **about $0.95** | $1.02 if every step took the same tokens and only the model changed |

The conversation is also shortened before the integration when it is long, not only after it.

## Permission requests

- `crew` messages are never risky because of their length, quotes or what they mention. A command in the same line still counts: `crew comment … && git branch -D x` asks, because of the branch. So does a command inside `$( )`.
- A request that runs a script carries the script's text (and the scripts it names), so the Captain or lead can decide. They know which review the agent is doing. They send it to you only for installs, network, deletes and writes outside the project.

## Warnings while it runs

Needs you shows a card, once per teammate and goal, when

- a teammate has used more than 25% of the upper end of the goal's estimate, or
- a reviewer or QA has used more than twice what a builder used on average.

It names the main reason and the task most of it went to. Below $0.25 (or 150,000 tokens) there is no warning.

## Limits

- Which commits are a task's own comes from git: the branch's history and its log. When git can't tell, the whole change is shown.
- Reviewers are told what to read and how deep to go. Keelfleet can't stop them from reading more. It stops scripts and installs only where the CLI asks first (Chat); commands the CLI allows by itself, such as `npm test`, go through.
- Rating by content looks at file names and added lines. It can miss risky code that looks harmless.
- Costs are the engines' own estimates, and only agents in Chat can be measured.
