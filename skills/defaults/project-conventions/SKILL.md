---
name: project-conventions
description: Draft this project's own skill (run, test, lint, layout, style) from its files. Use on the first task when there is no project-guide skill.
license: MIT
---
# Project conventions

Teammates lose time finding out how a project works. Write it down once, as a skill the human approves. Spend a few minutes
on this, after the task you were given, not before it.

## Find the facts
Read only files inside the project folder, from its own file list (`git ls-files`). Never the home folder or anything above the
project, and no personal settings of a tool or a package manager: they belong to the person, not to the project.
- README, CONTRIBUTING, the package or build file, CI workflow, linter settings.
- The folder list, and two or three typical source and test files.
- Take commands from the files. Run only the project's own test or lint command, and only if you need it anyway.

## Write the draft
Create `$KEELFLEET_SCRATCH/project-guide/SKILL.md`, under 60 lines:

```markdown
---
name: project-guide
description: How to run, test and lint this project, and its layout and style. Use when changing or testing code here.
---
# Project guide
## Commands      (run, test, one single test, lint, build: exact commands)
## Layout        (which folder holds what; where new code and tests go)
## Style         (only rules a linter doesn't enforce, each with a file that shows it)
## Watch out     (what breaks easily, generated files, what not to edit)
```

- State only what you saw in the files. Leave a section out when there is nothing to say.
- A new, empty project: write what the design decided, and nothing else.
- Never copy keys, passwords, addresses or personal names into it.

## Hand it in
`crew skill suggest "$KEELFLEET_SCRATCH/project-guide" --why "how to run and test this project"`

It waits for the human in the Skills view, and nobody uses it before they approve. Don't wait: carry on or end your turn.
