# Building in parallel

How a team shares the building work of one goal. The rules are in `lib/slices.js`.

## The steps

1. **Plan.** The Captain proposes a plan with a size. Only medium and large goals are split.
2. **Design.** The first task of a tech lead delivers the contract, who owns which files, and minimal stubs. Over 400 lines, Keelfleet adds a comment that says so. What only one slice needs is built by that slice. The code reviewer reads the contract and the file ownership once; nothing is installed or run, and QA isn't asked.
3. **Slice.** `crew task add "<title>" --to <Agent> --files "src/api/, src/db.js"` gives a teammate a part that it alone owns. Developers and tech leads can take one. The code reviewer and QA can't, so they stay independent.
4. **Build.** Each slice is built on its owner's branch, at the same time as the others. At most three teammates build at once; **Team settings** changes that (1 to 8). More tasks wait in line.
5. **Test each slice.** QA tests a slice against what its task asked for as soon as it is finished, while the others are still being built. A `FAIL` sends it straight back to its builder. Nothing else is reviewed yet, and its owner can start another task.
6. **Integrate.** When all slices are finished and tested, the Captain hears it once and runs `crew integrate`. Keelfleet merges them into the Captain's branch and opens one task for the whole. The Captain runs the tests there and finishes that task with `crew done --task <id>`.
7. **Review once.** The whole goes through the normal review by risk, and QA makes one short pass over the app. Nobody who built a slice can review or approve it. With no independent reviewer left, it comes to you. When it is approved, its slices are done.

A goal with a single slice skips the slice test and the integration, and is reviewed like any task.

## What Keelfleet checks

| Situation | What happens |
| --- | --- |
| Two open slices claim the same files | The Captain gets a warning at once, and both cards show it. The task is still created |
| A slice changed files outside its own | A comment on the slice names the files and whose they are. It doesn't block |
| The slices conflict when merged | Nothing half-merged is left. The slice that changed files it doesn't own goes back to its owner, else the later one, with the files and the branch to merge. The others stay merged |
| The whole is sent back | The Captain sends the slice at fault back with `crew reject <slice id>`, and integrates again |

## Idle teammates and new ones

- **Idle.** When a teammate has no task while there is work it could take (a task waits, or it had no part in the goal yet), the Captain gets one message, after its own turn ends. It can reassign work, split some off, or leave the teammate idle. It isn't asked again about that teammate until the teammate has had another task. The code reviewer and QA are left out: what they check comes to them by itself.
- **One more.** When work waits and nobody suitable is free, the Captain is told once for each goal, and can run `crew grow "Builder 2" --why "<what it would build>"`. An idle **shared** teammate from another project comes before a new one. The card in Needs you shows the reason and a rough cost. Nobody joins until you accept.

## Limits

- Slices need git and a branch for each teammate.
- Each teammate has one branch. If it has started another task when its slice is sent back, the commits of both are on that branch and are integrated together.
- File ownership is a warning, not a lock: an agent can still write outside its slice.
