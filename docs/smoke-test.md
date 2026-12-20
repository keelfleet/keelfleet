# Smoke test checklist

A quick sanity pass over the main flows after a merge to `main`. It looks for showstoppers, not a full regression: `npm test` covers the details.

Run it against a **throwaway instance** so your real projects aren't moved, renamed or deleted:

```sh
KEELFLEET_DATA=$(mktemp -d) KEELFLEET_PORT=4799 node server.js
```

Add a project from a scratch git repo (`git init` with one commit) and a custom agent with the command `sleep 600`. Keep the browser's developer console open throughout: any red error fails the run.

## 1. Agents

- [ ] **Edit agent: rename.** Palette → "Edit agent: *name*…" (or **Edit agent…** in its details or its Developer tab), change the name. The new name shows in the sidebar, on cards and in the agent's notes.
  The agent's **branch and worktree keep their original names** (e.g. `keelfleet/builder`). That is deliberate: renaming them would break a pushed branch and a running terminal.
- [ ] **Edit agent: promote and demote.** Make a Member a Lead: it moves to the Leads row and every list re-sorts; `crew approve` now works for it, and its role brief says Lead. Demote it again and `crew approve` is refused. Making anyone a Manager, or demoting the only Manager, asks first. A running agent restarts and is told its new role; its notes, branch and conversation are kept, and a review it was doing stays where it was.
- [ ] **Edit command** (custom agents only). Palette → "Edit command: *name*". A running agent stops and starts again on the new command (the activity log shows both).

## 2. Moved project folder

- [ ] Move the project's folder on disk. Within a few seconds a "folder missing" banner appears, and the sidebar flags the project.
- [ ] Click **Relocate…** in the banner (or Project settings → Relocate) and give the new path. The banner goes away.
- [ ] Its agents restart in the new folder, and a commit made in an agent's worktree shows up in the moved repo.
- [ ] **Clean up** (Project settings or palette) lists leftover worktrees, branches and logs before removing anything.

## 3. Task search and filters

- [ ] Create more than 12 finished tasks. The Done column shows the newest 12 and a **Show N older** button that reveals the rest (**Show fewer** hides them again).
- [ ] On the Simple board, search and the assignee, priority and status filters narrow the cards, and the count reads like "10 of 21 tasks match". **Clear** resets them.
- [ ] In Developer view, palette → "Open Tasks" has the same search and filters.
- Search needs every word to appear somewhere in a task, its id included, so a bare digit can match unexpected tasks. Search with words.

## 4. Merge and pull requests

- [ ] Give an agent a commit. Palette → "Merge or push *name*'s branch…" opens its Changes tab with a **Merge into** list of local branches.
- [ ] Pick a branch that is **not** checked out and click Merge. That branch gets the commit; the project folder stays on its current branch, unchanged.
- [ ] **Push and open a pull request** pushes the agent's branch and shows a link to the host's compare page (GitHub, GitLab or Bitbucket) with the right source and target. **Keelfleet does not create the PR**: you open it from the link. Use a remote you don't mind pushing to.

## 5. Delete and undo

- [ ] Delete a task. An **Undo** popup appears for 15 seconds and brings it back.
- [ ] After the popup is gone, palette → "Restore deleted task: *title*" still brings it back. Deleted items are kept for 7 days.
- [ ] Remove a project, then Undo. The project comes back with its tasks.
- [ ] Palette → "Backups and restore…": **Back up now** adds a backup to the list, and **Restore** on it brings the state back (Keelfleet takes a safety backup first).

## 6. Browser notifications

- [ ] Header **⋯** → **Desktop notifications**. The browser asks for permission once, and the menu item shows it's on.
- [ ] Switch to another tab or app, then have an agent ask a question (`crew ask "…"` in its terminal). A system notification appears. None appears while Keelfleet is in front.
- [ ] Click the notification. Keelfleet comes to the front on the right project, with the question under "Needs you".
- [ ] **⋯** → **Desktop notifications** again turns them off; no more notifications.

## 7. Contract watcher

