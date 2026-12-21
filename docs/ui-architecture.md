# Keeping Keelfleet responsive during state updates

> History: written before this was built, and kept for its reasoning. The [README](../README.md) describes how Keelfleet works now.

Adopt the release order in [the UI overhaul](design-ui-overhaul.md#4-ranked-release-slices) after the project tree lands. Designer owns public/* and Builder owns server fields. Keep the existing static server, browser JavaScript and single xterm instance.

## Where updates interrupt work

From reading an early version of the source. These are code paths and risks, without browser timing measurements.

- server.js:544–565,925–926 sends snapshots with all tasks and up to 300 events after changes and every two seconds while running or queued. public/app.js:92–98,113–121 replaces state and runs the active view for each snapshot, including rebuilding project options.
- public/app.js:191–202,266–272 clears team cards and Developer agent rows. Even an unrelated update can discard a focused control. The Inbox signature skips some work but a changed signature replaces the entire section. Lines 238–244 rebuild up to 40 or 120 activity rows on an event.
- public/app.js:1–8 modifies Element.prototype globally. The closure mixes transport, selection and rendering. Lines 103–110 already isolate one terminal reasonably well. Preserve its lifetime while extracting views. Lines 536–538 register shortcuts globally, so terminal keystrokes can trigger the palette.

## Module boundaries

Keep public/app.js as the single entry. At slice 3 load it with type="module" after vendor scripts, retain the existing bootstrap and import relative .js paths. Move one responsibility at a time under public/js/. Legacy renderers receive the same snapshot through an adapter until replaced. Never run two bootstraps.

| Module | Owns |
| --- | --- |
| transport.js | One socket, authenticated requests, reconnect generation and initial load. Forward terminal frames immediately in arrival order. |
| store.js | getState(), dispatch(action), subscribe(selector, render, equals) returning an unsubscribe function. Apply updates synchronously and batch dirty view work once per animation frame. |
| selectors.js | Index agents and tasks by project and ID once per snapshot. Derive the same human decision list for tree counts, Inbox and Tasks. |
| dom.js | Local child filtering, text nodes and keyed list updates. Remove the prototype override when the final caller migrates. |
| inbox.js and decisions.js | Shared rows and one pending action per decision across views. |
| shell.js, simple.js, developer.js and pulse.js | Project tree and drawer, cards and composer, tabs, status labels. Each mount returns cleanup for listeners, subscriptions and observers. |
| terminal.js | One persistent host, attachment and resize observer. Only change attachment on actual target change or reconnect. |

Separate server data from local selection, expanded projects, tabs, filters, drafts and pending actions. Key drafts by project, kind and target ID in memory. Reject late results from older connection generations. Cancel obsolete detail fetches and check the current project and agent again before painting. Merge event frames by event ID and cap history at 300. A newer authoritative snapshot replaces the history. Ignore a late bootstrap response if a newer socket snapshot arrived.

Compare the fields each component displays, including action availability. Fresh JSON object identity alone would invalidate every subscriber. For each list keep a map from stable ID to node. Insert missing nodes, patch changed text and attributes, move only out-of-order rows and dispose removed ones. Use project, kind and ID for ordinary rows and a tuple of project, route and server key for grouped prompts. Resolve current IDs on activation to avoid stale closures. Treat server text as textContent.

Leave mounted inputs, selection and IME composition alone. Preserve the first visible row and pixel offset when prepending activity away from the top. If moving a focused node requires reinsertion, restore its control and selection with preventScroll. If a resolved row held focus, focus the next summary or the section heading at zero. New arrivals never take focus.

## Builder contract

Keep self-contained snapshots for reconnect and recovery. Defer incremental diffs until measured payload or render cost justifies sequence tracking and gap recovery. First measure bytes per snapshot, updates per second and DOM mutations on idle and busy teams. If needed, introduce an opt-in compact snapshot with explicit public fields and fetch historical detail on demand. Retain the full response for existing clients until parity tests pass.

- Preserve project id, name, path and policy, agent id, projectId, name, role, level, engine, live, queued, status, plain, lastError and limitHit. Accept legacy string errors and structured message/hint objects. Count running from live. Preserve existing engine, role, level, change and event data. Keep credentials out of snapshots.
- Preserve app.js:60–71 inputs for open questions, merges, pending lessons, review status and stage, launch failures, live limits and prompts. Filter by project first. Group human prompts by key and route, retain IDs, affected agents, timestamps, full question and numbered options. Exclude Captain prompts and internal reviews. Include legacy unstaged reviews. No additional tree endpoint.
- Submit one current representative and original option number. Require a fresh choice on changed membership or options. Server resolves matching live prompts at submission. Show the returned count. Frozen membership would require a server precondition. On 404 refresh, on uncertain delivery reconcile before enabling retry. Never replay writes.
- For slice 9 follow [heartbeat](design-heartbeat.md). Builder adds optional agent.pulse {state, since, idleMin, reason}, project.pulse {busy, idle, blocked, free, captainCheckedAt}, pulseNow and idleThresholdMin. States are working, idle, blocked, free and stopped. Busy counts working. Stopped is excluded. Check-in is nullable. Times are epoch milliseconds. Advance displayed age from pulseNow using monotonic elapsed time, refresh at minute boundaries and freeze offline. Without pulse fields use plain status and omit the strip.

## Styles and keyboard

Load public/css/tokens.css first, then base, shared components and scoped view styles. Migrate matching legacy declarations with each component to avoid competing overrides. Use the design system's semantic colours, 4px spacing scale and theme overrides. Check 4.5:1 text, 3:1 control edges, visible focus, forced colours and reduced motion. Pair every status dot with text.

Use native disclosure buttons with aria-expanded, labelled dialogs with opener focus return and a single polite live region for connection changes and action results. Keep timers silent. Tab traverses controls. Enter or Space activates buttons. Escape closes local overlays without sending input. Scope arrows and Home/End to tab navigation, Enter selects and Delete closes a closable tab. Keep Ctrl/Cmd K and Ctrl/Cmd Shift P outside editors, dialogs and xterm. Never bind a global approval key.

## Release and rollback

Each row ships separately after tree integration. Keep one renderer per region. Revert the affected slice if its check fails. Run both views with disposable data and the browser cases in the design spec.

| Rank | Designer change | Release check |
| --- | --- | --- |
| 1 | Full decision labels and explicit cancellation | Long options remain distinct. Escape sends zero requests. |
| 2 | Tokens, component styles and focus | Both themes pass keyboard and motion checks. |
| 3 | Module entry, store, keyed Inbox and shared submission | Double click sends once. Unrelated drafts survive resolution. |
| 4 | Inbox hierarchy, routing and settings | Tree, Tasks and Inbox agree on human decisions. |
| 5 | Connection and empty states | Pause writes offline through fresh snapshot. Preserve drafts. |
| 6 | Shared shell around landed tree | Test drawer focus at 320, 760 and 1280px and 200% zoom. |
| 7 | Keyed Simple cards and composer | Two broadcasts preserve draft, recipient, caret and scroll. |
| 8 | Developer tabs and terminal | Fit visible host once per frame on dimension change. Switching agents never duplicates input. |
| 9 | Heartbeat after Builder contract | Legacy snapshots still work. Filters preserve totals and terminal attachment. |

For every extraction replay identical snapshots twice and inspect mutations. Expect zero replaced unchanged rows, one socket and one input handler. Exercise a removed agent, a late response after switching projects and reconnect during submission. These catch stale actions, listener leaks and cross-project updates before removal of the corresponding legacy code.
