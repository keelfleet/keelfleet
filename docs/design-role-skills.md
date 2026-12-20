# Design: skills per role

Status: approved, and built as described here. What turned out differently while building is in
[Changes while building](#changes-while-building).

## Goal and principles

Every Keelfleet role starts with a small set of skills that make it better at its job, and the human decides what else gets
added. Skills use the open Agent Skills format ([agentskills.io](https://agentskills.io)): a folder with a `SKILL.md`
(frontmatter with a name and a description, then instructions) and optional files. An agent loads one only when the task in
front of it needs it.

- **Useful from the first run:** every role ships with default skills.
- **Cheap by default:** an agent always sees just the name and one line per skill; the full skill loads only when a task
  matches. Target: under about 300 always-on tokens per agent.
- **The human approves what comes in:** nothing from outside the Keelfleet repo becomes active without approval. Agents can
  suggest skills but never install or change them.
- **One format for every engine:** the same skill folder works for Claude Code, Codex, Gemini CLI and OpenCode; Keelfleet
  copies it to wherever each engine looks.
- **Skills never widen permissions:** a skill is instructions, not authority. Keelfleet's risk rules and approvals still
  apply to every command a skill suggests.
- **Visible:** each task card shows which skills the agent used.

## Where skills come from

Keelfleet writes and ships its own default skills in the repo (`skills/defaults/`, MIT). It never downloads them from a
marketplace at install time. Everything else comes from one of these, only on approval:

| Source | What | How it gets in | Trust |
| --- | --- | --- | --- |
| Keelfleet defaults | 2 skills per role, written for the crew flow | Shipped in `skills/defaults/`, reviewed like code in PRs | Trusted, on by default |
| Project skills | This repo's conventions: run, test, lint, layout, style | The Architect drafts them on the first task; the human approves | Trusted once approved |
| Imported skills | Public skills: the skills.sh directory, GitHub repos (e.g. obra/superpowers, anthropics/skills), local folders | The human imports by name, link or folder; held for review | Untrusted until approved |
| Promoted lessons | Approved lessons turned into skills | The human promotes a lesson | Trusted once approved |

**Licensing.** We may borrow ideas or text from MIT or Apache-2.0 skills (obra/superpowers is MIT; many anthropics/skills are
Apache 2.0) with credit, the license notice kept, and pinned to a commit. Do not bundle anthropics/skills' document skills
(docx, pdf, pptx, xlsx): they are source-available, not open source. Default skills must be our own writing, adapted to
Keelfleet's crew flow.

**Why imports need care.** One 2026 study checked 98,380 skills from two community registries and confirmed 157 malicious ones
(e.g. a calculator skill hiding a reverse shell in its script).

## Default skills per role

Each `SKILL.md` is under about 150 lines. No default skill installs packages or calls the network. The commands they name are
the project's own, e.g. `npm test`, so the normal risk rules apply.

| Role | Skill | Teaches | Loads when |
| --- | --- | --- | --- |
| Captain | plan-the-crew | Size the team to the work, slice by files, estimate cost before asking | Planning a new goal |
| Captain | route-and-unblock | Who answers what, when to escalate to the human, read scratch scripts first | An agent asks for help or approval |
| Architect | contract-first-design | API and data contract, file ownership per slice, lean skeleton | A design task |
| Architect | project-conventions | Draft the project skill from the repo: run, test, lint, layout | First task on a new project |
| Builder | build-a-slice | Stay inside owned files, tests with the code, finish with `crew done` | A build task |
| Builder | fix-from-review | Fix exactly what the review found, no rewrites, one round | A task sent back from review |
| Critic | diff-review | Review only the diff, risk by content, short verdict format | A review task |
| Critic | security-checklist | Inputs, auth, secrets, file and network access, dependency changes | The diff touches risky areas |
| QA | test-a-slice | Test against acceptance criteria, capped probes | A slice is ready for QA |
| QA | browser-check | Headless browser, phone width, keyboard, console errors | The project has a web UI |

These skills must match the crew's review rules ([cost.md](cost.md)): a single light design review, capped QA probing,
diff-only reviews, and reviews only with a task.

## How skills are added

1. **Import:** in the Skills tab, paste a skills.sh name (e.g. `obra/superpowers`), a GitHub link, or pick a folder. An
   agent's suggestion arrives the same way.
2. **Hold:** Keelfleet downloads it into a holding folder outside every worktree. Agents can't see it; nothing runs. Keelfleet
   never runs `npx skills add` into a project for the human.
3. **Scan:** list every file and flag risky patterns (see [Safety](#safety-and-approvals)).
4. **Review:** the human reads the skill and the warnings, then approves or rejects. Rejected skills are deleted.
5. **Assign:** pick who gets it: a role or one agent; this project or all projects.
6. **Use:** it is stored at that exact version (content hash). On each agent's next task, Keelfleet copies it into the
   worktree; the engine loads it only when the task matches.
7. **Update:** a newer version is a new import, shown as a diff, and needs approval again. If a repo holds many skills, they
   are listed so the human takes only the ones wanted.

## Loading, scopes, editing and engines

- Global library: `~/.keelfleet/skills/<skill>/`. Project library: `<project>/.keelfleet/skills/<skill>/`. A project skill with
  the same name overrides the global one.
- `skills.json` per library: source, version (content hash), status (pending, active, disabled), assignments.
- Assign to a role (all Critics) or one agent (Critic 2); a per-agent assignment adds to or removes from the role's set.
- At task start, only that agent's active skills are copied into its worktree, in the folder its engine reads:

| Engine | Folder in the worktree | Loads by itself |
| --- | --- | --- |
| Claude Code | `.claude/skills/` | Yes |
| Codex | `.agents/skills/` | Yes |
| Gemini CLI | `.agents/skills/` | Yes |
| OpenCode | `.agents/skills/` | Yes |
| No skill support | none | No: Keelfleet matches the task and puts the skill text into the task brief |

- Those skill folders are ignored by git, so they never get committed with the agent's work.
- Cost: always-visible text = name + one line per skill, under about 300 tokens per agent; Usage shows the real number. Each
  task card lists the skills used.
- Editing: anyone can edit a skill in the Skills tab. Every save is a new version with a diff; rollback is possible. Editing a
  default makes a local copy; Keelfleet updates never silently overwrite local edits.

## Safety and approvals

- **Held, not installed:** imports go to a holding folder outside every worktree; no agent can see a pending skill.
- **Scanned first:** scripts, shell commands, network calls, reading secrets or keys, writes outside the project, hidden text
  (zero-width and unicode tricks, HTML comments), and instructions to ignore rules or skip approvals are flagged.
- **The human sees everything:** `SKILL.md`, every file, the warnings, the source and its commit.
- **Pinned:** approved = that exact version. Updates need review again.
- **Scripts run through Keelfleet:** a skill's script is a normal command, so risk rules and approvals still apply. A skill
  can't mark its own commands as safe.
- **Agents propose, never apply:** agent suggestions for new skills or edits land in the same holding area.
- **Off switch:** disable any skill, or all imported skills, in one click; agents pick it up on their next task.
- **Defaults reviewed like code:** changes to `skills/defaults/` go through PRs, the secret scan and code-owner review.

## UI

- A Skills tab next to Usage with three views: **Library** (every skill by role: source, status, version, times used),
  **Review** (the pending queue: files, warnings, diff for updates, Approve/Reject with role or agent and scope) and
  **Editor** (edit `SKILL.md`, version history, rollback).
- Task cards show a small "Skills used" line. The Captain's team plan lists the skills each teammate will have.

## How we judge it

- Re-run the Complex v5 task (expense tracker) with skills on: cost at or below $8.00; always-on skill text under about 300
  tokens per agent.
- No new waits on the human caused by skills.
- Same or better quality: tests pass, QA and Critic find no new issues, the Demo works.
- Import test: one clean public skill and one planted bad skill; the bad one is flagged and never reaches an agent.
- Edit test: change a default skill; the new version is used and the old one can be restored.

## Changes while building

Checked in December 2026 in the engines' documentation, and by running Claude Code 2.1.351 and Codex CLI 0.177.4 against a
stand-in server. Gemini CLI and OpenCode were followed from their documentation only; they have not been run with this yet.

**Found to be a risk**

| Found | What Keelfleet does |
| --- | --- |
| Claude Code follows `allowed-tools`, `hooks` and other settings in a skill's header, and runs commands written as ``!`command` `` when a skill opens. That would widen permissions. | Copies carry only the name, description, license and text. Settings files for one engine are left out, and such commands become plain text. The scanner flags all of it. |
| An agent can edit files in its own worktree, so it could write such a header into its copy. Tried with the real CLI: a command then ran without asking. | `bin/skill-guard` runs before Claude Code opens a skill and compares the copy with what Keelfleet put there. A changed or unknown one stays closed. Claude agents also may not edit `.claude/` in their worktree. |
| Agents can write to `<project>/.keelfleet`, so also to the project library. | That folder is a copy to read. Agents get skills from `~/.keelfleet/skill-versions/`, and the list that counts is in `~/.keelfleet/skill-projects/`. Every version is checked against its hash before use. |
| A suggestion by an agent that names a link would make Keelfleet download something the agent chose. | Only the name is kept. The download starts when the human clicks **Fetch to read it**. |

**Done differently**

- **Other skills stay out.** Engines also load your personal skills, the project's own and bundled ones. Each costs tokens, and
  nobody approved them for the crew. Agents get only their assigned skills, unless you gave an agent every tool (Edit agent). To
  use one of your own, import its folder. For Gemini CLI, Keelfleet can only refuse to open the others, not hide them.
- **Claude Code plugins.** A plugin's skills can't be hidden without turning off the whole plugin, hooks included. When you use
  plugins, Claude agents get the fitting skill in the task brief instead.
- **Also in the brief:** agents that work in the project folder itself, engines whose command you replaced in `engines.json`, and
  old Claude Code versions. At most two skills are added per task.
- **Git ignore.** Each copy holds its own `.gitignore`. The shared ignore list would also have hidden new skills of yours in the
  main folder. A folder Keelfleet didn't make is never changed; on a name clash the copy is called `keelfleet-<name>`.
- **Pending skills** are kept as data in `~/.keelfleet/skill-holding/`, not as a status in `skills.json`, so no pending file can be
  opened or run by accident.
- **Downloads** come from GitHub only (skills.sh names point there), through git, without your git settings or logins. Nothing is
  checked out. Limits: 100 files and 1 MB per skill; links are refused.
- **The project's own skill** is called `project-guide`. While one is waiting or active, the Architect no longer gets
  `project-conventions`.
- **Serious warnings** must be ticked as read before Approve works.
- **Claude Code's own cost.** Once an agent has a skill, Claude Code adds about 450 tokens to describe its Skill tool. Usage
  shows that next to the number for the names and descriptions.

**Limits**

- The scanner finds known patterns. A clean result is no proof: read what you approve.
- "Skills used" is recorded in Chat. An agent in a terminal uses its skills, but Keelfleet can't see when.
- The re-run of the expense tracker has not been done, so the effect on cost and quality is not measured.

### Always-on text per role, as shipped

Estimated at four characters a token: Captain 68, Architect 73, Builder 60, Critic 61, QA 62.
