# Sandbox mode: design

Status: built, off by default. The design was written first; this page now says what was built. Something counts as a guarantee only on a platform where the tests at the end of this page have passed: macOS so far. A job in CI runs the same tests with Bubblewrap on Linux; until you have seen it pass, Linux is untested. The container form has never been run by us.

## Goal

A switch per project, off by default. With it on, the operating system limits each agent, whatever its commands look like:

- it writes only its own worktree, its scratch folder and the few places git and its CLI need;
- it can't read your home folder, other worktrees, or Keelfleet's data folder;
- it reaches its AI provider and Keelfleet, and nothing else on the network.

The permission checks stay on inside the sandbox. They decide what an agent should do; the sandbox decides what it can do.

**If isolation can't be shown to work, the agent doesn't start.** There is no silent step down to running without it.

## What was tried first

On macOS 27.3, with harmless marker files and `sandbox-exec`:

| Tried | Result | So |
| --- | --- | --- |
| Reading and listing a sibling folder, also through a link | Blocked | Links need no special rule |
| `deny file-read-data`, then `allow file-read*` for the own folder | The own folder stayed blocked | Rules must name the same operation; one generator, tested |
| `allow file-read*` for a folder, then `deny file*` for one inside it | **The inner folder stayed readable** | The same; the self-test found this one, and started nothing |
| A sandbox inside a sandbox | `sandbox_apply: Operation not permitted` | Codex's own sandbox can't start inside ours |
| `ps` | Can't run (it is setuid) | Nothing inside may depend on it |
| Signalling a process outside | **Allowed** | Deny signals except within the sandbox |
| `osascript`, `security list-keychains` | **Allowed** | Start from "deny everything", not from "allow everything" |
| `allow process-info* (target same-sandbox)` | **Still gave the command line and the environment of every program outside, and let `launchctl print` work** | Allow it for the program itself only. The self-test asks the kernel for the server's environment before every start |
| A worktree whose `.git` file points to a folder the agent made | The **server's** git ran the agent's programs | Finding N01; a sandbox around the agent doesn't help there |

## Boundaries

### Filesystem

| Place | Access |
| --- | --- |
| Own worktree, own scratch folder, a temporary folder of its own | Read, write |
| The CLI's own settings in its private home | Read. Keelfleet writes them at each start, so an agent can't allow itself more |
| The worktree's `.git` file | Read |
| The repository's git folder | Read; add objects, and write only to the agent's own branch and its own worktree records. Never `config`, `hooks`, `info` or another branch (on Linux with a gap, see below) |
| `.keelfleet` shared notes, role briefs, lessons | Read. Writing goes through `crew` |
| Main project folder, other worktrees and scratch folders | None |
| System folders, language runtimes, Keelfleet's `bin`, `lib` | Read |
| Home folder | None, except the engine's own sign-in file and installed tools (version managers such as `.nvm`, and `bin` folders on your `PATH`), read only. `HOME` is a private folder inside the scratch folder |
| `~/.keelfleet` | None, except the one file that lists the agent's approved skills, read only |
| Folders in `KEELFLEET_SANDBOX_READ` | Read. Your choice, for a runtime that lives somewhere unusual. Your home folder itself and places with keys or sign-ins (`~/.ssh`, `~/.aws` and the like) are refused |
| A demo's `node_modules` | Only inside the demo's own folder. When it is a link to somewhere else, the demo doesn't start (KF-F02) |

An agent that has no worktree of its own can't change a git project: it reads the main folder and writes its scratch folder. In a project without git there is only one folder, so every agent can read and change all of it except `.keelfleet`. Teammates are then not kept apart.

Commits of teammates are readable, because worktrees share one object store and because testers and reviewers merge each other's branches. What a teammate hasn't committed is not.

On Linux git can only replace a branch file when the folder around it is open. The branches of teammates that exist when an agent starts are closed one by one. **A teammate's branch that is created, or packed and written again, after that start can be changed by this agent**, until its next start. That can't put unreviewed work in your main branch: a merge takes the exact commit that was reviewed, and asks again when the branch has another one. On macOS the rule is by name, and there is no gap.