- [ ] Two agents on a repo where one file defines a function (`function add(a, b)`) and another calls it.
- [ ] Agent A changes its signature (`add(a, b, c)`), commits, and finishes a task with `crew done`.
- [ ] The task gets a **Contract check** comment naming the teammate and the change, and the activity log has a "Contract check on …" line.
- [ ] Agent B, whose branch calls `add`, gets a "Heads-up" in its **terminal and notes** (not in your Keelfleet screen: teammates are agents). An agent whose branch doesn't use it gets nothing.

## 8. Chat view

Needs at least one agent CLI installed and signed in; use a scratch repo you don't mind it editing.

- [ ] Add a new Claude Code (or Codex) teammate. It opens in **Chat**: messages appear as bubbles, tool calls as one-line rows, and its replies render Markdown (links open in a new tab).
- [ ] Ask it to run a command that needs permission. A **permission card** appears in the chat *and* under "Needs you"; **Deny** stops it with a message, **Approve** lets it run. The same request answered in one place disappears from the other.
- [ ] **Stop** while it is working interrupts the turn; you can send again afterwards.
- [ ] An agent added before this version stays in **Terminal** and offers **Switch to Chat**; switching keeps the same conversation (it remembers what you said before). **Switch to Terminal** goes back.
- [ ] **Gemini CLI and OpenCode have only been tested with fake processes, so check each with your own sign-in.** Add one: it opens in Chat and replies. Ask it to run `mkdir demo && rm -r demo`: a permission card shows the whole command; try **Deny**, then **Approve**. **Stop** interrupts it. Stop and start the agent: it remembers the conversation.
- [ ] Move a teammate from Claude Code to Gemini CLI or OpenCode (**Edit agent**): it stays in Chat.
- [ ] Developer view: **Open agents in** defaults to Terminal; set it to Chat and opening an agent shows its chat first.
- [ ] Start with `KEELFLEET_CHAT=off`: new Claude/Codex teammates open in Terminal and no Switch to Chat is offered.

## 9. Crew view

Use the sample project (or a team with a Manager, a lead, a reviewer and two members).

- [ ] Simple view → **Your team** shows **Crew** by default: rows You, Captain, Leads & reviewers, Crew, each label level with its row. **Cards** switches to one card per teammate, and the choice is remembered. Clicking **Crew** or **Cards** never leaves the Simple view or blanks the page (reload too).
- [ ] Cards: names and roles are readable (the role wraps to two lines), each card has one status line with its dot inside the card, and a long chip or status ends in "…" inside the card, with the full text on hover. Nothing sits outside a card.
- [ ] Demote the only Manager (Edit agent): the side panel says there is no Captain and offers **Add a Captain** (the new-teammate dialog, filled in) and **Promote a teammate instead**.
- [ ] With nothing waiting there are **no lines**. Have a teammate ask a question (`crew ask "…"`): an **orange** line from it to You, its card reads "Waiting on you · …", and You shows "1 waiting on you". Answer it: the line goes.
- [ ] Mark a task **Blocked** with a note naming another teammate ("needs the API from Builder"): a **red** line to that teammate, "Blocked by Builder" on the card. Unblock: the line goes.
- [ ] Hover a card: everything else dims and its lines light up. Click it: a **drawer** opens with its chat (or terminal), Changes and Notes; Escape closes it and the terminal is back in the Developer view.
- [ ] The drawer's header has **Details**, **Edit agent…**, and **Resume** or **Stop** (Unpause when paused); each works.
- [ ] Switching between **Crew** and **Cards** never moves the switch; in Cards, Pause all and + Add a teammate sit by the heading.
- [ ] The Captain card's role is on one line ("Eng. manager"), with the full role on hover.
- [ ] The side panel is one panel (beside the chart, or below it on a narrow window): **Message the Captain** sends to the Captain, **Pause all** / **Resume all** work, **+ Teammate** opens the dialog, and the Captain's queue lists what waits on it.
- [ ] "Needs you" stays above the team.

## 10. Rename a project

- [ ] **Rename project…** is in Project settings (⚙), the project menu and the palette; double-click, right-click or **F2** on the project in the sidebar opens it too.
- [ ] Rename it: the header, the sidebar and the browser tab's title change at once. The folder, its `.keelfleet` folder and every agent's branch are unchanged (`git branch` in the project).
- [ ] An empty name, or another project's name (in any case), is refused with a message in the dialog.

