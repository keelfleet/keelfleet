# Keelfleet UI overhaul

> History: written before this was built, and kept for its reasoning. The [README](../README.md) describes how Keelfleet works now.

Design proposal · 2af523405ba2 · Source audit of main 67f849f. No live session or browser measurements. The first screen should answer three questions in order. Which project am I in? What needs my decision? What is the team doing?

## 1. Fifteen findings

References below are under public/. Width and focus risks are inferred from source. Contrast uses WCAG relative luminance for opaque sRGB.

| # | Evidence | Impact and change |
|---|---|---|
| 1 | index.html:11–23,60–70 | Switching projects, finding an agent and adding a project are split across two regions. Put them in one persistent tree. |
| 2 | index.html:16–18,32–55,74–76 | The view switch names audiences but gives no preview. Explain “Simple · team and tasks” and “Developer · terminals and files” in the switch description. Keep the selected project visible in both. |
| 3 | app.js:191–195 | Routing and whole-team engine controls precede even the first urgent request. Move both to Project settings with current values and restart consequences. |
| 4 | app.js:136–139 | A 60-character cutoff can hide option scope. A negative-prefix test paints other options green. Wrap exact options and remove implied recommendations. |
| 5 | app.js:155–157 | Cancelling the optional reason prompt still posts a decline. Separate dismissal from an explicit decline. |
| 6 | app.js:69,416–420 | Tasks offers approval on every review while Inbox filters by stage. Show the waiting reviewer and route only human decisions to Inbox. |
| 7 | styles.css:47,65,79,110,115 | Small uppercase headings compete with 11px progress and metadata. Use sentence case and distinguish section titles by size. |
| 8 | styles.css:3,17 | The input edge #2a303b against #1b1f27 is about 1.25:1. On a similar panel the field is hard to locate. Use a dedicated 3:1 control edge. |
| 9 | styles.css:23,35,47,116 | 8, 10, 14 and 22px offsets mix form margins, gaps and heading spacing. Let each parent own its gaps on a 4px scale. |
| 10 | index.html:22–32,59, app.js:543–544 | Initial load hides both work areas. A failed fetch leaves the error in a header pill. Show a workspace loading message and recoverable failure panel. |
| 11 | app.js:35,195,495 | Empty Inbox can produce a blocking alert. Request errors also interrupt the entire workspace. Give zero results a stable destination and put failures by the action. |
| 12 | styles.css:9,35,55,77,113 | Hidden body overflow, a single header line, 290px card minimum and four 180px task columns put controls at risk on phones. Reflow the shell and stack task groups. |
| 13 | index.html:64–69, app.js:280 | Click handlers on plain list items leave project sections outside keyboard navigation. Use native buttons. |
| 14 | app.js:108,123,282, styles.css:108–112 | Terminal fit relies in part on 30ms delays. The activity panel can claim 180px even in short windows. Observe actual host size and collapse activity first. |
| 15 | styles.css:68, app.js:197,495,542 | Infinite pulses and forced smooth scroll lack a reduced-motion path. Rebuilding the team every ten seconds also interrupts focus and animation. Patch keyed cards and respect motion preferences. |

## 2. Design system

Keep Keelfleet's charcoal surfaces and blue actions. Reserve saturated fills for the next action and small signals. Use system fonts, flat adjacent surfaces and one shadow for overlays. Dark is the initial fallback. Follow the OS when no explicit Light or Dark preference exists. Apply the resolved theme to the document before first paint.

