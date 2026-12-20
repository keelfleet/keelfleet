# Threat model

What Keelfleet protects, from whom, and where it can't. [SECURITY.md](../SECURITY.md) is the short version for users; [design-sandbox.md](design-sandbox.md) says how sandbox mode closes part of the gap.

Status words: **enforced** means a test shows it. **Filter** means it catches ordinary cases and can be evaded. **Planned** means it isn't built yet; nothing may call it a guarantee.

## What is worth protecting

1. Your user account: files, keys, sign-ins and anything that can run a program as you.
2. Keelfleet's admin token. Whoever has it can type into terminals, so it equals your account.
3. Agent tokens. Each one stands for a role, and so for what may be approved.
4. Your main branch and what is pushed from it.
5. The AI CLIs' sign-ins, and what they spend.
6. Keelfleet's state, logs and backups.

## Who is trusted

| Party | Trust |
| --- | --- |
| You, in the dashboard | Full |
| Keelfleet's server | Full: it runs as you, outside any sandbox |
| The AI CLIs (the programs) | Trusted not to be malicious, not trusted to check permissions correctly |
| The model inside an agent, and everything it writes | Untrusted: it can be misled by any text it reads |
| The project's files, its scripts, hooks and packages | As trusted as you say by opening the project |
| Imported skills, links, web pages, tool output | Untrusted |
| Other programs of your user | Can read your files anyway; they must not get more through Keelfleet |
| Web pages in your browser | Untrusted; they can send requests to `127.0.0.1` |

## Boundaries

| # | Boundary | What crosses it | Today |
| --- | --- | --- | --- |
| B1 | Browser or local program to the server | HTTP, WebSocket | Host is checked on every request. Origin is checked on every request that can change something, and on the WebSocket. `/api` and the WebSocket need the admin token, `/api/crew` an agent's token; the page's own files and `/health` need none. Enforced |
| B2 | Agent to the server | `crew`, with the agent's token | Role checked on the server for every command: enforced |
| B3 | Agent to your files and programs | Commands and file tools | Deny list, risk rating, script check: **filter**. In sandbox mode: enforced on macOS |
| B4 | Agent to agent | Worktrees, shared notes, `crew` | Own worktree and token. Files of others: **filter**. In sandbox mode, in a git project: enforced on macOS |
| B5 | Agent's files to the server | Git repositories, notes, logs that the server reads | The server must treat them as hostile input. See N01 |
| B6 | Agent's work to the main branch | Merge | Only with your approval, bound to what was reviewed |
| B7 | Agent to the network | Commands, the CLI's web tools | Asks first: **filter**. In sandbox mode only the hosts on the list: enforced on macOS |
| B8 | Skills and settings to the agent | Files the CLI loads | Approval of the exact version: enforced |

B5 is easy to forget. The server runs without a sandbox, so whatever it reads or runs from an agent's folder must not decide what the server does. Git is the main case: a worktree's `.git` file says where the configuration is, and configuration can name programs to run.

## Attacks considered

| Attack | Answer |
| --- | --- |
| A web page calls the local server, also by DNS rebinding | Token guard on `/api` itself, Host and Origin checks, no framing |
| A text in the repository tells an agent to send keys away | Filters today; no read access and no open network in sandbox mode |
| An agent approves its own request, or acts as another | Own token, role checks, identity that must match the folder |
| An agent changes its work after it was approved | Review and merge are bound to one commit; commits no review has seen, also a merge with changes of its own, are named before you merge |
| An agent puts other content under the name git gave reviewed work | The merge commit is made and checked before your branch moves to it. Spoiled content blocks the merge (a refusal, not a wrong merge); in sandbox mode on macOS stored content can't be changed |
| An agent's branch has a file where you keep one that git ignores, such as `.env` | The merge is refused and names the file |
| An agent plants a git config, hook or filter for the server to run | The server checks where a worktree's git folder is, runs no hooks, and refuses when a repository's settings name a program, unless you turn that on. What remains: settings changed in the moment between that check and git's own reading. Sandbox mode closes it, because the settings are read-only there |
| An agent writes a settings file that switches checks off | Those files are guarded; settings are stated on the command line |
| A skill hides instructions or programs | Approval of an exact version, rights removed, scan |
| A secret ends in a log, a backup or a commit | Masking, and a scan before merge and push: **filter**, known shapes only |
| An agent uses up the machine or your budget | Budget, process tracking, limits on sizes. An agent in a loop is held back: how often it may call `crew`, and how many questions, lessons, comments and tasks it may leave open ([`lib/quota.js`](../lib/quota.js)) |
| An agent's demo folder has a link where its packages should be | The last demo is ended and its folder gets another name before Keelfleet looks at it. A program that left the demo's process group isn't found, and can still write in the demo's folder. Links are not followed, and packages that are a link to somewhere else are refused |
| A branch moves while somebody reviews it | The request, the approval and the `PASS` name the full commit. One for another commit doesn't count, and new commits start the review again |
| A page shows an old state, and you press Approve | Every approval carries what was on the page. Without it, or with an old one, nothing happens |
| A dependency turns bad | One lockfile with checksums from one registry, install scripts only from a named package, few dependencies, pinned actions, an advisory check on every push |

## Outside the model

- Malicious software that already runs as your user. It can read `~/.keelfleet` as well as your keys.
- A flaw in the operating system, in an AI CLI or in git itself.
- What the AI provider does with what it is sent.
- Bad but honest code. Review and tests are for that.

## Without sandbox mode

Agents run as you. The checks read commands as text, so code written to hide what it does can still read whatever you can read. **Use Keelfleet without a sandbox only on repositories you trust.** For others, use sandbox mode, or a container or virtual machine.

## With sandbox mode, what remains

- The agent can read its AI tool's sign-in and any variable you let through, and can send what it reads to its AI provider or to a host you added. The proxy checks the host name, its address and the port. It can't see which account or which service behind that address gets the data.
- It can read every commit of the repository, also teammates' branches, and the repository's `.git/config`. Don't keep a password in a remote's address.
- On Linux it can change a teammate's branch that was created after its own start. A merge still takes only the exact commit that was reviewed.
- On Linux it can change the repository's object store. Each merge checks the content it uses, but a reviewer could have been shown something else, and the moment between check and merge stays open. On macOS what is stored can't be changed. What was pushed is safe.
- On macOS a server it starts on all addresses can be reached from your local network, so a computer there could fetch what the agent has read.
- Its work still ends in your main branch when you approve it, and runs with your rights when you run it yourself.
- The short question to an approver runs outside the sandbox, and contains text the agent wrote. That CLI gets no tools, and its answer is read as yes or no only. It could be talked into a wrong yes; the walls still hold then.
- Programs in your own `bin` folders and version managers can be read.
- A flaw in macOS, Linux or the CLI itself. The Linux form is not shown to hold until the job in CI has passed; the container form was never run.
