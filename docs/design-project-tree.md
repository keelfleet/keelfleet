# Project tree for Keelfleet v0.3

> History: written before this was built, and kept for its reasoning. The [README](../README.md) describes how Keelfleet works now.

Design for d346797752bf against main at 10dda7e. Vanilla JS and CSS, no build step. All row data is available in the current snapshot.

## 1. One sidebar for both views

Move the explorer outside #dev into a shared workspace below .top. Remove #project-select and move #btn-add-project into the Projects heading. Replace #d-agents with one tree in server order. Keep the header view switch, palette, current-project Inbox and connection indicator.

- **Simple** keeps Needs you, Your team, task entry and activity in a separately scrolling main column. Keep its 1200px content cap and 20px/28px top/side padding.
- **Developer** keeps the editor, tabs, lower panel and status bar to the right. Below the tree, show the current project name, #d-add-agent labelled “New agent”, and #d-sections (Tasks, Inbox, Shared memory, Lessons and playbooks). Hide these controls in Simple. Remove the old inner explorer column and refit the terminal after layout changes.

Use a 240px sidebar and a flexible main column with zero minimum width. Below 760px, put the same sidebar in a dismissible drawer opened by a Projects button in the header. Escape returns focus to the opener. Close after activation, keep open for expansion.

## 2. Project rows and attention

Line one shows a disclosure chevron and project name. Line two shows “3/6 running” and, only for a positive count, a hot badge “⚑ 2 need you” (singular “1 needs you”). Count live sessions over all agents in the project, including stopped agents in the denominator. Keep counts visible when collapsed. Highlight the current project with an accent edge.

Use the same Inbox rules everywhere. Give inboxItems a project ID parameter defaulting to the current ID and count its results per project without changing selection. Include open questions, human reviews, pending lessons and human permission/login groups. Retain existing open merges, launch errors and live usage limits so the selected badge agrees with Inbox. Exclude Captain prompts and internal reviews. Count each prompt group once per project. The badge is informational. Activate the row to inspect Needs you or use Inbox.

## 3. Agent rows

Indent children 16px. Align an 8px dot with the name and put the muted role underneath. Use plain.stage even when output is recent. Show the status word alongside the role and expose plain.text as additional detail on hover and focus.

| Stage | Dot and label |
| --- | --- |
| working | Pulsing --good, Working |
| idle | Solid --warn, Idle |
| blocked | --warn, Blocked |
| error | --bad, Error |
| stopped | #4b5260, Stopped |
| queued / review | --warn, Starting / In review |

Disable pulse for reduced motion. For unknown or missing stage use live and working to derive Working, Idle or Stopped. Never infer a human request from the dot alone.

## 4. Expansion and refresh

Store an ID-to-boolean map in localStorage under keelfleet-tree-expanded-v1, shared by both views. Resolve keelfleet-project as renderAll does, falling back to the first valid project. Absent a saved choice, expand the current project and collapse others. Respect an explicit collapse on reload. The chevron toggles only expansion. Activating a project or child expands its parent project and saves that choice. Leave other branches alone.

Treat invalid storage as empty and use in-memory choices if writes fail. Drop stale IDs after a full snapshot. Update rows by stable IDs from renderAll on initial load and WebSocket state events. Preserve scroll, focus and expansion through updates. Refresh active styling on tab changes too. Never rebuild terminals or move focus for a count change.

## 5. Add a project

Keep “+ Project” pinned alongside Projects, outside the tree's arrow-key sequence. Call openProjectDlg() for #dlg-project from this button, the empty state and the palette. Cancel restores focus. On failure retain the dialog and its inline error. On success select and expand the returned ID once present in state. Handle either order of POST response and state broadcast by retaining the pending ID until both arrive.

## 6. Selection and destinations

Replace the dropdown handler and palette's synthetic onchange with a shared selectProject(id). Verify the ID, persist keelfleet-project and expand the branch. Only on a project change clear tabs, activeTab, needsSig and inboxSig, detach the old terminal view and clear project-specific form targets. Render the new scope before opening a destination. Ignore late responses belonging to the previous project. Palette “Switch project” follows the same path.

On child activation verify the agent still belongs to that project. Select its project, then

- **Developer** calls openTab({ kind: 'agent', id }) to open or reuse the agent tab. Keep other same-project tabs.
- **Simple** stays in Simple. Give each .mate a stable agent ID and tabindex="-1". Scroll the matching card into view, focus it and highlight it with the accent outline. Respect reduced motion. Preserve that focus across the ten-second Simple refresh without scrolling again.

If the target vanished, keep a valid project selected and focus its row. Never substitute another agent by name.

## 7. Keyboard and screen readers

Use a labelled nav with a role="tree" named Projects. Each project is a treeitem containing a labelled row and a role="group" of child treeitems. Apply aria-expanded only to parents with children. Hide collapsed groups from layout and accessibility. Set aria-current="true" on the current project. Use aria-selected for the selected agent, clearing it when a non-agent destination opens. Label each item from its own text, including counts or role and status. Hide decorative glyphs from assistive technology.

Tab enters at one roving tabindex="0" item, initially the current project. Other items use -1. Up/Down move among visible rows without switching. Right expands or moves to the first child. Left collapses or moves to the parent. Home/End reach the first/last visible row. Enter activates the focused row. Tab exits normally. Handle keys only in the tree. Keep a visible 2px --accent focus outline distinct from selection. Before hiding a focused child move focus to the parent. On removal fall back to the nearest surviving parent or + Project. Avoid announcing the entire tree on live updates.