```css
:root {
  color-scheme: dark;
  --bg:#0f1115; --panel:#15181e; --panel2:#1b1f27; --panel3:#222733;
  --line:#343c49; --edge:#78869b; --text:#e6e8ec; --muted:#abb6c7;
  --accent:#82b7ff; --on-accent:#0b1220; --focus:#a9ceff;
  --good:#65d8a1; --warn:#f5c165; --bad:#ff9292; --violet:#c6afff;
  --shadow:0 12px 36px #0008;
  --sans:system-ui,sans-serif; --mono:ui-monospace,Menlo,monospace;
  --meta:.8125rem; --compact:.875rem; --body:1rem; --section:1.125rem; --title:1.5rem;
  --leading:1.5; --tight:1.25; --regular:400; --strong:600;
  --s1:4px; --s2:8px; --s3:12px; --s4:16px; --s5:20px; --s6:24px; --s7:28px; --s8:32px;
  --r-control:6px; --radius:10px; --r-dialog:14px; --pill:999px;
  --fast:120ms; --enter:180ms; --pulse:1400ms; --ease:cubic-bezier(.2,0,0,1);
}
:root[data-theme="light"] {
  color-scheme: light;
  --bg:#f4f6fa; --panel:#ffffff; --panel2:#eef2f8; --panel3:#e2eaf6;
  --line:#ccd5e1; --edge:#68778d; --text:#152237; --muted:#485971;
  --accent:#174fa9; --on-accent:#ffffff; --focus:#1348a1;
  --good:#10633f; --warn:#804900; --bad:#aa2334; --violet:#613ba2;
  --shadow:0 12px 36px #15223724;
}
@media (prefers-reduced-motion: reduce) {
  :root { --fast:0ms; --enter:0ms; --pulse:0ms; }
  .live-dot.working { animation:none; }
}
```

Use title/section at strong weight with tight leading, body for reading, compact for controls and Developer, meta for timestamps. Use tabular numerals for counts and mono only for literal output, paths and commands. Keep terminal colours on their own tested palette. Require 4.5:1 for all text including muted labels, 3:1 for meaningful outlines and indicators. Use line only for decoration. Give keyboard focus a 2px focus ring with 2px surface gap and scroll it clear of sticky bars. Preserve system outlines in forced colours. Hover changes surface one step in fast time. Fade overlays in once with enter and ease. Reduced motion also disables scripted smooth scrolling and idle fades.

| Component | Anatomy and behaviour |
|---|---|
| Button | 36px minimum height, 12px inline padding, compact strong. Primary uses on-accent over accent, secondary uses edge, destructive uses bad text and explicit verb. Icon buttons have names and 32px targets. Use 44px targets on coarse pointers. Keep width and announce busy during submission. |
| Card | Panel, line border, radius, 16px inset, 8px stack. Name and status first, task next, one action row last. No nested card shadows. |
| Badge / dot | Count in panel3 pill with 8px side padding. Pair 8px heartbeat with text. Working pulses, idle dims to muted with timer, blocked has amber reason, free is hollow, stopped grey. Keep launch error detail visible. |
| List row | 48px minimum, 12px inset, flexible summary and trailing age. Hover panel2, selected panel3 with inset accent rule and programmatic selection. Wrap actions below summary. |
| Tree row | Project disclosure, flexible name, running fraction, Needs you count. Agent indented 16px with role and pulse below name. Use two lines or grow for reasons. Keep focus and current markers independent. |
| Dialog | Native modal, labelled heading, max 520px or viewport minus 32px, 24px inset, scroll body, visible footer. Focus heading for consequential choices. Escape dismisses, restores opener and sends nothing. |
| Toast | One polite status region, bottom end above footer, 16px inset. Success fades after 5s, pauses on hover/focus. Never steal focus. Persistent inline errors carry Retry. |
| Empty state | Section heading, one sentence and one relevant action. Distinguish no data, filtered results and failed fetch. No invitation to create while loading. |

## 3. Workspace and decisions

### Shared shell

Use [project tree](design-project-tree.md) for selection, persistence and keyboard behaviour and [heartbeat](design-heartbeat.md) for state precedence and timing. Keep one header with project name, labelled view switch, Commands, Inbox count and connection. Place Project settings beside the project name. Pin the selected project's pulse below the header. Use a 240px independently scrolling sidebar below it and a minmax(0,1fr) workspace. Keep + Project pinned. Active project has a leading rule and current marker. Disclosure changes expansion only. Enter activates a row. Arrow keys traverse the tree without switching. Keep the current project expanded initially, then honour saved choices.

Use server pulse when available. Until then keep tree stage labels and omit unavailable aggregates. Busy maps to working. Idle, Blocked and Free follow server state. Stopped contributes to none. Running is a separate live count. Use edge grey for stopped to maintain contrast. A pressed count filters only selected-project children and Simple cards. Show all clears. Keep totals, recipients, tabs and Inbox unchanged. Clear on project change. Show “No Captain check-in yet” for null. Announce state transitions once, never ticks.

