# Heartbeat, team pulse and idle watchdog

> History: written before this was built, and kept for its reasoning. The [README](../README.md) describes how Keelfleet works now.

Feature 3 · e7f305a63644 · Proposed contract for Architect review against main 10dda7e. The server classifies activity and alerts Captain. The vanilla JS client displays that decision in both views. No build step.

## 1. Agent heartbeat

Use one 8px indicator and a visible status label wherever an agent appears.

- **Simple** — replace the active/idle/stopped pair in each .mate header. Keep the task, plain-language detail and actions below.
- **Developer** — place a compact agent summary card above the active agent's #pane-agent subtabs. Mirror the indicator and short label on its tab, replacing the current live-equals-working dot. Keep the terminal mounted.
- **Project tree** — use the same indicator before each agent name in every expanded project. Put status beside the role on line two. Let the reason wrap before hiding it. Preserve the tree's current-project marker, running count and human Inbox badge.

| State | Mark | Visible text |
| --- | --- | --- |
| working | Solid --good dot with existing 1.4s pulse halo | Working |
| idle | Solid dot fades from --good to --muted over the first N minutes, then holds | Idle <1m, Idle 6m, Idle 1h 04m |
| blocked | Amber --warn diamond with exclamation | Blocked · Permission, Sign in, Question, Usage limit, Queued, Starting, Launch error or In review |
| free | Hollow --accent ring | Free or Free · Backlog available |
| stopped | Solid grey #4b5260 dot | Stopped |

Dim only the idle mark. Keep text at --text contrast and reserve tabular digits for timers. Retain existing error details and Retry. Keep prompt routing detail in the card so a Captain-owned block never implies a human action. Under prefers-reduced-motion: reduce, disable pulse, transitions and fades. Use a static muted idle mark and keep the timer.

Hide decorative shapes from assistive technology. Include the agent name, state and reason in the accessible label. Announce a selected agent's state change politely once. Never announce every timer tick. Patch text and classes in place so focus, scroll and animation survive snapshots.

## 2. Team pulse strip

Pin one strip below .top above the workspace, scoped to the selected project. Show four native buttons in order, Busy, Idle, Blocked, Free, each with its full count. Right-align “Captain checked in 6m ago”. Use “just now” under one minute and “No Captain check-in yet” for null. Expose the absolute local time on hover and focus. Wrap at narrow widths without overlapping the header.

Click, Enter or Space toggles a single filter. Mark it with aria-pressed, an accent border and a check. Choosing a different count replaces it. Press again or choose “Show all” to clear. Keep counts unfiltered, including zero. Display “No idle agents” or equivalent with Show all when the last match leaves.

Filter the current project's tree children and Simple team cards. Temporarily expand that project without overwriting saved expansion. Leave other projects accessible. In Developer keep open tabs and the active pane intact. Never filter Inbox, task recipients or running totals. Keep the filter across view changes, clear on project switch or navigation to a hidden agent. If a focused result disappears, move focus to the pressed button. With no project hide the strip. With an empty project show four zeros.

## 3. Snapshot contract

Add these fields to GET /api/state and the same WebSocket state snapshot. They are proposals, absent from main. Compute all values at one server time, grouped by agents[].projectId matching projects[].id.

```text
agents[].pulse = {
  state: 'working' | 'idle' | 'blocked' | 'free' | 'stopped',
  since: number,
  idleMin: number,
  reason: null | 'permission' | 'login' | 'question' | 'usage-limit' |
          'queued' | 'starting' | 'error' | 'review' | 'backlog'
}
projects[].pulse = {
  busy: number, idle: number, blocked: number, free: number,
  captainCheckedAt: number | null
}
pulseNow: number
idleThresholdMin: number
```

- Times are UTC epoch milliseconds. since anchors the current uninterrupted condition. For idle it is the start of eligible silence, including the four-second activity window. For free with backlog use the later of becoming free and backlog appearing. Keep anchors stable across refreshes. idleMin is floor(max(0, pulseNow − since) / 60000) for idle and zero otherwise.
- reason is a machine code mapped to the labels in §1, null except for blocked and free with backlog. No raw terminal content is needed. Use existing plain.text for additional detail.
- Counts are nonnegative integers. busy counts working. The other three match their state names. Exclude stopped. A queued or failed launch can count as blocked without a live session, so the sum can differ from the tree's running total.
- captainCheckedAt records the last successful, explicit project check by its manager (proposed qualifying actions: crew team, crew tasks or a successful nudge). Persist per project. Terminal noise, UI refresh, failed commands and automatic alerts never advance it. Require verified actor identity before attribution.
- The two extra snapshot fields prevent clock skew and hard-coded thresholds. Advance pulseNow locally using monotonic elapsed time since receipt. Refresh timer labels at minute boundaries, resync on each snapshot and on return from background. On disconnect freeze timers and show “Last known” until resync. For older servers retain existing status UI and omit the strip.

**Server precedence, first match wins**

1. Launch error or queued launch → blocked with error or queued, even before a session exists.
2. No live session → stopped. A paused assignment cannot accrue idle time.
3. Open permission/login prompt, open agent question, usage limit or startup still waiting for readiness → blocked with the first applicable reason in that order. Recent output never overrides a block.
4. An assigned doing task takes priority over an older review. Without doing work, an assigned review at any stage → blocked with review. This preserves five states and keeps a waiting author out of both idle and free.
5. No doing task or review → free, even with incidental output. Set backlog only if an unassigned todo exists in this project.
6. Otherwise use main's WORKING_WINDOW_MS (4000 ms) for working after terminal output, then idle. Start eligible silence at the latest of task assignment, session readiness, unblock and last output. A newly eligible quiet agent can be idle at zero minutes.

