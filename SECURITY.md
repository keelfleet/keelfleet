# Security

Keelfleet can type into terminals on your machine, so security reports matter.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through GitHub: on the repository's **Security** tab, choose **Report a vulnerability**. Include steps to reproduce and the version or commit you tested. You will get a reply as soon as possible, and credit in the fix if you want it.

Fixes go into the latest release; older versions are not patched.

## What Keelfleet is designed to guarantee

- It listens on `127.0.0.1` by default and requires a random access token for the dashboard and API.
- A browser trades that token for a key of its own, which ends after 30 days without use and whenever the token changes. Keelfleet keeps only a hash of it. Neither is ever part of an address the server sees, except when you open an old `?token=` link.
- It refuses to listen for other machines unless you set `KEELFLEET_INSECURE_REMOTE=1`, because its own connection isn't encrypted.
- It answers only requests made to the name it is reached by (`localhost`, its bind address, `KEELFLEET_ALLOWED_HOSTS`) and refuses changes asked for by another site's page. Other pages can't show the dashboard in a frame.
- Its data folder (`~/.keelfleet`: the access token, agent tokens, state, terminal logs) is private to your user: folders `0700`, files `0600`.
- Agent tokens are kept only in `~/.keelfleet/agent-tokens.json`. They are never written to `state.json`, sent to the browser, or written into a project folder. An agent's identity for `crew` is kept in `~/.keelfleet/identities/`, not in its worktree.
- Claude Code agents are started with a short list of pre-approved commands (see the README); a command outside it asks first.
- Claude Code agents are started with deny rules for reading or editing the data folder, even when `engines.json` overrides their command.
- A command or file tool that touches a place on the deny list (below) is refused at once. Nobody is asked, and nobody can allow it.
- A permission request that mentions one of Keelfleet's tokens always goes to you; the Captain can't answer it. The same goes for a request Keelfleet rates as high risk (installs, downloads, inline code, deletes, writes outside the project), and for a command it can't read.
- Only routine commands are allowed without asking: reading inside the project, the project's tests, writing in the agent's own worktree or scratch folder, its own scripts there, and commits and `keelfleet/*` merges on its own branch. A chain needs every part to qualify. Installs, downloads, deletes and writes outside never do.
- Nobody on the team can approve a command that was cut off, or a long one they haven't been given in full.
- Keelfleet only stops processes it saw its own agents or demos start.
- A skill from outside reaches no agent before you approve it, and then only the exact version you read. Until then it is kept as data in the data folder, and nothing in it runs. Agents can suggest skills, never install or change them; a link they suggest is fetched only when you click.
- A skill grants no rights. What would (pre-approved tools, hooks, commands that run on opening) is left out of the copies agents get, and Claude Code opens a copy only while it is exactly what Keelfleet put there.
- The Demo installs packages only after you approve it, only what the lockfile names, and once per version of that lockfile. Installing runs the packages' own install scripts, as it would in your terminal. It never takes packages from an agent's folder, and keeps the ones it installed only while no file in them has changed. Like any Node program it also finds packages in the project's own `node_modules`, which agents without sandbox mode can change.
- Only you approve a top-level task and its merge into the main branch. A merge takes exactly the commits you were shown: when new ones came in, it stops and asks again.
- Keelfleet merges or pushes no agent's branch that has a recognisable key in any of its commits. When that search fails, nothing is merged or pushed either.
- No skill, project file or agent can change the risk rules, the deny list, the variables an agent may see, or the mode its CLI runs in.
- Variables that begin with `KEELFLEET_` are never passed on from your shell. An agent gets the few that Keelfleet itself sets for it, with the server's values.
- An approval counts only for what you were shown. Tasks, merges and demos that changed meanwhile, or a request that doesn't say what it approves, are refused. A reviewer's approval and a `PASS` count only with the commit they name, and only while that is the commit under review. One gap is known: a `PASS` that a reviewer posts while the work isn't in review still lifts their own `FAIL`.
- Preparing a demo deletes nothing through a link, and nothing outside the demo's own folder.
- Only one Keelfleet runs on a data folder at a time.
- `crew` speaks only for the agent that runs it: from a teammate's folder it refuses.
- The same deny list applies to the command of a demo, and git run by Keelfleet gets no secrets from your environment; a push gets a GitHub or GitLab token from it, to sign in. It runs no hooks, and refuses to work where a repository's own settings name a program (git-lfs is the exception), unless you set `KEELFLEET_GIT_PROGRAMS=on`.
- Each agent has its own token for `crew`, and Keelfleet checks its role on the server for every `crew` command.
- It never asks you for a model API key: each AI CLI signs in by itself. Keys in your shell's variables reach no agent and no file of Keelfleet unless you add the variable's name. Then the agent can read that key, and its CLI uses it to sign in. A key that turns up in text is covered by masking only, which knows common shapes (see below).
- Model names and paths that reach a command line are validated and quoted.
- Deleting a project's files removes the folder that was checked, or nothing.
- A restored backup is checked first. When it isn't whole, nothing happens. Then the agents are stopped. When one doesn't stop, your data stays as it was, and the message names who was stopped already.
- Document viewing is confined to the project folder.

Anything that breaks one of these is a vulnerability.

## What agents can and can't do

**Never, whoever says yes.** The list is in [`lib/denylist.js`](lib/denylist.js), with a test for every entry:

- SSH, GPG and cloud keys and sign-ins: `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.config/gcloud`, `~/.kube`, `~/.docker/config.json`
- sign-ins of tools: `~/.config/gh`, `~/.npmrc`, `~/.netrc`, `~/.pypirc`, `~/.git-credentials`, and those of the AI CLIs themselves
- keychains, password stores and managers (`pass`, `op`, `bw`), shell histories and browser profiles
- `.env` and `.env.*` files outside the agent's own folder, the main project folder included (`.env.example` and the like are fine)
- Keelfleet's own data folder, except the skills and playbooks in it