## 8. Edge cases

- **No projects** — retain #empty and both add entry points. Omit the empty tree and disable project actions.
- **One project** — keep the sidebar, initially expanded, with counts and + Project.
- **Ten or more** — scroll the list independently between the pinned heading and Developer shortcuts. Bring keyboard focus into view. Preserve order during updates.
- **Long or duplicate names** — ellipsize only names and roles, reserve space for counts and status, expose full text on hover and focus. Use IDs for all actions.
- **Zero agents** — show “0/0 running” and “No agents” with no chevron. Keep project selection and attention counts functional. Offer the existing add-teammate or new-agent control after selection.

## 9. Sidebar mockup

Shared tree shown with Keelfleet current and Builder selected. The final block appears only in Developer.

```text
 PROJECTS               + Project
 ▾ Keelfleet
   3/6 running     ⚑ 2 need you
     ● Builder
       Developer · Working
     ● Critic
       Code reviewer · Blocked
     ● Captain
       Manager · Idle
     ○ QA
       Developer · Stopped
     ○ Architect
       Tech lead · Stopped
     ! Designer
       Developer · Error
 ▸ Atlas
   1/2 running     ⚑ 1 needs you
   Sandbox
   0/0 running       No agents
 ───────────────────────────────
 KEELFLEET                   + New agent
   Tasks
   Inbox
   Shared memory
   Lessons and playbooks
```

Use --panel (#15181e), --line divider, --text names, --muted metadata, --panel2 hover and --panel3 selection. Reuse .ex-head (11px, 14px left), 13px explorer type, 6px tree gutters, 5px vertical and 8px horizontal row padding, 8px gaps and 6px corners. Style the row wrapper separately from the nested group. The mockup's ! represents the red error dot.

## 10. Exact /api/state inputs

Each path is relative to the snapshot root, also received as msg.state. Match every projectId to projects[].id before counting. Missing optional prompts or merges arrays count as empty.

| Row or contribution | Fields | Rule |
| --- | --- | --- |
| Project | projects[].id, projects[].name | Stable key and display name |
| Membership and running | agents[].projectId, agents[].live | Count all matches and the live subset |
| Agent | agents[].id, agents[].projectId, agents[].name, agents[].roleLabel | Destination, parent, name and role |
| Agent status | agents[].plain.stage, agents[].plain.text, agents[].live, agents[].working | Stage and detail, fallback per §3 |
| Questions | questions[].projectId, questions[].status | One per open |
| Reviews | tasks[].projectId, tasks[].status, tasks[].stage | review with human or falsy stage |
| Lessons | lessons[].projectId, lessons[].status | One per pending |
| Permission and login | prompts[].projectId, prompts[].key, prompts[].routedTo | Snapshot contains only open prompts. Exclude captain, count distinct (key, routedTo) pairs |
| Merge approvals | merges[].projectId, merges[].status | One per open |
| Launch errors | agents[].projectId, agents[].status | One per error |
| Usage limits | agents[].projectId, agents[].limitHit, agents[].live | One per truthy limitHit on a live agent |

No item timestamps or inbox card IDs are required for row counts. Expansion, current project, view and focus are client state.

## 11. Browser acceptance checks

Use disposable projects and a test snapshot or live test agents. Compare the rendered counts with the browser Network panel's state response and subsequent state frames.

1. Start empty. Confirm the empty message and + Project. Cancel once, try an invalid folder, then add a valid folder. Verify selection without reloading and 0/0 running.
2. Add a teammate. Verify the single project can expand and the name, role and status appear in both views. Confirm there is no project dropdown or duplicate agent list.
3. Add another project. Start and stop agents in both. Check live totals even on the collapsed branch. Verify each stage in §3 including a blocked agent with recent output.
4. In one project supply one open question, human review, pending lesson, two identical human permission prompts and a separate login request. Expect five needs with no other items. Add a Captain prompt and lead/manager reviews. Expect no change.
5. Repeat a permission key in the other project. Expect a separate count there. Resolve the first project's items and confirm the badge disappears at zero. Check merge, error and live limit contributions against Inbox.
6. Toggle chevrons without changing project. Reload and switch views. Check saved choices, then clear the expansion key and reload to check the current-project default.
7. In Developer activate a different project's child. Verify the correct terminal, scoped shortcuts and Inbox. Activate twice and check for one tab. Use palette Switch project and verify old tabs disappear.
8. In Simple activate a distant child in another project. Verify the correct card gets focus, the task recipient list changes and the card stays focused after ten seconds.
9. Navigate with Tab, arrows, Home, End and Enter. Inspect tree, group, treeitem, expanded states and accessible names in the accessibility panel. Confirm collapsed children are skipped and terminal arrows still work.
10. With ten or more projects, duplicate names and long roles, scroll midway. Trigger a state update. Verify focus, scroll position, counts and full names remain usable. Remove a focused agent and check focus recovery.
11. Narrow below 760px. Open and dismiss the drawer with Escape, then select an agent. Verify the destination is visible and the terminal fits. Enable reduced motion and confirm no pulse or animated scroll.