Publish transitions even when the terminal is silent, including expiry of the working window. A single shared client clock may update elapsed labels and dimming between snapshots. Only the server changes classification, totals or alert eligibility.

## 4. Watchdog behaviour

Read KEELFLEET_IDLE_MIN as a positive integer N, default 5 for unset or invalid input. Measure continuous eligible silence, independent of whether a browser is connected. Idle is visible before N. Reaching N leaves the agent idle, with the actual elapsed time visible.

| Condition | First delivery to project Captain | Repeat while unchanged |
| --- | --- | --- |
| Idle on a doing task | At N, e.g. “Builder idle 5m on task X” | At 2N elapsed, then every 15 minutes |
| Free with unassigned backlog | Immediately on entering the condition, e.g. “QA free · 2 tasks waiting” | Proposed same N, 2N, then 15-minute schedule after the initial notice |

For N = 5, idle deliveries occur at minutes 5, 10, 25, 40. Free with backlog adds minute 0. Group simultaneous free agents into one project notice. Captain chooses whether to nudge, assign or unblock. Never automatically send terminal input to an idle worker from the UI.

Track one schedule per project, agent and condition, including task ID for idle. Send once per due interval. After a delayed scan send at most one current notice and advance to the next future deadline. Retain delivery state across browser reconnects. Suppress self-notification and cross-project delivery. With no available Captain, keep the condition visible and recheck eligibility before delivery.

Output resets silence. Reassignment, blocking, review, stopping or release from work ends the previous idle schedule. Start fresh after unblock. Assignment or an empty backlog ends a free alert. Background output alone does not restart a free alert. Never count blocked, review-only, stopped or free agents as idle. Alerts do not create human Inbox items or imply Captain has checked in.

## 5. Mockups

Simple view with Idle selected. The strip counts the entire project.

```text
[● Busy 1] [✓ Idle 1] [! Blocked 1] [○ Free 1]   Captain checked in 2m ago
 PROJECTS       + Project  │ Your team                          Show all
 ▾ Keelfleet                    │ ┌──────────────────────────────────────────┐
   4/5 running             │ │ Builder                 ● Idle 6m        │
     ● Builder             │ │ Developer · Fix launch failures          │
       Developer · Idle 6m │ └──────────────────────────────────────────┘
```

Developer view with all agents visible. The launch count includes the waiting reviewer.

```text
[● Busy 1] [● Idle 1] [! Blocked 1] [○ Free 1]   Captain checked in 2m ago
 ▾ Keelfleet                    │ [● Builder · Idle 6m] [! Critic · In review]
   4/5 running             │ ┌──────────────────────────────────────────┐
     ● Captain             │ │ Critic · Code reviewer                   │
       Manager · Working   │ │ ! Blocked · In review                    │
     ● Builder             │ └──────────────────────────────────────────┘
       Developer · Idle 6m │ Terminal   Changes   Notes   Role
     ! Critic              │
       Reviewer · In review│
     ○ QA                  │
       Developer · Free    │
     · Designer            │
       Developer · Stopped │
```

Match .top with 8px vertical and 14px horizontal padding, 10px gaps and 13px controls. Use --panel #15181e, --panel3 #222733 for selection, --line #2a303b borders, --text #e6e8ec, --muted #8b93a1, --good #4cc38a, --warn #e8b04b and --accent #6aa8ff. Keep 6px tree gutters and 8px row gaps.

## 6. QA acceptance checks

Use two disposable projects, controlled session output, a test Captain and a controllable server clock. Inspect state frames and Captain deliveries alongside the browser.

1. Seed the five Developer mockup agents. Confirm 1/1/1/1 in both views, stopped excluded, and identical labels on cards, tabs and tree rows. Check an empty project and no project.
2. Emit output on a doing task. Verify the halo, then silence for four seconds. Expect Idle <1m without user interaction, gradual dimming and Idle 6m after six minutes. Resume output and verify immediate reset.
3. Exercise permission, login, question, limit, queued, starting, error and review separately. Verify amber reason text, including with recent output. Confirm queued and failed launches can be blocked while offline. Check Retry remains available for launch errors.
4. Keep each block for 40 minutes. Expect no idle notice. Clear it and verify a fresh N-minute grace period. Test review alone and an older review alongside a new doing task.
5. With default N observe no idle alert before minute 5, then one each at 5, 10, 25 and 40. Repeat with N = 3 at 3, 6 and 21. Repeat scans, reconnect and open a second browser. Expect no duplicates.
6. Leave a ready agent unassigned. Verify the hollow ring and no notice until an unassigned todo appears in that project. Verify immediate free notice and repeats per §4. Assign the task or drain the backlog and verify reminders stop.
7. Exercise each filter with pointer and keyboard. Check pressed state, zero results, live membership changes, Show all, preserved terminal input and saved expansion. Switch projects and verify no filter or count leakage.
8. Verify null Captain copy, a qualifying check-in, minute progression and isolation by project. Confirm automated alerts and ordinary output do not advance the timestamp.
9. Enable reduced motion. Verify static marks, readable reasons without colour, visible keyboard focus and no repeated timer announcements. Narrow the window and confirm controls wrap.
10. Disconnect, reconnect and simulate clock skew. Verify frozen last-known data, then server-correct elapsed time and counts. Load a legacy snapshot without pulse fields and verify existing agent controls still work.