It covers shell commands (whatever program reads the file, with `~`, variables, wildcards, links and nested shells worked out), the scripts a command runs, and the CLI's file tools. With Claude Code it is asked before every command and file tool, also the pre-approved ones, through a hook and through its own deny rules. With Codex, Gemini and OpenCode it is asked when they ask for permission. What such a CLI runs without asking is only seen afterwards: Keelfleet then flags it on the agent's card and in the log. Codex's own sandbox limits writing and the network, not reading.

**Only with your OK:** installs, downloads, the network, deletes, inline code, and anything else outside the project. The Captain and leads answer only low-risk requests inside it.

**Without asking:** reading inside the project, its tests, and work in the agent's own folder and branch.

**Your environment.** Agents and demos get only the variables on a short list (`PATH`, `HOME`, language, terminal, and what common tools need to find themselves). If your AI tool signs in with a variable such as `ANTHROPIC_API_KEY`, or the project's tests need one, add its name under **Team settings**, per project. Sockets such as `SSH_AUTH_SOCK` and variables that load code, such as `NODE_OPTIONS`, `LD_PRELOAD` and `DYLD_*`, are never passed on, also when you add them. Keelfleet clears the others again after your login shell has run its startup files. Without sandbox mode, a shell that an agent's CLI starts later can read those files too, so keep secrets out of `.zshenv` and similar files that every shell reads.

**Secrets that turn up anyway.** What looks like a key (GitHub, GitLab, AWS, Slack, OpenAI, Anthropic, Google, Stripe, npm, Hugging Face, sign-in tokens, private keys) is replaced by `[masked …]` before Keelfleet stores or shows output, chat, notes, lessons, comments or skills. The agent's own CLI keeps its own history, which Keelfleet doesn't change. Before a merge or a push, every commit of the branch, merges, messages and files marked as binary included, is searched with the same patterns, and with gitleaks if you have it. A secret without a known shape is not recognised. Terminal colours inside a key don't hide it; other characters that don't show can. File names count too, also those of empty files, unless the name has a certain control character in it. Backups made by an older version can still have error messages in full; they are blanked when you restore one, and go as newer backups take their place. Those of a removed project stay in the saved state for up to a week.

**These checks are filters, not a sandbox.** They read commands and scripts as text. Code written to hide what it does, or a test file that `npm test` runs, can still read whatever your user can.

**Use Keelfleet on repositories you trust. Use sandbox mode or a container for untrusted code.**

### Sandbox mode

Off by default, per project, under **Team settings**. The operating system then limits each agent and each demo, whatever its commands look like: it changes only its own working copy and scratch folder, can't read your home folder, a teammate's working copy or `~/.keelfleet`, and reaches only Keelfleet, its AI provider and hosts you add. That rule is about hosts and ports, not about what is sent there. Before every start Keelfleet tries those walls, and if one doesn't hold, nothing starts.

| Platform | Needs | State |
| --- | --- | --- |
| macOS | nothing | Tested on macOS 27.3. Apple marks the tool it uses (`sandbox-exec`) as deprecated |
| Linux | the package `bubblewrap` | Not tried by hand. A job in CI tests it: look whether it passed before you rely on it |
| Linux without it | Podman or Docker, and `KEELFLEET_SANDBOX_IMAGE` | **Never tested by us** |

The short question Keelfleet asks an approver about a command runs outside the sandbox: an AI CLI without any tools, in an empty folder, whose answer counts only as yes or no.

What remains: an agent can read its own AI tool's sign-in, variables you let through and all commits of the repository, and could send them to its AI provider or to a host you added. On macOS other computers in your network can reach a server it starts. In a project without git, teammates share one folder. The full list is in the [threat model](docs/threat-model.md), the details are in the [design](docs/design-sandbox.md).

### Stronger isolation

For code or instructions you don't trust, run all of Keelfleet where there is nothing to find: a virtual machine, a dev container, or a separate user account on your computer.

- Give it a home folder of its own, with only the AI CLIs' sign-in. Don't mount your home folder, your SSH agent's socket or the Docker socket.
- Put a fresh clone of the project in it, and push from outside.
- Keelfleet listens on `127.0.0.1` only. From a virtual machine, reach it through a tunnel (`ssh -L 4777:127.0.0.1:4777 <machine>`) rather than opening it to the network: whoever has the link can type into your agents' terminals.
- If its network access can be limited, allow the AI provider and your package registry.

## What it can't guarantee

The check on imported skills looks for known risky patterns. A skill can pass it and still give bad advice, so read what you approve. An approved skill's scripts are rated like any script in the agent's folder (see below).

Agents run as your user, as if you ran the CLIs yourself. Keelfleet can only limit what they do through each CLI's own permission settings. An agent that is allowed to run any shell command can read anything your user can, including Keelfleet's tokens, if it hides that from the checks above: for example when you or the Captain approve such a command, when a CLI runs in a mode that skips approvals (such as Codex `--full-auto`), or when you widen the pre-approved commands in `engines.json`. Before a script the agent wrote runs without asking, Keelfleet reads it for anything that reaches outside: starting programs, the internet, deletes, outside paths, code built at run time. That is a filter for ordinary scripts, not a sandbox: code written to hide what it does could pass, as it could in a test file. The default list includes test runners and `git commit`, which run code from the project (tests, commit hooks) that the agent may have written; permission rules match a command's start, not its arguments. Remove those entries with `allowedTools` in `engines.json` if that matters to you. Review what you approve, and treat repository content an agent reads as untrusted input.
