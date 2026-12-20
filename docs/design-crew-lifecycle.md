# Design: `crew start / stop / restart` (manager controls the team)

> History: written before this was built, and kept for its reasoning. The [README](../README.md) describes how Keelfleet works now.

Status: design for build, **revision 2** (Critic's must-fixes from `crew comments 5b178058a87b` applied; see §0). Revision 2 wins wherever it differs from the original text. Owner: Architect. Builder builds it. Approval goes Architect (first level), then Captain, and Ani merges.
Approved scope (Ani, Dec 15, `.keelfleet/memory.md` "Next features" item 2): managers only, via `crew`, never the human token or the HTTP API.
Baseline: `main` at `10dda7e` (v0.3). Line numbers refer to that commit.
Files: **`server.js`, `bin/crew`, `lib/roles.js` only.** Nothing in `public/*`.

## 0. Revision 2: must-fixes (Critic review of a100c33)

| # | Finding | Decision |
|---|---|---|
| R1 | **High: the reason reached terminal input.** §2 said "never into a shell", but §3 put `<reason>` into the outbox, and `flush` types it and presses Enter (`server.js:183-202`). Shell's `ready: null` (`lib/engines.js:60-63`) means it becomes ready after 2 s of quiet (`server.js:267-269`), so a reason like `` `rm -rf x` `` would run. | The **reason never goes into any terminal**. It's stored only in `logEvent` and `appendNotes`. The `note` option carries a **fixed constant**: `You were restarted by your manager. Check git status and your notes, then continue your task.` `note` (and the restart briefing) is pushed **only for supported AI engines** (`claude`, `codex`, `gemini`). For `shell` and `custom`, nothing automated is pushed, including the briefing on a restart. |
| R2 | **High: `byName` can resolve the wrong agent.** `slug('QA-One') === slug('QA One') === 'qa-one'`, and `find` returns the first match (`server.js:50`, `:793`). | Add a resolver `resolveTeammate(pid, n)` for these 3 commands: (1) an **exact case-insensitive name** match wins; (2) otherwise a **unique** match on the stored `x.slug === slug(n)`; (3) zero matches gives a `404 No teammate named "<n>"`; two or more give a `404 "<n>" is ambiguous: <names>. Use the exact name.` Never fall back to the first match. (The other crew commands can move to it later, which is out of scope.) |
| R3 | **High: a stop during restart's exit delay still respawns.** `onExit` runs `onExitOnce` after `setTimeout(…, 300)` (`server.js:295`). The session is already deleted, so a `crew stop` in that window finds nothing to cancel (`server.js:302-305`), and the callback starts the agent anyway. | Track pending restarts **by agent id**: `const pendingRestart = new Set()`. Restart adds the id. The callback runs `if (!pendingRestart.delete(id) \|\| !A(id)) return; startAgent(...)`. `stopAgent` and `remove` call `pendingRestart.delete(a.id)`. Result: an explicit stop or remove at any point before the respawn means **zero respawns**. |
| R4 | **The caller's live session isn't checked.** `/api/crew` validates only the persistent token (`server.js:785-786`), so a stale process holding a stopped manager's token could still act. | Lifecycle commands require `sessions.has(a.id)` for the caller, otherwise `409 Your session isn't running; only a live manager can control teammates.` Other crew commands are unchanged. |
| R5 | **409 vs 429 overlapped.** | `409 <Name> is already restarting.` when `pendingRestart.has(id)` or `s.onExitOnce` is set, meaning a restart or engine switch is in flight. `429 <Name> was restarted <n>s ago; wait <m>s.` when no restart is pending but `now - lastRestartAt < 30 s`. The 409 is checked first. |
| R6 | **Queue position was ambiguous.** | Report the number of agents **ahead**, zero-based: the index of the target in `startQueue`, i.e. `0 ahead` when it's next. |
| R7 | **Idle queue.** | No added wait: if the queue is empty and `now - lastSpawnAt >= START_SPACING_MS`, `pumpStarts` spawns at once (`server.js:215-221` already does this, so it must stay that way). The reply then says `Starting <Name> now.` |

## 1. Commands

```
crew start   <Agent>             start a stopped teammate (joins the staggered start queue)
crew stop    <Agent> ["reason"]  stop a running or queued teammate; its open task stays 'doing'
crew restart <Agent> ["reason"]  stop, then start again once it has exited
```

- `<Agent>` is resolved with `resolveTeammate` (R2): an exact case-insensitive name first, then a unique slug, **within the caller's project only**.
- Transport: `bin/crew` POSTs `{ cmd: 'start'|'stop'|'restart', to: <Agent>, text: <reason> }` to `/api/crew` with `KEELFLEET_AGENT_TOKEN`, like every other crew command (`bin/crew:47-66`). There is no new HTTP route, and the human token is never used.
- Exit codes are unchanged: 0 means OK or a friendly no-op, and 1 means refused, printed as `crew: <error>`.

## 2. Server rules (enforced in `/api/crew`, in this order)

| # | Rule | Check | Response on failure |
|---|---|---|---|
| 0 | **Live caller** (R4) | `sessions.has(a.id)` | `409 Your session isn't running…` |
| 1 | **Managers only** | `a.level === 'manager'`, the same pattern as `merge` and `allow` (`server.js:883`, `:895`). Leads, reviewers, members and juniors are all refused. | `403 Only the manager can start, stop or restart teammates. You are <Level> level. Use crew ask to suggest it to the human.` |
| 2 | **Same project** | The target comes from `resolveTeammate` (R2), which only searches `teamOf(a.projectId)` (`server.js:80`). An agent in another project is "not found". | `404 No teammate named "<x>". Run crew team to see names.` (also when `to` is missing: `400 usage: crew start <Agent>`) |
| 3 | **Not yourself, not another manager** | `target.id !== a.id` and `target.level !== 'manager'` | `403 You can't <cmd> yourself.` / `403 <Name> is a manager; only the human can <cmd> them.` |
| 4 | **Start reuses the queue** | `startAgent(target, { resume: true, task, note })` (`server.js:208`). It's a friendly no-op if `sessions.has(target.id)` or `target.queued`. | Not a failure. `200 <Name> is already running.` / `200 <Name> is already queued to start (N ahead).` |
| 5 | **Stop reuses `stopAgent`** | `stopAgent(target)` (`server.js:302`). Tasks are **not** touched: an open task stays `doing`, and its `stage`/`approvals` are kept. It's a friendly no-op if the target isn't running or queued. | `200 <Name> is already stopped.` |
| 6 | **Restart = stop → start on exit** | `pendingRestart.add(id)`, then `s.onExitOnce = () => { if (!pendingRestart.delete(id) || !A(id)) return; startAgent(...) }`, then `stopAgent` (R3), the pattern from `switchEngine` (`server.js:325-326`). Refused if the same target was restarted in the last 30 s (`target.lastRestartAt`). | `409 already restarting` if one is pending; otherwise `429 <Name> was restarted <n>s ago; wait <30-n>s.` (R5) |
| 7 | **Audit trail** | `logEvent('agent', …, { agentId: target.id, projectId })` and `appendNotes(p, target, …)`, recording who, what and why. | – |
| 8 | **`crew team` shows real state** | Each line shows `plainStatus(x).stage` (`server.js:513-531`) instead of only `running`/`stopped` (`server.js:848`). | – |

### Messages written (rule 7)

- Event: `Captain stopped Builder: "<reason>"`, `Captain started Builder`, `Captain restarted Builder: "<reason>"`. If no reason is given, the text ends after the name.
- Target notes: `Stopped by Captain: <reason>. Open task <id> stays in progress.` and `Restarted by Captain: <reason>.` and `Started by Captain.`
- The reason is trimmed and capped at 300 characters. It goes through `appendNotes` and `logEvent` only, **never into any terminal, of any engine** (R1).

### Start and restart: what the target is told

- Find the target's open task: the newest `doing` task, picked the same way as `crew done` (`server.js:798`).
- Call `startAgent(target, { resume: true, task, note })`:
  - When `task` is set, `spawnAgent` already re-briefs even on native resume (`needsBrief = … || task`, `server.js:260`).
  - **Small new option `note`:** `spawnAgent` pushes `note` onto `s.outbox` after the briefing. The input gate delivers it only once the session is `ready` (`flush`, `server.js:183-185`). **Revised (R1):** the note is the fixed constant from R1 and never contains the reason. It's pushed only for `claude`/`codex`/`gemini`; `shell` and `custom` get no automated input at all. Without this, a native-resume agent with no open task gets no message at all.

## 3. Required fix found during design: stop must not look like a failed launch

`onExit` classifies any non-zero exit within 20 s of start as a launch failure (`server.js:286-290`). It sets `status = 'error'` with "It exited right after starting". A manager's `crew stop` or `crew restart` of an agent still starting, and today's Stop button, would therefore show a false error.

- `stopAgent` sets `s.stopRequested = true` before `s.term.kill()`.
- `onExit` skips the `failAgent` branch when `s.stopRequested`, and logs `stopped` instead.

This is in scope because rules 5 and 6 depend on it. It also fixes the Stop button.

## 4. Edge cases (decisions)

| Case | Decision | Why |
|---|---|---|
| **Target is on an open permission prompt** | Allowed. `stop`/`restart` kill the pty, and `onExit` already calls `closePrompts(id, 'agent stopped')` (`server.js:285`). The reply adds: `(Its open permission request <prId> "<question>" was closed.)` `start` doesn't apply because the agent is running. | The same behaviour as `switchEngine` (`server.js:322`). Restart is a legitimate way out of a stuck prompt, and the manager should know a request was dropped. |
| **Target is a usage-limited agent** (`target.limitHit`) | `start`/`restart` are **allowed**, and the reply warns: `Note: <Name> hit its <engine> usage limit earlier ("…"). If it's still limited, ask the human to switch its engine.` `limitHit` is cleared before queuing, and `evaluateScreen` sets it again if the limit is still on screen (`server.js:348-349`). | Limits reset over time, and the flag is sticky today, so refusing would wedge the agent. Switching engine stays human-only. |
| **Target removed or stopped mid-restart** (including the 300 ms exit delay) | `pendingRestart` (R3): `remove`/`stopAgent` delete the id, and the callback returns without spawning. It also checks `A(target.id)`. `pumpStarts` already skips removed agents (`server.js:221`). `remove` calls `stopAgent`, which also drops any queue entry (`server.js:303-304`). | No ghost spawn. |
| **Restart while the start queue is busy** | The restart is queued after the exit like any start. The reply reports the position: `Restarting <Name> (queued, N ahead).`, with N zero-based (R6) If the target is *already queued* (not running), restart means "stay in the queue", a no-op with the position. | Respects staggering (fix 2). Never jumps the queue. |
| **Restart while a restart or engine switch is pending** (`pendingRestart.has(id)` or `s.onExitOnce` set) | `409 <Name> is already restarting.` | Keeps one exit callback. Otherwise the second would overwrite the first. |
| **Start of an agent whose last launch failed** (`status === 'error'`, `lastError`) | Allowed. `startAgent` already clears `lastError` (`server.js:211`). The reply includes `Last launch failed: <lastError>. Retrying.` If the CLI is still missing, `failAgent` sets the error again and the manager sees it in `crew team`. | It's the same as the human's Retry. The manager has the information to stop retrying. |
| **Stop of a queued (not yet spawned) agent** | `stopAgent` removes it from the queue (`server.js:303-304`). The reply: `Removed <Name> from the start queue.` | – |
| **Stop/restart of an agent mid-`typing`** | Allowed. `flush` timers already guard on `sessions.has` (`server.js:191`, `:195`). | No partial input is resent to a new session, because the outbox belongs to the old session. |
| **Manager has no session** | Refused with a 409 (R4): the token alone isn't enough. | A stale token from a stopped session must not control teammates. |
| **Cooldown scope** | Only `restart` has a cooldown (30 s, `RESTART_COOLDOWN_MS`). `start`/`stop` are idempotent, so repeating them is harmless. | Prevents restart loops. Matches Ani's rule. |

## 5. `crew team` output (rule 8)

```
- Builder: Developer, Member · queued: Starting soon (agents start a few seconds apart) · working on: … [id]
- QA: QA / test engineer, Member · error: Couldn't start: Codex CLI is not installed … 
- Designer: Developer, Member · blocked: Near its usage limit. Switch engine to keep going (…)
- Critic: Code reviewer, Lead · blocked: Waiting for permission: "…"
- Architect: Tech lead, Lead · working
```

Each line is built as `· ${st.stage}${st.stage === 'working' || st.stage === 'idle' ? '' : `: ${st.text.slice(0, 100)}`}`, where `st = plainStatus(x)`. The task suffix stays as today. This reuses `plainStatus` only, so there is no new state.

## 6. Changes by file

**`server.js`**
- Constants: `const RESTART_COOLDOWN_MS = 30000;`.
- `stopAgent`: set `s.stopRequested = true` before kill. In `onExit`, guard the failure branch with `!s.stopRequested` (§3).
- `spawnAgent(a, { resume, task, note })`: after the briefing push, `if (note) s.outbox.push(note)`.
- `/api/crew`: add `case 'start': case 'stop': case 'restart':` with rules 1–3, then dispatch. Add a small helper `queuePos(id)`, which returns the index in `startQueue` plus 1.
- `case 'team'`: show the stage and text from `plainStatus` (§5).

**`bin/crew`**
- Parse `start|stop|restart` as `body = { cmd, to: a._[0], text: a._.slice(1).join(' ') }`.
- Add three usage lines marked "(manager)".

**`lib/roles.js`**
- In the manager-only block (`lib/roles.js:139-142`), add: `` `crew start <Agent>` / `crew stop <Agent> ["reason"]` / `crew restart <Agent> ["reason"]`: control teammates' sessions (not yourself or other managers). Use restart for a stuck or looping agent; stopping keeps its task open. ``

## 7. Definition of done (Builder)

1. `node --check server.js && node --check bin/crew` passes, and `npm test` still passes.
2. All 8 rules are demonstrated with real `crew` output pasted into `crew done` (from the Captain's terminal, plus one non-manager terminal for rule 1):
   1. a lead (e.g. Architect) runs `crew stop Builder` and gets a 403;
   2. an unknown or other-project name gets a 404;
   3. `crew stop Captain` (self) and stopping another manager are refused;
   4. `crew start` on a running agent gives a friendly no-op, and on a stopped agent it shows `queued`;
   5. after `crew stop`, the target's open task is still `doing` (`crew tasks`);
   6. `crew restart` twice within 30 s gets a 429 the second time;
   7. the event and the target's notes line are shown;
   8. `crew team` shows queued, error or limit states.
3. `crew help` lists the three commands.
4. The manager role brief lists them, checked with a freshly written `.keelfleet/roles/<manager>.md`.
5. Stopping an agent within 20 s of start doesn't set `status: 'error'` (§3).
6. No changes outside `server.js`, `bin/crew` and `lib/roles.js`.
7. **Revision 2 checks (show each in `crew done`):**
   1. R1: the target's terminal never contains the reason text. A restarted Shell/custom agent receives zero automated bytes.
   2. R2: with agents `QA One` and `QA-One`, `crew stop QA-One` stops `QA-One`, and an ambiguous slug gives a 404 listing both.
   3. R3: `crew restart X`, then `crew stop X` within 300 ms of its exit, leaves X stopped with no respawn. Remove mid-restart behaves the same.
   4. R4: a stopped manager's token gets a 409.
   5. R5: the second restart while one is pending gets a 409; after it completes and within 30 s, a 429.
   6. R6: the reply says `0 ahead` when the target is next.
   7. R7: on an idle queue the reply says `Starting <Name> now.`

QA writes the automated tests in parallel (task `22b60de0dd51`). Builder doesn't edit `test/**`.
