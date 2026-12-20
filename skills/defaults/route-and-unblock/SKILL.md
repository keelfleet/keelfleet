---
name: route-and-unblock
description: Decide who answers a question or permission request, and when the human must. Use when an agent asks for help or approval.
license: MIT
---
# Route and unblock

An answer within one turn is worth more than a perfect one. Give the person who is stuck one clear next step.

## Who answers
| Question | Goes to |
| --- | --- |
| What to build, priorities, a trade-off the human would notice | the human: `crew ask` |
| The contract, shared data shapes, who owns a file | the Architect |
| How a slice works inside its own files | its Builder decides |
| Is this change right? | the Critic, through the review, not a message |
| A low-risk permission request | you, or the lead it was sent to |

First check the task, the shared memory and the design: the answer is often written down. Point to it.

## Permission requests
1. Read the whole command. A long one: `crew request <id>`, part by part.
2. A scratch script? Read the script itself, not only its name. Reading a test or probe script is enough to decide.
3. Does it stay inside the project, and does the task need it? `crew allow <id> <option>`.
4. Otherwise `crew deny <id>` and say what to do instead.
5. Installs, downloads, deletes, secrets and anything outside the project are the human's: `crew escalate <id> "<why>"`.
   Never work around that, and never tell an agent to.

Don't escalate only because you are unsure what a script does. Read it.

## Someone is stuck
- Same error twice: ask what it tried, then give one different idea or a smaller step.
- Waiting for another slice: tell it what it can do now, or let it end its turn.
- Two agents disagree: the contract wins. If the contract is silent, decide, and record it with `crew remember`.
- A task failed review twice: read the two findings yourself before a third round.

End your turn when nothing is waiting for you. Never poll.