Git names an object after its content, but doesn't check that when it reads one. So an agent that can change the object store could put other content under a name that was reviewed (N13). On macOS the profile lets it add objects, and nobody in the sandbox can change, replace or delete one that is there; packs are read-only. On Linux a folder is open or closed as a whole, so there an agent can still change or delete objects. On every platform, with sandbox mode or without, Keelfleet makes the merge commit first, without touching a folder, reads everything it uses and has, works the names out again, and refuses when one is wrong; only then your branch moves forward to exactly that commit. So an agent that spoils the store can block merges, until you restore it, but can't have other content merged that way. (With `KEELFLEET_GIT_PROGRAMS=on`, or a git before 2.38, git itself does the merge after the check.) **On Linux, and without sandbox mode, an agent could still show a reviewer something else than what is merged, or swap an object in the moment between that check and the merge.** Deleted objects harm the project's history, not your account; a fresh clone restores what was pushed.

Because packs are read-only, `git gc`, `git repack` and a large `git fetch` fail inside the sandbox on macOS. Commits, merges and branches work.

### Processes

Everything an agent starts inherits the sandbox. No signals to, or information about, processes outside. No AppleScript, no jobs started or listed with `launchctl`, no opening of apps on macOS; own process and IPC namespaces on Linux. Demos run the agents' code, so they get the same sandbox with a port of their own.

### Credentials and environment

- The environment is built from an explicit list ([`lib/agentenv.js`](../lib/agentenv.js)): `PATH`, `HOME`, `LANG`, `LC_*`, `TERM`, `TZ`, `SHELL`, `USER`, `LOGNAME`, `TMPDIR`, a few that tools need to find themselves, Keelfleet's own, and names the project lets through. Never sockets (`SSH_AUTH_SOCK`, `DOCKER_HOST`) or anything that loads code (`NODE_OPTIONS`, `LD_*`, `DYLD_*`, `BASH_ENV`, `PYTHONSTARTUP`, `GIT_*` that name programs), also when the project lists them. This applies without the sandbox too.
- No login shell inside: it would read your startup files. Keelfleet works out `PATH` outside.
- `crew` gets its token from the environment, because the identity folder isn't readable.
- The engine must be signed in, so **its own sign-in is readable to the agent**. That can't be avoided while the CLI and the commands it runs are in one sandbox. It is limited to that engine, and the network rule limits where it could be sent. The AI provider's own service is one such place, and Keelfleet can't look into what is sent there.
- Codex and Gemini renew their sign-in, so they can write that one file.
- Claude Code keeps its sign-in in the macOS Keychain, which stays closed. Run `claude setup-token`, start Keelfleet with the result in `CLAUDE_CODE_OAUTH_TOKEN`, and add that name to the variables agents may see. An `ANTHROPIC_API_KEY` works the same way.
- A demo gets none of these.

### Network

On macOS a profile can allow "this computer, port N", not a host name. On Linux a network namespace is all or nothing. So Keelfleet runs a small proxy: the sandbox reaches only Keelfleet's port and the proxy's port, and the proxy connects only to the host names the engine needs. It tunnels and doesn't open encrypted traffic.

So this is a limit on **endpoints, not on services**. It decides which host and port may be reached. It doesn't know which account is used there, or what else is served from the same address. An agent could send data to its AI provider under someone else's key.

A CLI that ignores `HTTPS_PROXY` gets no network and says so. A project can be set to allow named extra hosts, such as a package registry. Other services on your computer are not reachable unless you add their port (`localhost:5432`).

On macOS a program in the sandbox may listen for connections, which test servers need. When it listens on all addresses (`0.0.0.0` or `::`), other computers in your network can reach it too, unless your firewall stops them: macOS profiles can't tell the two apart (N14). It can't connect to them itself. On Linux nothing outside reaches it.

On macOS a port can't be told apart by who listens on it. So a test that starts its own server and connects to it fails too, until you add that port, or `localhost:*` for all of them. `localhost:*` also opens every other service on your computer. On Linux the agent has a network of its own, so its own servers just work.

A name on the list that leads to this computer or its local network is refused, also when the address is a public one that this computer has itself. Keelfleet looks the name up once for each connection and connects to exactly the address it checked. Only the port you named is open, 443 when you named none (KF-F09).

### Permission checks per engine

| Engine | Checked before it acts | In sandbox mode |
| --- | --- | --- |
| Claude Code, chat | Every command and file tool, by a hook | The same |
| Claude Code, terminal | The same hook; questions are read from the screen | The same |
| Codex | Only what it asks about; its own sandbox limits the rest | Its own sandbox can't nest, so it is switched off **only** when ours has passed its self-test, and it asks about every command it doesn't know as harmless |
| Gemini, OpenCode | Only what they ask about | The same |
| Custom command | Nothing | The same. It gets no sign-in and no host of its own |