### Simple

Keep 1200px content cap, 20px top and 28px side inset. Needs you shows the oldest blocking request in full, then compact summaries and “See all N” after three. Opening Inbox expands the same section, focuses its heading and preserves drafts. A user-opened item stays open across updates. At zero, reduce to “Nothing needs you right now”. Follow with the team grid, task composer and recent activity. Show labelled task and recipient fields, including Unassigned. New task at the team heading jumps to the composer. No projects leads to Add project. No agents leads to Add teammate. Neither state should appear during loading.

```text
◆ Keelfleet   Atlas ▾                 [Simple] Developer    Commands   Inbox 2   Online
 Busy 1    Idle 1    Blocked 1    Free 0                   Captain checked in 2m ago
──────────────────────┬────────────────────────────────────────────────────────────
Projects   + Project  │ Needs you · 2                                      See all
▾ Atlas   3/3 running │ Permission · Builder                              3m ago
  Needs you 2         │ Run npm test in Atlas?
  ● Captain           │ [1. Yes, once]  [2. No]                [Dismiss prompt]
    Manager · Working │ Question · QA · Which browser should I test?             ›
  ◆ Builder           │
    Dev · Permission  │ Your team                         New task   + Add teammate
  ● QA                │ ┌────────────────────────┐  ┌────────────────────────────┐
    Tester · Idle 6m  │ │ ● Captain   Working    │  │ ◆ Builder    Permission    │
▸ Docs    0/2 running │ │ Planning release       │  │ Run regression suite      │
                      │ │ [Message]              │  │ [View request]            │
                      │ └────────────────────────┘  └────────────────────────────┘
                      │ ● QA · Idle 6m · Browser coverage            [Message]
                      │ Task [Describe work…]    Recipient [QA ▾]       [Send]
                      │ Recent activity
```

### Developer

Keep the same shell and project-scoped shortcuts below the tree. Start with “Open an agent” and buttons for Tasks and Inbox. Opening an agent selects one tab per ID. Keep the terminal mounted across updates. Above it show an agent summary, active task and reason with a deep link to an actionable request. Keep frequent actions visible. Move engine changes and removal into labelled More. Separate direct terminal typing from the labelled message form. Include the target name and disable sending while detached. Keep drafts per agent in memory.

```text
◆ Keelfleet   Atlas ▾                Simple [Developer]    Commands   Inbox 2   Online
 Busy 1    Idle 1    Blocked 1    Free 0                 Captain checked in 2m ago
──────────────────────┬──────────────────────────────────────────────────────────
Projects   + Project  │ [◆ Builder ×]    Tasks ×    Inbox 2 ×
▾ Atlas   3/3 running │ Builder · Developer   ◆ Permission         [View request]
  Needs you 2         │ Run regression suite                             [More]
  ● Captain           │ [Terminal]   Changes 2   Notes   Role
  ◆ Builder           │ ────────────────────────────────────────────────────────
  ● QA                │ $ npm test
▸ Docs    0/2 running │ Waiting for permission
                      │
Atlas     + New agent │
Tasks                 │ Message Builder [                                  ] Send
Inbox 2               │ ▸ Activity
Shared memory         │ Atlas · git repo                           3/3 running
Lessons and playbooks │
```

Tree role lines abbreviated here. Use tablist with roving focus, arrows, Home/End and Enter to select, Delete to close a closable tab and focus the adjacent survivor. Scope shortcuts to their controls. Never intercept terminal keys for approvals. Observe the visible terminal host, coalesce fits per animation frame and resize only for changed dimensions. Do not reattach on a pulse tick.

Below 760px the tree becomes a Projects drawer with focus return. Stack header controls in reading order, wrap pulse into two pairs and put check-in on its own line. At 320px use 12px gutters, one card per row, stacked form fields and task groups. Keep tab overflow local. Wrap literal commands anywhere without changing copied text. When height is under 600px collapse activity by default and allow workspace scrolling so controls remain reachable. Give the terminal at least 12 lines with local scroll. At 200% zoom use available CSS width for the same rules.

### One Inbox for human decisions