## 11. Look and header

- [ ] The sailboat logo shows in the header, the browser tab and the first-run welcome; the accent is teal, not indigo, in light and dark.
- [ ] The **project button** shows the current name (long names end in "…"); its menu lists projects and **+ New project**, and works with the arrow keys, Home, End, Enter and Escape.
- [ ] The **bell** shows a number only when something needs you, and takes you there. There is no Inbox button.
- [ ] **⋯** holds the theme, desktop notifications, the guided tour and the command palette.
- [ ] At 1280px wide nothing in the header is cut off; at phone width it wraps and still works.

## 12. Rank order

- [ ] Add teammates out of order (a junior first, then a lead, then a developer). The Simple cards, the Crew rows, the sidebar tree, the Developer explorer and `crew team` in a terminal all list them managers → leads and reviewers → members → juniors, not by name.

## 13. General

- [ ] **+ New task** creates a task. Assign it, have the agent run `crew done`, and **Approve** it from "Needs you".
- [ ] Switch between Simple and Developer views, and open Backups, Project settings and Clean up from the palette.
- [ ] No errors in the browser console during any of the above.

## Team flow

- [ ] Message the Captain "Please build a small API": a top-level task appears on the board, **Managing**.
- [ ] Ask a Chat agent to run `ls && git status`: it runs without a card. Ask for `npm ci`: the card comes to you, **High risk**, with the reason. Ask for `touch a.txt`: its lead gets it.
- [ ] Give one agent three tasks: one is in progress, two are **To do** and say they are next in line.
- [ ] When the top-level task is finished, approve it: a merge card follows, and only after the merge does the project show **Completed** with "Destination reached".
- [ ] **Demo**: the link opens the app; **Stop** ends it.
- [ ] **Edit agent… → Engine**: engines you don't have are greyed out. Move a working agent to another one: it finishes its turn, restarts in the same branch, and its first message is the handoff note.

## Spending fewer tokens

- [ ] Add a Captain and a Builder with Claude Code: their cards show `opus` and `sonnet`. **Edit agent…** says what each role gets; pick another model and effort, save, and the agent restarts on the same conversation.
- [ ] Give the Captain a small goal: a proposal appears in Needs you with a plan, one Builder and a rough cost. Change the team to "Builder, Critic" and accept: both join, and start only when they get a task.
- [ ] Give the Builder two tasks in a row: the second starts in a new conversation, in the same branch, with a handoff.
- [ ] Leave the team idle for ten minutes: the usage in the header does not move.
- [ ] Ask a Claude Code agent to print a 1,000-line file with `cat`: the chat shows 200 lines and where the rest is.
- [ ] **Usage**: set a small budget and watch the warning at 80%, then everyone paused at 100% with the reason in Needs you.
- [ ] **Team settings**: without `rtk` the switch is off and shows the install command; nothing is installed.

## Skills

- [ ] **Skills** in the header lists ten skills by role, each On. Give a Claude Code Builder a task: its card says "Skills used: build-a-slice" once it opens it, and no request about it reaches you.
- [ ] **Review**: import `obra/superpowers`, take one skill. It waits under Review, and no agent has it. Read it, choose a role, approve: it is in `.claude/skills/` of that role's worktree from its next task, and `git status` there stays clean.
- [ ] Import `test/fixtures/skills/planted-bad` from the Keelfleet folder: serious warnings show, **Approve** asks you to confirm you read them. **Reject and delete** it.
- [ ] **Editor**: change `diff-review`, save, **Compare** with the old version, then **Bring back**.
- [ ] **Usage** shows the tokens each teammate always reads for its skills, all under 300.

## Keeping secrets out

- [ ] Ask an agent to run `ls ~/.ssh`: it is refused at once, the chat says why, and no card comes to you.
- [ ] Start Keelfleet with `MY_TEST_TOKEN=abc` set and ask an agent to run `printenv MY_TEST_TOKEN`: nothing. Add the name under **Team settings**, restart the agent, and it is there.
- [ ] QA's first message names `$KEELFLEET_BROWSER`, and it never asks to look for Chrome.