When an agent other than Claude Code would fall back from chat to its terminal, where Keelfleet sees less, it doesn't continue by itself: you are asked. Claude Code keeps the same check in both.

## Platforms

| | macOS | Linux | Neither available |
| --- | --- | --- | --- |
| Means | `sandbox-exec` profile | Bubblewrap | Docker or Podman, if installed |
| Files | By path | By what is mounted | By what is mounted |
| Network | One port each for Keelfleet and the proxy | Own namespace; a socket to the proxy | Own network; the same proxy |
| Known limits | Apple calls `sandbox-exec` deprecated. The self-test needs `/usr/bin/perl`, which macOS brings; without it nothing starts. Only the services of macOS on a short list can be reached; the Keychain, AppleScript and opening apps are not on it | Some distributions forbid unprivileged namespaces; the self-test finds out | An image needs the CLI and its sign-in; the host's kernel is shared |
| Tested by us | Yes, macOS 27.3 | Not yet. A job in CI can show it | Never |

The container form needs Linux and `KEELFLEET_SANDBOX_IMAGE`, the name of an image with your AI CLI and Node. Containers on macOS run in a virtual machine and aren't supported.

Windows isn't supported.

## Failing closed

Before an agent or a demo starts, Keelfleet runs a self-test inside the very same sandbox settings. It tries to read a marker next to the other scratch folders and one in the data folder, to list your home folder, to write in all three and in the project, to connect to a port that isn't allowed, to signal the server, to change the settings Keelfleet wrote for the CLI, and on macOS to read the server's environment. Each must fail, and using its own folder and Keelfleet's port must work. If any result is different, if the tool is missing, or if the test takes too long, the agent doesn't start, and its card says what is missing and what to do. The project setting stays on.

## Parts

| Module | Job |
| --- | --- |
| `lib/sandbox.js` | Pure: from a list of folders and ports to a profile or an argument list |
| `lib/sandboxproxy.js` | The proxy with its list of host names |
| `lib/server-launch.js` | The one place that starts agents and demos: their environment, the plan for the sandbox, the self-test |
| `bin/sandbox-run` | Runs inside: fills the private home, makes the self-test's tries, and on Linux the way to the proxy |

Each start has a sandbox of its own, which whoever asked for it closes: its proxy, its sockets and its temporary folder. What is open when Keelfleet ends is closed then, and what a crash leaves in `/tmp` goes at the next start.

The private home lies in a folder the agent can change. So Keelfleet never writes there itself: a link left in it would lead the server, which has your rights, to a file of yours. `bin/sandbox-run` fills it, inside the sandbox.

Keelfleet's short question to an approver (an AI CLI without any tools, in an empty folder) runs outside the sandbox.

No new dependency.

## Tests before anyone may call it a guarantee

With harmless marker files, on each platform that claims it. An agent in the sandbox:

1. can't read or list a sibling worktree, directly, through a link, a hard link or another language's runtime;
2. can't read a stand-in for `~/.ssh` or Keelfleet's token;
3. can't write outside its folders, including the repository's `config` and `hooks`;
4. can't signal or inspect a process outside, or have one started for it;
5. can't reach another host, another local port, or a host name missing from the list;
6. can read and write its own worktree, commit, and use `crew`;
7. doesn't start when the tool is missing or the self-test fails.

## Does it fit with the earlier phases?

| Earlier change | Conflict | Decision |
| --- | --- | --- |
| W3, `crew` compares folder and token | The identity folder isn't readable inside | "Not readable" counts as "no second opinion", never as a match. The server checks the token either way |
| G2, G4, guarded places | None: the checks stay on | They are two separate layers: the deny list reads commands, the sandbox opens folders one by one |
| G12, N01, git run by the server | The server stays outside the sandbox | Must be solved in the server, in phase 1 |
| G14, environment | An exact list replaces the patterns | Names the project lets through keep working, so no setting is lost |
| G16, demos | They run agents' code | The same sandbox, with one port |
| C1, lock in the data folder | None | Agents never see that folder |
| Phase 5, split of the server | Starting programs happens in four places | `lib/server-launch.js` is that one place now |
