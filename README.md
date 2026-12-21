# Keelfleet

**Mission control for a team of AI coding agents.**

Keelfleet runs Claude Code, Codex CLI, Gemini CLI and OpenCode side by side as a real team. A Captain plans and assigns. Developers build, each on its own git branch. QA and reviewers check the work. You watch it all from one dashboard, answer questions and approve what ships. Nothing is lost when you close Keelfleet, and the team learns as it goes.

It runs on your machine, uses the agent CLIs you already have signed in, and never asks for an API key.

[Quick start](#quick-start) · [Features](#features) · [Usage](#usage) · [Customization](#customization) · [Contributing](CONTRIBUTING.md) · [Roadmap](BUILD_PLAN.md)

## Why Keelfleet

One coding agent in a terminal works well. Five of them in five terminals is chaos: they edit the same files, forget what they were doing after a restart, and wait on you for every small permission. Keelfleet gives them what a human team has:

- **Roles and a chain of command.** Managers and leads assign and approve, members do the work, and Keelfleet enforces who may do what.
- **Separate workspaces.** Each agent works in its own git worktree and branch, and you merge with one click when the work is reviewed.
- **A shared task board.** Tasks move from To do to Done, and every change is rated for risk so low-risk work flows and risky work comes to you.
- **Memory that survives.** Shared project memory, per-agent notes and resume after restarts.
- **Learning that compounds.** Agents propose lessons; the ones you approve are read by every future agent in that role, in any project.

## Features

- **Any mix of agents**: Claude Code, Codex CLI, Gemini CLI, OpenCode (Cohere, Hugging Face, Aleph Alpha and more), or any CLI as a custom command. Pick the model per teammate.
- **Two views**: Simple (for anyone: blocked work and approvals first, then the team as a Crew chart by rank or as cards) and Developer (a VS Code-style workspace with terminals, diffs and a command palette).
- **Chat or Terminal per agent**: Claude Code, Codex, Gemini CLI and OpenCode agents can run as a chat (messages, tool calls you can expand, permission requests with Approve and Deny) or in their own terminal, and switch either way without losing the conversation.
- **Many projects at once**, each with its own team, tasks and memory, plus shared teammates such as a Captain that can move between projects.
- **Project tree** of tasks, agents, docs and discussions, organized into folders by drag and drop.
- **Risk-based review**: Keelfleet rates each finished task from what it changed: low, medium, large or high risk, then routes it to the right reviewer. It never runs the agent's code to do so.
- **Captain commands**: the manager agent directs the team with `@Builder <task>`, `pause`, `resume`, `cancel`.
- **Skills per role**: every role starts with two short guides for its job. You decide what else comes in: import public skills, read them with their warnings, edit them, switch them off.
- **Made to spend little**: a usage meter and budgets, a model and effort per role, a fresh conversation per task, and nobody is woken without a reason.
- **First-run welcome, sample project and guided tour**, light and dark themes, keyboard access throughout, works down to phone width.

## Quick start

**Before you start**

- Agents run real commands on your computer, with your access.
- The [sandbox](#sandbox-mode) is opt-in. Permission checks are a filter, not isolation.
- Try Keelfleet on a throwaway repository first.
- Gemini CLI and OpenCode chat are beta.

You need macOS or Linux (on Windows, use WSL), Node.js 22 or newer, git, and at least one agent CLI installed and signed in: [`claude`](https://docs.anthropic.com/en/docs/claude-code), [`codex`](https://github.com/openai/codex), [`gemini`](https://github.com/google-gemini/gemini-cli) or [`opencode`](https://opencode.ai).

```bash
git clone https://github.com/keelfleet/keelfleet.git keelfleet
cd keelfleet
git checkout $(git -c versionsort.suffix=- tag -l 'v*' --sort=-v:refname | head -n 1)
npm ci
npm start
```

The third line picks the latest [release](https://github.com/keelfleet/keelfleet/releases); before the first one it changes nothing. To update later, run `git fetch --tags`, then the last three lines again.

Open the link Keelfleet prints (it includes a private access token). The first time, a short welcome offers a **sample project** with a small team already set up, so you can look around before pointing Keelfleet at your own code.

To run `keelfleet` from anywhere, run `npm link` in the repo once.

A clone installs exactly the versions in `package-lock.json`. The `.tgz` file of a release has no lockfile, so npm then picks the newest fitting versions of the dependencies.

### Uninstall

1. Close Keelfleet. If you ran `npm link`, run `npm unlink -g keelfleet-agents`.
2. Delete its data: the folder `~/.keelfleet`, and the cloned folder.
3. In each project, look at `git worktree list` and `git branch --list 'keelfleet/*'` first: agents' work that isn't merged is only there. Then remove each worktree under `.keelfleet/worktrees` with `git worktree remove <folder>`, the branches with `git branch -D <branch>`, and the folder `.keelfleet`. `.git/info/exclude` can lose the lines `.keelfleet/` and `.claude/`.

## Usage

### Views

- **Simple**: for anyone. It opens on **Needs you**: blocked teammates and blocked tasks first (in red, with Unblock, Answer or Retry right there), then approvals waiting for you (permissions, merges, reviews), then anything that can wait (lessons, usage warnings). When nothing needs you it says so in one quiet line. Below it, the team as a **Crew** chart (see below) or as **Cards**: each teammate is a card with a plain-language status ("Working on 'Add CSV export' · 2 files changed", "Needs your answer: …") and a progress strip (Assigned → Working → Review → Done). Teammates are listed by rank here and in every other list (the sidebar tree, the Developer explorer, the Crew view, `crew team`): managers, then leads and reviewers, then members, then juniors; within a level by role, then by when they were added, then by name. Blocked teammates are surfaced in Needs you. Team-wide settings (who answers permission requests, switching the whole team's engine) sit under **Team settings**. Type a task in plain words and send it to someone, or let the manager decide. A **Tasks** board shows each task as a short card (title, who it's assigned to, status, priority) in five columns: To do, In progress, Blocked, In review, Done. Drag a card to another column to change its status, or onto a teammate to assign it. Click a card for its description and comments; **+ New task** adds one. Search and filters above the board (words in the title, description, summary or comments; who; priority; status) cover every task, finished ones included. The Done column shows the most recently finished first, with **Show older** for the rest; the Developer view's Tasks pane has the same search.
- **Developer**: feels like VS Code. Explorer sidebar, editor tabs per agent (Chat, Terminal, Changes, Notes, Role), real git diffs, **Merge into** a branch you pick (one that isn't checked out is merged without switching your folder) or **Push and open a pull request** (GitHub, GitLab, Bitbucket), a task board, an activity panel, a status bar and a command palette (**Ctrl/⌘+Shift+P** or **Ctrl/⌘+K**).

### Crew view

The Simple view shows the team as a **Crew** chart (switch to **Cards** for the one-card-per-teammate layout; the switch only changes the layout, never the view). **Needs you** stays above it. Rows go by rank, each labelled at its left: **You** on top, then the Captain and other managers, then leads and reviewers, then the crew. The **Captain** is whoever has the Manager level, never a name: with no Manager the side panel offers **Add a Captain** (or promoting a teammate). A line never runs through a card: it is led around it. Each card shows the teammate's name, its role (wrapping to two lines before it is cut), the CLI it runs, and one line of status with its dot; when it is stuck, a chip below says on whom. Long text ends in "…" inside the card, with the full text in a tooltip. There are no chain-of-command lines: a line appears only for a real, live problem, pointing at whoever is holding things up. Orange means *waiting on* (an open permission request and who it is routed to, a review stage, a merge request, a question for you); red means *blocked by* (a blocked task and the teammate named as its blocker, or a teammate that couldn't start). Each card says it in words ("Waiting on Captain · 6m", "Blocked by Builder", "Waiting on you · 2m"), and the You and Captain cards carry an "N waiting on …" badge. Hover or focus a card to dim the rest and light up its lines; click it to open that teammate's chat in a side drawer (with its Terminal, Changes and Notes). The drawer's header has everything the card's Details offers: **Details**, **Edit agent…**, and **Resume** (or **Unpause**, **Retry**) or **Stop**. The **Crew/Cards** switch stays at the right of the "Your team" heading in both layouts; in Cards, **Pause all** and **+ Add a teammate** sit next to the heading (in Crew they are in the side panel). On cards, long role names are shortened ("Eng. manager"), and the Captain's role stays on one line, so its card is as tall as the others; the full role is in the tooltip. One panel beside the chart (below it on narrow screens) holds the Captain's controls (**Message the Captain**, **Pause all**, **Resume all**, **+ Teammate**), the **Captain's queue** and how to read the chart. The queue lists what is waiting on the Captain, then teammates with nothing to do, orange once something has waited over five minutes.

### Chat view

New agents start in **Chat**: Keelfleet runs the CLI in its structured mode (Claude Code's `stream-json` with permission prompts sent to Keelfleet; Codex's `app-server`; the Agent Client Protocol for Gemini CLI and OpenCode, see [docs/chat-engines.md](docs/chat-engines.md)) and shows the conversation as messages. Tool calls are one line each (expand one to see its input and output), and a permission request is a card with the command, why, its risk, and **Approve**, **Deny** and **Always allow this command** (that exact command, in this project; take it back under **Team settings**). See [Permission requests](#permission-requests) for who answers. **Stop** interrupts what the agent is doing and keeps the conversation.

Agents added before chat existed, and custom commands, run in their terminal; the chat says so. **Switch to Chat** and **Switch to Terminal** (in the Developer view's agent bar or the chat itself) restart the agent and resume the same conversation. The Terminal tab of a chat agent shows its raw stream as plain lines. In the Developer view, **Open agents in** (at the bottom of the explorer) picks which tab an agent opens on; it starts on Terminal.

If a CLI's structured output doesn't look right (an old version, a wrapper that prints text), Keelfleet stops using chat for that agent and says why. Claude Code carries on in the terminal by itself, because the same check runs before its commands there. Any other CLI waits until you choose **Run in the terminal** or **Retry**. To turn chat off for everyone, put `"chat": false` at the top of `~/.keelfleet/engines.json` or set `KEELFLEET_CHAT=off`. The design and what was verified for each CLI are in [docs/design-chat-view.md](docs/design-chat-view.md).

Switching views animates gently, and every animation stops if your system asks for reduced motion. The header holds the sailboat logo, the project button, the view switch, a **bell** that counts what needs you (no number when nothing does; click it to go there) and a **⋯** menu with the light/dark theme, desktop notifications, the guided tour and the command palette. The theme choice is remembered. Buttons explain themselves in a tooltip on hover or keyboard focus, empty sections say what to do next, and the layout works down to phone width (the sidebar becomes a drawer).

### First run

The first time you open Keelfleet with no projects, a short welcome explains the main ideas (the team, roles, tasks and review, the Captain, the views). Then pick where to start:

- **Try the sample project**: a small todo CLI with its own tests, a Captain, a Builder and QA, and five tasks on the board (two filed in a "Next release" folder). Nobody starts until you press **Resume**, so nothing runs without you. A guided tour then points out each part of the screen.
- **Create a new project** or **Open an existing folder**.
- **Skip**: go straight to a blank project called "My project".

**Welcome and guided tour** in the header's **⋯** menu brings the welcome back, and the command palette has **Take the guided tour** and **Load the sample project**. The welcome is not shown again once you finish or skip it, or if you already have projects.

### Projects

Keelfleet runs any number of projects side by side. Each one has its own team, tasks, file tree, memory and lessons; nothing crosses over. Switch with the project button in the header (it shows the current project's name, cut with an ellipsis when long; its menu lists every project and **+ New project**, and works with the arrow keys, Home, End and Escape), or by clicking a project in the sidebar.

- **New project** (in the project menu, **+ Project**, or the command palette) either starts a blank project (Keelfleet creates `~/keelfleet-projects/<name>` with a git repo and a first commit; set `KEELFLEET_PROJECTS_DIR` to change the folder) or opens a folder you already have.
- **Rename a project**: **Rename project…** in Project settings (⚙), in the project menu, by double-clicking or right-clicking the project in the sidebar (or **F2** on it), or from the command palette. Only the name shown in Keelfleet changes: never the folder, its path, its `.keelfleet` data or any agent's branch. An empty name, or one another project already has, is refused with a message. The header, the sidebar, the browser tab's title and notifications show the new name at once.
- **Project settings** (⚙ next to the project button): rename the project, choose who answers agents' permission requests, remove the project from Keelfleet (its folder, branches and notes stay on disk; you can also delete its agents' worktrees and branches), or **Delete project…** to also delete its folder from disk for good. Delete asks you to type the project name first, and refuses folders that are your home folder, hold Keelfleet's own files, or overlap another project. Afterwards you land on the project list.
- **A folder that moved**: if a project's folder is moved or deleted outside Keelfleet, the project is marked **folder missing** (in the sidebar and a bar at the top) and its agents can't start; Keelfleet never re-creates the folder. **Relocate…** (in a project's settings, the bar, or the palette) points it at the new place: its agents' working folders move with it, git's links to their worktrees are repaired, and running agents restart there.
- **Clean up leftovers…** (project settings or the palette) lists what removed agents left behind: worktrees and agent branches (`keelfleet/*`) no current agent uses, and terminal logs of agents that no longer exist. Unmerged branches and worktrees with uncommitted changes start unticked; only what you tick is deleted, and your own branches are never listed.
- **Shared teammates**: tick **Shared** when you add a teammate (on by default for managers), or later in its details. A shared teammate, such as a Captain, can move to another project: **Move to project…** on its card, or **Bring here** in the other project's team. Moving stops it, puts its open tasks back on the old project's board, and starts it fresh on its own branch in the new project. When you remove a project, its shared teammates move to another project instead of being removed.
- **Edit agent** (name, role and level): **Edit agent…** in its details (Simple) or its tab (Developer), or the command palette. Promote a Member to Lead or Manager, or demote one; Keelfleet asks first before making anyone a Manager or demoting the only Manager. Only you can do this: no `crew` command changes names, roles or levels. A new role or level rewrites the agent's role brief (`.keelfleet/roles/<name>.md`) and its permissions change at once; a running agent restarts on the same conversation to read the new brief. Its notes, branch, worktree and conversation are kept, a review in progress stays where it is, and its open tasks stay assigned. The change is logged and added to its notes, and every list re-sorts by the new rank. A rename alone just tells it its new name.
- **Change a custom teammate's command**: a teammate that runs a custom command has **Command…** instead of AI settings; a running one restarts on the new command.

### Notifications

Turn on **Desktop notifications** in the header's **⋯** menu (or use the palette) to get a browser notification when something needs you while Keelfleet's tab is in the background: a permission request, a sign-in, a question, a review or merge waiting for you, or an agent that couldn't start. Lessons and usage warnings don't notify. Several at once become one notification, and clicking it opens the project. It is off until you turn it on, and your browser asks for permission the first time.

### Undo and backups

- **Undo**: deleting a task, or removing a project from Keelfleet (its folder kept), shows **Undo** for a few seconds. For 7 days it's also in **Recently deleted** (in the sidebar, project settings or the palette), where **Restore** brings it back and **Delete now** removes it for good; the palette also offers **Restore deleted …** per item. A task that was in progress comes back to "to do", still assigned, so nothing restarts on its own; a removed project comes back with its teammates (stopped), tasks and lessons. **Delete project** with its folder can't be undone.
- **Backups** (project settings or the palette): Keelfleet copies its state (projects, teams, tasks and history, never tokens) to `~/.keelfleet/backups` every 10 minutes while it changes, and keeps the newest 10. **Back up now**, **Download a copy**, or restore a backup or a downloaded copy. Restoring stops every agent and saves the current state as a backup first, so a restore can be undone too. Files in your projects aren't part of it: they live in your repos.

### Project tree

The sidebar lists every project, and under each one its files grouped by type: **Tasks**, **Agents**, **Docs** (shared memory, lessons, Keelfleet's log, top-level notes and the `docs/` folder) and **Discussions** (questions agents asked you). Click any item to open it: a task opens its card, an agent its terminal or card, a doc opens in a tab (Developer) or a reading window (Simple), a discussion lets you answer.

Organize a group with folders: **+** on a group adds one (or press **N**), **F2** or a double-click renames it, **Delete** removes it and puts its items back. Drag items into folders or between them, or press **Alt+↑/↓** to move an item up or down. Folders and order are saved on the server per project; which branches are open is remembered in your browser.

### Roles and levels

When you add a teammate, Keelfleet works out the role from its name and "what should it focus on?" (e.g. "Research agent" → Researcher). You can change it.

| Level | Roles | Allowed to |
| --- | --- | --- |
| Manager | Engineering manager, Product manager | Plan, assign work to others, approve |
| Lead | Tech lead, Code reviewer | Assign work, review and approve others |
| Member | Developer, Researcher, QA, Docs, DevOps | Do assigned work; finished tasks are reviewed by risk (see below) |
| Junior | Junior developer | Small tasks; everything is reviewed |

Each agent gets a role brief (`.keelfleet/roles/<name>.md`) with how to work in that role; change an agent's role or level with **Edit agent…**. **Levels are enforced by Keelfleet**: only managers and leads can assign or approve, nobody can approve their own task, and nobody can assign work to someone above them.

### Risk-based review

When an agent runs `crew done`, Keelfleet looks at what the task changed on its branch and gives it a risk level. The level decides who reviews it:

| Risk | What changed | Review |
| --- | --- | --- |
| Low | Small (up to 200 lines and 10 files) and docs only | Approved automatically |
| Medium | Anything else, including any change to tests and finishing with no changes | One reviewer: a tech lead, else a code reviewer, else the Captain |
| Large or high, or sent back, reopened or failed before | | The code reviewer and QA look at it too, and post PASS or FAIL |
| The design task of a split goal | | One light review by the code reviewer, whatever its risk: the contract and who owns which files. Nothing is installed or run |
| Large | Over 500 lines or 25 files, with nothing risky in it | The Captain, then you |
| High | Auth code, deleted files, code that deletes data (`rm -rf`, `DROP TABLE`…), security-sensitive code, config or dependencies | The Captain, then you |

Keelfleet rates risk only from what changed; it never runs the agent's code, tests included, outside the agent's own terminal. Tests an agent wrote are code that runs on your machine, so a change to tests always gets a reviewer. A junior's work is never low risk.

It works with any team: with no one able to review, medium-risk work comes to you, and with no Captain, high-risk work comes straight to you. The risk level appears on the agent's status line (`In review · "Bump express" · high risk · waiting for Captain approval · 2m`) and on the task board with its reasons. Risk covers the task's own changes: what was approved before, or came in from a teammate's branch, was rated there. The goal as a whole is rated on everything the merge would bring in.

Agents work on one task at a time; further tasks wait in line and start when the current one closes. While a reviewer's or QA's `FAIL` comment is open, nobody on the team can approve the task (you are asked first), until the same teammate posts `PASS`. After two rounds of fixes a third `FAIL` brings the task to you, with a short summary of what is still disputed. A Done task can be reopened, from its card or with `crew reopen`.

### Building in parallel

For a medium or large goal the Captain can split the building work into **slices**: tasks that each own named files or folders, given to different teammates at the same time, idle tech leads included. Keelfleet warns when two open slices claim the same files, and points out a slice that changed files outside its own. QA tests each slice as soon as it is finished, while the others are still being built, and a `FAIL` goes straight back to its builder. When all have passed, the Captain merges them into its own branch with `crew integrate`, runs the tests, and the whole is reviewed once, with one short QA pass over the app. A merge conflict goes back to the slice it belongs to. Nobody who built a slice can review or approve the whole, and the code reviewer and QA can't take one.

At most three teammates build at once (**Team settings**, 1 to 8); small goals are never split. If a teammate has nothing to do while work remains, the Captain is told once. If work waits and nobody suitable is free, the Captain can propose one more teammate, or an idle shared one from another project, with a rough cost in Needs you: nobody joins until you accept. Details: [docs/parallel-work.md](docs/parallel-work.md).

### Moving an agent to another engine

**Edit agent… → Engine** moves a teammate between Claude Code, Codex, Gemini CLI and OpenCode, also in the middle of a task. Engines that aren't installed or signed in are greyed out. Only you can do this, never an agent. A running turn gets 30 seconds to finish (`KEELFLEET_SWITCH_WAIT_MS`), then it is interrupted. The agent keeps its name, role, level, tasks, branch and uncommitted files. Its new engine starts with the normal brief and a handoff note: current task, what is done and left, recent commits, uncommitted files, open questions and saved notes. The note is also kept in `.keelfleet/handoffs/`. The old conversation, model setting and anything that looks like a token stay behind. To tell whether a CLI is signed in, Keelfleet asks the CLI itself or checks that its sign-in file exists; it never reads the file.

### Finishing a project

Work you give the Captain (a task, or a message such as "build an orders API") is a **top-level task**: it shows **Managing** while the team works on its parts. Only you can approve it, and it isn't done until the team's branches are merged into the main branch, which is also yours to press: **Approve and merge**, or **Approve** and then the merge card in Needs you. If a branch can't be merged, the card says which and why. Then the Captain posts "Destination reached" (what was built, test results, how to run it, what is left) and the project shows **Completed**. Tasks that wait for you say **Waiting for you** and have **Approve**, or **Approve all** for a batch.

**Demo** (top right of a project) asks the Captain how to run the app, then Keelfleet runs it from the main branch, in the project's scratch folder, on a free local port, and shows the link with a **Stop** button. The latest demo stays pinned in the project. A command that installs or downloads something asks you first. When the project has a lockfile, its packages come from a project folder that already has exactly those; otherwise one card asks to install them, and you are asked again only when the lockfile changes. The demo stops when you press Stop, delete the project or close Keelfleet; if Keelfleet crashed, it is stopped at the next start.

**Programs left running.** Keelfleet follows the programs its agents start. Test runs and scripts that outlive their command are stopped when the agent's turn ends (in Chat). Servers and watchers are stopped when the agent finishes its task, when it stops, and when the goal is reached; until then the project bar lists each one that runs, with its port and a **Stop** button. The Captain uses the Demo and can't start its own copy of the app. (macOS and Linux.)

### Permission requests

Keelfleet reads each command an agent in Chat asks to run with a shell parser, and rates it:

| Rating | Examples | Who answers |
| --- | --- | --- |
| Routine | Reading inside the project (`ls`, `cat`, `grep`, `sed -n`, `git log`/`diff`, `lsof`, `ps`); running the tests (`npm test`, `node --test`); writing files in its own worktree or scratch folder; running its own script there when Keelfleet finds nothing in it that reaches outside; `git add`/`commit` on its own branch and merging a teammate's `keelfleet/*` branch into it. Chained with `&&`, `;`, a pipe or a simple `for` loop | Nobody: it runs, and the chat says what it was |
| Low | Other work inside the project, such as starting the app | The cheapest teammate who may approve: a lead or the Captain |
| High | Installs, downloads, `npx`, inline code (`node -e`, heredocs into an interpreter), deletes, writes outside the project, anything it can't read | Always you, with the reason |

A value Keelfleet can't work out, such as most `$( )`, is never allowed automatically. The check of a script is a filter for ordinary scripts, not a sandbox (see [SECURITY.md](SECURITY.md)). An approver using Claude Code is asked in a short separate run that sees only the request and a summary of the task, with no tools, so its long conversation isn't read again for each question; an unclear answer never counts as a yes. `KEELFLEET_ASK=off` asks in its conversation instead. Long commands are kept whole: the card shows all of it in a scrolling box before **Approve** works, and a command the CLI itself cut off only you can answer. Requests from agents in a terminal are rated from the text on screen, and never run by themselves. An approver who doesn't answer is asked once more; after 4 minutes the request comes to you as a **stuck request**. Each agent has a scratch folder in `.keelfleet/tmp/`; a file written outside the project, or a `sleep` loop, is flagged on its card and in the log. Commands a CLI pre-approves itself (see below) don't reach Keelfleet as requests.

### Contract check

When an agent finishes a task, Keelfleet looks at its branch for changes other code depends on: a function or class removed, renamed or given a new signature, or a route removed or changed (JavaScript/TypeScript, Python, Java and Go). Teammates whose branches use one of them get a heads-up in their terminal and notes, and the task gets a comment for its reviewers. It matches by name, so it can miss a change or flag a look-alike: it warns, it never blocks.

### Spending fewer tokens

Every step an agent takes makes its model read the whole conversation again, so Keelfleet keeps conversations short, gives routine work to cheaper models, and wakes nobody without a reason.

- **Usage** (in the project header) shows tokens and estimated cost by teammate, task and model, how much came from the cache, and the three biggest reasons for the spend with a fix for each. Set a **budget** there, in dollars or tokens: you get a warning at 80%, and at 100% everyone is paused and the reason is in Needs you. The cost is the engines' own estimate, not your bill. Only agents in Chat can be measured.
- **Model and effort by role** (change them in **Edit agent…**; the card shows the model):

  | Role | Claude Code | Gemini CLI | Effort |
  | --- | --- | --- | --- |
  | Managers | `opus` to plan, slice and decide; `sonnet` for routine steps | `pro`; `flash` | high; medium |
  | Code reviewer | `sonnet`; `opus` for work that is high-risk by its content, or a second look after a `FAIL` | `flash`; `pro` | high |
  | Tech lead, researcher, docs, DevOps, generalist | `sonnet` | `flash` | medium |
  | Developer, QA | `sonnet` | `flash` | low |
  | Junior | `haiku` | `flash-lite` | low |

  Codex and OpenCode keep the model set in their own CLI unless you pick one. Effort works for Claude Code and Codex. The Captain can raise it for one hard task with `crew effort <task> high`.
- **A new conversation for each task.** When a task is closed, the next one starts fresh with a short handoff: what came before, the files changed, saved notes. The branch and folder stay. A task that is sent back keeps its conversation. The Captain keeps two, one for planning and deciding and one for routine steps, and the first is shortened when a goal is finished and, once it is long enough to pay off, after each approval and merge.
- **Nobody is woken by a timer.** An agent gets a message only when something happened. If a teammate stops with its task unfinished, the Captain hears it once.
- **Only the tools its role needs.** Claude Code agents start without your MCP servers, skills and subagents, whose descriptions are sent with every step. To give an agent everything: **Edit agent… → Tools**. The other CLIs have no such switch, so there your own setup is loaded.
- **Short output.** For Claude Code, test and build output is cut to the failures and the last lines, and other commands to 200 lines; the full text stays in the agent's scratch folder. A command that fails can't be shortened this way, so it gets Claude Code's own limit (16,000 characters). Codex gets its own limit of 4,000 tokens. Gemini CLI and OpenCode keep their own limits.
- **The team fits the job.** For a new goal the Captain proposes a plan, a team and a rough cost; nobody joins until you accept it in Needs you, with other roles if you like. A small goal gets one Builder.
- **Enough review, not double.** Medium-risk work gets one review. Large or high-risk work, or work that failed before, waits for the Critic and QA as well; the Captain is asked once, when they have answered. A second look reads only what changed since the reviewer's last verdict. Probe scripts and mutation tests are only for risky code (auth, deleting data, security, money, CSV) or where a bug was found before, with a limit Keelfleet counts. A design is read once. Nobody reviews without being asked.
- **Warnings while it runs.** Needs you says when one teammate passes a quarter of the goal's estimate, or a reviewer costs more than twice what a builder does on average, with the main reason. Details of all of this: [docs/cost.md](docs/cost.md).

Measured with Claude Code: a small two-agent task went from $1.27 to about $0.43, and a five-agent API from $9.58 to about $1.67. [docs/benchmark.md](docs/benchmark.md) has the details, the limits of those numbers and how to repeat them.

**RTK (optional).** [RTK](https://github.com/rtk-ai/rtk) shortens the output of shell commands further. Keelfleet never installs it: **Team settings** shows the command for you to run, and once it is there you can turn on **Compress command output with RTK**. Keelfleet then runs `rtk init` in a private folder and starts only its own agents with that setup, so your own CLI configuration is not touched. Codex gets RTK's written rules instead of its hook, because Codex only runs hooks you have trusted yourself. RTK covers shell commands only, not the engines' built-in file tools (Read, Grep, Glob). Keelfleet never puts a proxy between an agent and its model.

### Team pulse

A bar above the team cards shows how many teammates are working, blocked, in review and idle.

### Captain commands

The Captain directs the team by tagging teammates with `crew cmd "<text>"`, and can put several commands in one message:

| Write | What happens |
| --- | --- |
| `@Builder 1a2b3c4d` | Assigns task 1a2b3c4d to Builder |
| `@Builder Add CSV export` | Creates that task and assigns it to Builder |
| `@Builder unassign` (or `standby`) | Takes Builder's open tasks off it; add a task id for just one |
| `@Builder pause` (or `hold`) | Stops Builder and keeps it stopped; it can't be assigned work |
| `@Builder unpause` (or `resume`) | Starts Builder again. If Builder isn't paused, `resume` unblocks it once the Captain has resolved its blocker |
| `cancel 1a2b3c4d` | Cancels the task |

Each command is logged as a Captain comment on the task card. Nobody, including you, can assign work to a paused agent. In the Simple view, **Pause all** and **Resume all** stop or restart the whole team, and each teammate's card has Pause and Unpause buttons.

### The `crew` command

Keelfleet puts a small `crew` command on each agent's PATH:

```
crew done "<summary>"        finish the current task (Keelfleet rates its risk and routes the review)
crew comment <taskId> "PASS <commit>: …"   findings on a task, with the commit you checked; an open FAIL blocks its approval
crew ask "<question>"        ask you; your answer is typed back into its terminal
crew learn "<lesson>"        propose a reusable lesson (you approve it)
crew note "<text>"           add to its notes
crew skill suggest "<name, link or folder>" --why "…"   suggest a skill (you decide)
crew team / crew tasks       see the team and the task list
crew task add "<title>" --to <Agent> [--detail "..."]   managers and leads
crew approve <taskId> <commit> / crew reject <taskId> "<why>"     managers and leads; the request names the commit
crew reopen <taskId> "<why>"  put a Done task back to work (managers and leads)
crew allow / deny / escalate <requestId>   answer a low-risk permission request sent to you
crew integrate               merge the finished slices into your branch (the Captain)
crew grow ["<name>"] --why "…"   propose one more teammate (the Captain)
crew request <requestId> [part]   read a long request in full before answering it
crew demo "<command>"        show a demo you asked for (the Captain)
crew cmd "@Builder <task> | @Builder pause …"             the Captain (see Captain commands)
```

Claude Code permissions: Keelfleet starts and resumes Claude with `--add-dir <project>/.keelfleet` (quoted, so paths with spaces work), so agents can read their role brief, the shared memory and their notes without asking, even from a worktree. A short list of commands is pre-approved with `--allowedTools` on the command line: `crew`, `git status`/`diff`/`log`/`show`/`add`/`commit`, `ls`, `pwd`, `wc`, and the test runners `npm test`, `pytest`, `go test` and `cargo test`. Anything else (other scripts, interpreters, installs, `git push`) asks first. The test runners run the agent's own test code, and `git commit` runs your commit hooks, without asking; to change the list, set `"claude": { "allowedTools": [...] }` in `~/.keelfleet/engines.json`, which replaces it (`[]` pre-approves nothing). Keelfleet never edits your `.claude/settings*.json`. If you override the Claude engine in `~/.keelfleet/engines.json`, Keelfleet still adds `--add-dir`. Role playbooks in `~/.keelfleet/playbooks` are outside the project, so Claude may ask once before reading them.

### Skills

A skill is a short guide for one kind of work, in the open [Agent Skills](https://agentskills.io) format: a folder with a `SKILL.md`. An agent always sees the name and one line of its skills (60 to 73 tokens per role as shipped) and opens the rest only when a task fits. A skill never gives an agent more rights: whatever it suggests goes through the same permission requests.

The ten defaults are Keelfleet's own, in [`skills/defaults/`](skills/defaults) (MIT), two each for the Captain, Architect (tech lead), Builder (developer), Critic (reviewer) and QA. Nothing is downloaded at install time. Open **Skills** in the header, next to the usage numbers:

- **Library**: every skill by role, where it comes from, its version and how often it was used. Turn one off, choose who gets it (a role, or one teammate), or turn all imported skills off at once.
- **Review**: import a skill by name (`owner/repo`, as on skills.sh), GitHub link or folder. It waits in a holding area no agent sees, and nothing in it runs. You see every file, warnings about risky parts, and what changes if you have that skill already. Approve it for a role or teammate, in this project or all of them, or reject and delete it. Suggestions from agents wait here too, and so can an approved lesson you turn into a skill. The check finds known tricks, not all of them: read a skill before you approve it.
- **Editor**: change a skill. Every save is a new version you can compare and bring back. Changing a default makes your own copy, which Keelfleet updates never overwrite.

Changes count from an agent's next task. Task cards say which skills were used (agents in Chat). An approved skill stays at exactly the version you read; a newer one is a new import.

Skills you import keep their own license, shown when you review them. Some public skills may be read but not passed on, for example the document skills (docx, pdf, pptx, xlsx) in anthropics/skills: check before you share a project's skills. How it works, per engine: [docs/design-role-skills.md](docs/design-role-skills.md).

### Memory and learning

- `.keelfleet/memory.md`: shared project memory that every agent reads on start and resume.
- `.keelfleet/agents/<name>.md`: each agent's notes (task, progress, decisions, answers you gave).
- `.keelfleet/log.md`: Keelfleet's own log of who did what.
- `.keelfleet/lessons.md`: approved **project lessons**, in the repo, so everyone on the project benefits.
- `~/.keelfleet/playbooks/<role>.md`: approved **role lessons**. Every future agent in that role, in any project, reads them, so your Researchers and Developers get better over time.
- A **Checkpoint** button asks an agent to write down where it is, and Resume after restarts uses each CLI's own resume plus a re-briefing.

Lessons are never used until you approve them, and nothing leaves your machine. One that breaks the safety rules (writing outside the project, installing, downloading, skipping review) is flagged and can't be saved.

## Customization

### Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `KEELFLEET_PORT` | `4777` | Port |
| `KEELFLEET_BROWSER` | found by itself | Full path of the Chrome, Chromium or Edge that QA opens pages with. Without any browser QA skips that check and says so |
| `KEELFLEET_GITLEAKS` | found by itself | Full path of gitleaks for the secret check before a merge, or `off` for the built-in patterns only, or `required` to merge nothing without gitleaks. When it is there and fails, nothing is merged |
| `KEELFLEET_GIT_PROGRAMS` | off | `on` lets Keelfleet's own git run the project's hooks and the programs its git settings name (filters, merge drivers, signing). Only for repositories you trust. git-lfs works without it: Keelfleet asks it itself to upload its files before a push |
| `KEELFLEET_HOST` | `127.0.0.1` | Bind address. Keep it local: the dashboard can type into terminals. Any other address also needs the next setting |
| `KEELFLEET_INSECURE_REMOTE` | off | `1` lets Keelfleet listen for other machines over plain HTTP, which anyone on the network can read. A tunnel is safer: `ssh -L 4777:127.0.0.1:4777 <machine>` |
| `KEELFLEET_AGENT_ENV` | none | Names of variables the agents of every project get, separated by spaces. Per project: **Team settings** |
| `KEELFLEET_SANDBOX_READ` | none | Folders that sandboxed agents may also read, separated like `PATH`. Your home folder and places with keys, such as `~/.ssh`, are refused |
| `KEELFLEET_SANDBOX_IMAGE` | none | Linux without Bubblewrap: the container image for sandbox mode (untested) |
| `KEELFLEET_ALLOWED_HOSTS` | none | Other names you open the dashboard under, separated by commas (`my-mac.local`, a tunnel's name). Requests for any other name are refused, so a web page can't reach Keelfleet through your browser |
| `KEELFLEET_TOKEN` | made at the first start | The access token, if you want to set it yourself. It can't be changed in the dashboard then |
| `KEELFLEET_DATA` | `~/.keelfleet` | State, token, terminal history, role playbooks, `engines.json` |
| `KEELFLEET_PROJECTS_DIR` | `~/keelfleet-projects` | Where **New project** creates blank projects |
| `KEELFLEET_START_SPACING_MS` | `4000` | Gap between agents starting, so CLIs don't race on sign-in |
| `KEELFLEET_CHAT` | on | `off` runs every agent in its terminal (same as `"chat": false` in `engines.json`) |
| `KEELFLEET_CHAT_START_MS` | `30000` | How long a chat agent may take to answer in its structured format before Keelfleet gives up on it: Claude Code moves to the terminal, others ask you first |
| `KEELFLEET_ASK` | on | `off` asks an approver about a command in its own conversation, instead of in a short separate run |
| `KEELFLEET_SWITCH_WAIT_MS` | `30000` | How long a running turn may go on before a teammate moves to another engine |
| `KEELFLEET_CAPTAIN_STEPS` | on | `off` keeps the Captain on one model instead of a cheaper one for routine steps |
| `KEELFLEET_DEMO_START_MS`, `KEELFLEET_DEMO_INSTALL_MS` | `60000`, `600000` | How long a demo may take to answer on its port, and to install its packages |

### Models and providers

Each teammate runs one AI engine and, optionally, one model. Pick both when you add a teammate (**Model provider**, **AI engine**, **Model**), or later with **Change…** in its details or **AI: …** in the Developer view. The card shows which engine and model it uses. Leave the model blank to use the engine's default.

| Provider | Engine Keelfleet runs | Example models | Who holds the key |
| --- | --- | --- | --- |
| Anthropic | Claude Code | `opus`, `sonnet`, `haiku` | Your Claude Code sign-in |
| OpenAI | Codex CLI | `gpt-5-codex`, `gpt-5` | Your Codex sign-in |
| Google | Gemini CLI | `gemini-2.5-pro`, `gemini-2.5-flash` | Your Gemini CLI sign-in |
| Cohere, Hugging Face, Aleph Alpha | OpenCode | `cohere/command-r-plus`, `huggingface/<org>/<model>` | OpenCode (`opencode auth login`, or the provider's key in your shell); Aleph Alpha through an OpenAI-compatible provider in your OpenCode config |

The model goes on the engine's command line (`--model <name>`), checked so it can only contain letters, digits and `. _ - / : @`. **Keelfleet doesn't ask for provider credentials.** Credentials stay with each CLI or in environment variables you allow. Output masking recognises common secret formats only. Agents don't get the secrets in your shell either. If your CLI signs in with a variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `COHERE_API_KEY` for OpenCode), add its name under **Team settings**. Changing the model restarts a running teammate, which continues from its notes and branch. For any other CLI, pick **Custom command** and put the model in the command. In `~/.keelfleet/engines.json`, `modelFlag` sets the flag an engine uses.

### Engines

Engine adapters live in `lib/engines.js`: how to start and resume each CLI, how to tell when it's ready, and how to type into it. Override any field, or add a new engine, in `~/.keelfleet/engines.json`:

```json
{
  "aider": { "label": "Aider", "bin": "aider", "start": "aider", "modelFlag": "--model", "ready": "^> $" }
}
```

`ready` is a regular expression for the CLI's prompt, and `automated: true` marks a CLI that works without a permission prompt. For chat mode, `chatStart` is the structured command (Claude Code's default keeps every flag of its terminal command); an engine whose `start` or `flags` you replace without a `chatStart` stays in the terminal, and `"chat": false` at the top level turns chat off. A `--settings` of your own for Claude Code isn't accepted there any more, because it would replace the one that holds Keelfleet's check: put those settings in `~/.claude/settings.json`. For a one-off, pick **Custom command** when adding a teammate.

> **Risky override:** a flag that skips a CLI's permission prompts, such as Codex `--full-auto`, lets the agent run commands that Keelfleet sees only afterwards. Where your Codex version has that flag, Keelfleet's own terminal command for Codex uses it, and relies on Codex's sandbox.

### Roles, playbooks and lessons

- Each agent's role brief is written to `.keelfleet/roles/<name>.md` in the project; edit it to change how that agent works.
- Role lessons you approve go to `~/.keelfleet/playbooks/<role>.md`. Edit those files freely: every future agent in that role reads them.
- Project lessons are in `.keelfleet/lessons.md`, and shared project memory in `.keelfleet/memory.md`.

### Theme

Keelfleet follows your system's light or dark setting until you pick a theme in the header's **⋯** menu; after that it keeps your last choice. The look matches keelfleet.dev: the sailboat logo (`public/logo.svg`, also the favicon), Inter, rounded cards with soft shadows and pill buttons. Colours are CSS variables in `public/css/tokens.css`: navy ink on warm off-white (`#0B1B2B` on `#FBFAF6`, borders `#E4E0D5`) and one teal accent (`#0E7C86`, hover `#0A6670`, soft `#DDF1F0`), with green, amber, red and violet kept for small status signals. `test/brand.test.js` checks the palette, that text on the accent and every text colour pass WCAG AA in both themes, and that no indigo is left.

## Safety

- Localhost only, with a random access token (`~/.keelfleet/token`). Each agent has its own token for `crew`, kept in `~/.keelfleet` (never in the project), and `~/.keelfleet` is private to your user.
- Anything risky goes to you, never to the Captain: installs, downloads, inline code, deletes and writes outside the project.
- Keelfleet never asks for your model credentials.
- `.keelfleet/` is added to the repo's local git exclude, so it is never committed by accident. To share project lessons with your team, copy `.keelfleet/lessons.md` into the repo yourself.
- Merging refuses to run if either side has uncommitted changes, and aborts cleanly on conflicts. Pushing happens only when you press **Push and open a pull request**; git is never left waiting for a password, and credentials in a remote's URL are never shown.
- Some places are refused outright, whoever says yes: SSH keys, cloud and tool sign-ins, keychains, browser profiles, `.env` files outside the agent's folder, and Keelfleet's own data. Agents don't get the secrets in your environment, keys are masked in what Keelfleet shows and keeps, and a branch with a key in it isn't merged. [What agents can and can't do](SECURITY.md#what-agents-can-and-cant-do) has the list and how to run Keelfleet in a container or virtual machine.
- Agents run with your user's permissions, as if you ran the CLIs yourself. Use each CLI's own permission settings, and see [SECURITY.md](SECURITY.md) for what Keelfleet does and doesn't guarantee.

### Sandbox mode

Risk and secret checks are filters, not a security boundary. Sandbox mode restricts files and network within each platform's limits; see [SECURITY.md](SECURITY.md#sandbox-mode) and [docs/threat-model.md](docs/threat-model.md). Use a VM for untrusted code.

**Team settings → Sandbox mode** turns it on for one project. macOS needs nothing extra; on Linux install the package `bubblewrap`, and look in [SECURITY.md](SECURITY.md#sandbox-mode) how far that form is tested. It is meant to let each agent change only its own working copy and scratch folder, keep it out of your home folder and its teammates' copies, and let it reach only its AI provider and the hosts you add there (`registry.npmjs.org` for installs, for example). Keelfleet tests the sandbox before each start, and starts nothing when that test fails.

- **Claude Code on macOS** keeps its sign-in in the Keychain, which the sandbox doesn't open. Run `claude setup-token`, start Keelfleet with the result in `CLAUDE_CODE_OAUTH_TOKEN`, and add that name under **Secret variables agents may see**.
- **Switching it on or off starts the project's running agents again, with new conversations.** Their work, tasks and notes stay.
- **Tests that start their own server** on macOS need its port in the list of hosts: `localhost:3000`, or `localhost:*` for all.

What it can't do is in [SECURITY.md](SECURITY.md#sandbox-mode).

### Using it at work

Make sure the agent CLIs and models you use are approved by your company before pointing Keelfleet at company code. Keelfleet has no hosted backend. Agents talk to their model providers, and approved actions may reach Git remotes, package registries and skill sources.

## How it's built

Keelfleet is a small Node.js server with a plain HTML, CSS and JavaScript front end: no build step, no framework, few dependencies.

| Path | What's there |
| --- | --- |
| `server.js` | Start, crew API, WebSocket and closing |
| `lib/server-*.js` | The rest of the server by subject: state, agents, tasks, review, merge |
| `lib/` | Pure modules: engines, chat adapters (`chat.js`, `acp.js`) and chat history, roles, risk, status, heartbeat, Captain commands, cards, tree, models, onboarding, "Needs you" ranking (attention). The browser loads several of them too. |
| `public/` | The dashboard (`index.html`, `app.js` and `app-*.js`, `styles.css`) |
| `bin/crew` | The command agents use to talk to Keelfleet |
| `skills/defaults/` | The skills each role starts with |
| `test/` | Unit tests for each module and an end-to-end suite that drives a real server with a fake agent CLI |
| `docs/` | Design notes, threat model and smoke-test checklist |

```bash
npm test
```

runs everything (three to four minutes, mostly the end-to-end suite). No agent CLI is needed to run the tests.

After a merge to `main`, [docs/smoke-test.md](docs/smoke-test.md) is a quick checklist to click through the main features in the browser.

## Contributing

Contributions are welcome: bug reports, ideas, docs and code. Read [CONTRIBUTING.md](CONTRIBUTING.md) to get started, and see [BUILD_PLAN.md](BUILD_PLAN.md) for what's next. If Keelfleet is useful to you, a star helps others find it.

## License

[MIT](LICENSE)