Reuse one project-scoped list and action renderer for Simple and the Developer Inbox tab. Filter by project before grouping. Count human prompts by key and route, open merges, questions, human or legacy unstaged reviews, pending lessons, launch errors and live limits as in app.js:60–71. Keep Captain-routed prompts and internal review stages out. Show who owns those blocks on the agent. Split into “Waiting on you” (permission, login, question, error, limit) and “Ready for review” (task, merge, lesson). Oldest first within each, missing timestamps last, stable ID tie-break. Never move focus when new work arrives.

1. Show project, request type, affected names, age and full server-provided question before actions. Show exact command only if supplied. Treat all content as text. Render full numbered options in source order. No default approval or blanket allow. Label the explicit deny escape action “Dismiss prompt” with help “Sends Esc to the agent”. Keyboard Escape only closes local UI.
2. For a group, say “One answer applies to all matching requests in Atlas” and list every current agent. Send one representative ID and original option number. If membership or options change before selection, refresh and require a fresh choice. The server resolves live membership at submit (server.js:383–397,767–774). Report the returned applied count. Exact frozen membership would require a server change. Never offer per-agent selection for this endpoint.
3. Login shows sign-in instructions and the relevant agent link. Never collect credentials. Errors show hint and Retry. Limits show available recovery information. Questions keep a labelled answer field. Reviews show summary, prior approvals and changes when available. Approve task and Send back are separate from Merge. Lessons expose editable text and scope before approval.
4. For merge show source, destination and changes when known. Confirm the destination before posting. Decline opens an optional note with explicit “Decline merge” and “Cancel”. Cancel, backdrop and Escape send nothing. No approval on dialog open or generic Enter.
5. Lock only the submitted decision across both views. Reconcile response and snapshot in either order. On success focus the next summary if focus was inside the removed row, otherwise preserve focus. At zero focus the heading. On stale 404 refresh and say “Already handled”. On uncertain transport failure refresh before offering retry. Never replay a decision automatically.
6. Initial wait uses a polite “Loading projects…”. On initial failure show Retry or instructions to reopen Keelfleet's printed link for bad token. On disconnect retain the last snapshot with “Reconnecting · actions paused”. Resume writes only after fresh state. Keep drafts by project, kind and ID in memory. Discard on resolution. Ignore late results for other projects.

## 4. Ranked release slices

Land after the shared project tree. Designer owns public/* and Builder owns server fields. Each row can ship behind the existing entry points. Run checks on disposable data in both views. Keep tree and heartbeat work on their owners' branches until integrated.

| Rank | Change | Browser acceptance |
|---|---|---|
| 1 | Correct decision labels and cancellation | Use two options identical through character 60. Both endings remain visible. Cancel a decline by button and Escape and verify zero requests. Explicit decline posts once. |
| 2 | Token stylesheet, component styles and focus pass | Toggle light/dark and tab through forms. Check 4.5:1 text and 3:1 edges on every surface, visible rings and static reduced-motion dots. |
| 3 | Extract native ES module store and keyed Inbox rows with shared decision submission | Double-click a grouped permission. Observe one POST and the applied count. Simulate 404 and lost response. No silent retry or lost unrelated answer. |
| 4 | Inbox hierarchy and routing | Seed two grouped human prompts, one Captain prompt, one internal review and one human review. Expect two decisions everywhere. Tasks links only the human decision. Settings remain reachable. |
| 5 | Connection and empty states | Delay first load, fail it, retry, disconnect and restore. No false empty project or stale submit. Empty Inbox opens without alert. |
| 6 | Shared shell after tree integration | At 320, 760 and 1280px and 200% zoom switch projects and views by keyboard. Drawer restores focus. No page-level horizontal clipping. |
| 7 | Simple cards and composer | Focus Message through two refreshes. Enter a draft, select an agent and clear a filter. Draft and recipient survive. No-agent project offers Add teammate. |
| 8 | Developer tabs and terminal sizing | Open two agents. Resize, collapse activity and switch tabs. Last column and input remain reachable. Terminal receives typed keys exactly once. |
| 9 | Pulse integration after watchdog contract | Compare legacy and pulse snapshots. Toggle Blocked, resolve last match and clear. Totals and Inbox stay intact, active terminal survives, timers remain silent to screen readers. |
