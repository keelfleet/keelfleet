# Design: Chat view for agents

> History: written before this was built, and kept for its reasoning. The [README](../README.md) describes how Keelfleet works now.

Status: built.

Goal: each agent can be shown as a clean chat instead of a raw CLI terminal. The agent's messages are chat bubbles. Tool calls and commands are small collapsible cards (command, files, result). Permission requests are real **Approve** / **Deny** buttons. The raw terminal stays available.

## 1. What each engine supports

Checked on Dec 18, 2026 against each CLI's `--help` and official docs, and, for Claude Code 2.1.351 and Codex CLI 0.177.4, by recording real sessions in an empty scratch folder. Gemini CLI and OpenCode are not installed on the test machine, so their rows come from the docs only.

| Engine | Structured mode | Messages and tool calls | Permission requests a host can answer | Resume | Verdict |
| --- | --- | --- | --- | --- | --- |
| Claude Code | `claude -p --input-format stream-json --output-format stream-json --verbose`, one long-lived process, one JSON object per line each way | Yes | Yes, with `--permission-prompt-tool stdio`: `control_request` / `control_response` on stdin and stdout | `--resume <session-id>` | **Chat** (verified) |
| Codex CLI | `codex app-server`: JSON-RPC over stdio (marked experimental). `codex exec --json` also exists, but can't ask for approval | Yes | Yes: `item/commandExecution/requestApproval` and `item/fileChange/requestApproval` | `thread/resume` with the thread id | **Chat** (verified) |
| Gemini CLI | `gemini -p --output-format stream-json` (output only). ACP mode (`--acp` / `--experimental-acp`) has `session/request_permission` | Yes (output only) | Headless: no. ACP: yes, but the reply format isn't documented | `--resume <id or index>` | **Terminal** for now |
| OpenCode | `opencode acp` (JSON-RPC over stdio) and `opencode serve` (HTTP API with an event stream) | Yes | Yes in both: options `once` / `always` / `reject` | ACP `session/load`, `session/resume` | **Terminal** for now; ACP adapter is the follow-up |
| Custom command, Shell | None | No | No | No | **Terminal** |

### Claude Code (verified)

Command, built from today's flags so every rule still applies:

```
claude -p --input-format stream-json --output-format stream-json --verbose \
  --permission-prompt-tool stdio --permission-mode acceptEdits \
  --allowedTools <the same list as today> --add-dir <project>/.keelfleet \
  --disallowedTools <the same deny rules for ~/.keelfleet> [--model <m>] [--resume <session-id>]
```

What the recorded sessions showed:

- **Sending a message**: one line on stdin, `{"type":"user","message":{"role":"user","content":"<text>"},"parent_tool_use_id":null,"session_id":""}`. The process stays alive between turns; a second message after the first `result` started a second turn in the same session.
- **Output lines**: `system`/`init` (has `session_id`, `cwd`, `model`, `tools`), `assistant` (content blocks `text`, `thinking`, `tool_use` with `id`, `name`, `input`), `user` (content block `tool_result` with `tool_use_id`, `content`, `is_error`), `result` (ends a turn: `is_error`, `result`, `session_id`, `total_cost_usd`, `permission_denials`), and `system` subtypes such as `permission_denied`, `api_retry`, `thinking_tokens`, plus `rate_limit_event`.
- **The allowlist still works**: `ls` (in the allowlist) ran without any request.
- **Permission requests**: without `--permission-prompt-tool stdio`, a command that needs approval is **denied automatically** (a `system`/`permission_denied` line, no request). With it, Claude sends
  `{"type":"control_request","request_id":"…","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"echo hi > hello.txt",…},"description":"…","permission_suggestions":[…],"blocked_path":"…","tool_use_id":"…"}}`
  and waits. Answering
  `{"type":"control_response","response":{"subtype":"success","request_id":"…","response":{"behavior":"allow","updatedInput":<the input>}}}`
  ran the command; `{"behavior":"deny","message":"…"}` came back to the agent as a `tool_result` with `is_error: true`, and nothing was written. No `initialize` message was needed.
- **Resume**: a new process with `--resume <session-id>` kept the same session id and remembered the earlier turn.
- **Not in `claude --help`**: `--permission-prompt-tool stdio` and the `control_request` format are what the Agent SDK uses. The public docs describe the SDK callback (`behavior`, `updatedInput`, `message`) but not the wire format. Keelfleet checks for the flags it needs and keeps recorded fixtures so a format change fails the tests, not the user.
- **Interrupt**: SIGINT ends the current turn (documented); SIGTERM leaves it unfinished.

### Codex CLI (verified)

`codex app-server` speaks JSON-RPC over stdio (without the `"jsonrpc"` field). The exact schema comes from `codex app-server generate-json-schema`, which matches the installed version.

- **Start**: `initialize` (with `clientInfo`), then the `initialized` notification, then `thread/start` with `cwd`, `approvalPolicy: "on-request"`, `sandbox: "workspace-write"` (the same policy Keelfleet uses for Codex today) and `model`. The response holds the thread id.
- **Sending a message**: `turn/start` with `threadId` and `input: [{ "type": "text", "text": "…" }]`. A message that arrives during a turn waits for `turn/completed`.
- **Events**: `item/started` / `item/completed` with item types `agentMessage` (`text`), `reasoning`, `commandExecution` (`command`, `cwd`, `status`, `aggregatedOutput`, `exitCode`), `fileChange` (`changes`: `path`, `kind`, `diff`), `mcpToolCall`, `webSearch`, `plan`; `item/agentMessage/delta` for streaming text; `turn/started`, `turn/completed` (status `completed`, `interrupted` or `failed`), `error`, `account/rateLimits/updated`.
- **Permission requests**: a JSON-RPC request from Codex, e.g. `item/commandExecution/requestApproval` with `itemId`, `command`, `cwd`, `reason`, `availableDecisions`. Keelfleet answers `{"id": <same id>, "result": {"decision": "accept"}}` or `"decline"`. Recorded: `accept` ran the command; `decline` marked it `declined` and wrote nothing. In the recording, `availableDecisions` was `accept`, an amendment and `cancel`, and did not list `decline`, though `decline` still worked. Keelfleet sends `decline` when it is listed and `cancel` (which also stops the turn) when it isn't.
- **Resume**: `thread/resume` with the stored thread id. Recorded: the same thread came back and remembered the earlier turn.
- **Interrupt**: `turn/interrupt`.
- `codex exec --json` was ruled out: it has no way for a host to answer an approval.

### Gemini CLI (docs only)

`gemini -p --output-format stream-json` emits `init`, `message`, `tool_use`, `tool_result`, `error` and `result` lines, but has no input stream and no way for a host to answer a permission request. ACP mode can ask for permission (`session/request_permission`), but its option kinds and reply format aren't documented, and the Gemini CLI site now says it "was replaced by Antigravity CLI on June 18th, 2026". Gemini agents stay in the terminal; revisit with ACP once the replacement settles.

### OpenCode (docs only)

`opencode acp` runs OpenCode as an ACP agent over stdio, with documented permission options (`once` / `always` / `reject`) and session load and resume. `opencode serve` offers the same through HTTP (`permission.asked` events, a reply endpoint). This is a good second adapter, but it can't be verified here (OpenCode isn't installed), so it stays in the terminal in this change. One ACP adapter could later serve both OpenCode and Gemini.

## 2. One internal event format

Each adapter turns its engine's lines into these events. The server stores them, the browser renders them, and nothing else needs to know which engine produced them.

```
{ id, at, agentId, type, ... }

type: "message"            role: "agent" | "you" | "keelfleet", text (Markdown)
type: "tool_call"          toolId, name ("Bash", "Edit", "commandExecution"…), title (one line: the command or file),
                           input (clipped), files (paths it touches, when known)
type: "tool_result"        toolId, ok (true/false), text (clipped output), exitCode, files
type: "permission_request" promptId (the entry in state.prompts), title, detail, routedTo, sensitive
type: "status"             state: "starting" | "working" | "idle" | "stopped", text
type: "error"              text, fatal (true when the agent stopped)
```

`lib/chat.js` holds the shared pieces (the format, clipping, Markdown-safe text). Each engine in `lib/engines.js` gets a `chat` adapter with:

- `supported(help)`: whether the installed CLI has what the adapter needs (for Claude: `--input-format` and `--permission-prompts`; for Codex: `app-server`). If not, the agent runs in the terminal and the chat says why.
- `command(ctx)` and `resumeCommand(ctx, sessionId)`: built from the same flags as the terminal command, so the allowlist, the `--add-dir` and the `~/.keelfleet` deny rules are always added.
- `parse(line, state)` → events, plus control actions: session id seen, turn started or ended, permission requested, rate limit hit.
- `send(text)`, `answer(request, allow)`, `interrupt()` → the lines to write.

Adapters are pure: they take lines and return events and lines, so they are unit-tested with recorded streams and no process.

| Engine event | Chat event |
| --- | --- |
| Claude `assistant` text block / Codex `agentMessage` | `message` (role agent) |
| Claude `tool_use` / Codex `item/started` for `commandExecution`, `fileChange`, `mcpToolCall`, `webSearch` | `tool_call` |
| Claude `tool_result` / Codex `item/completed` for those items | `tool_result` |
| Claude `control_request` `can_use_tool` / Codex `…/requestApproval` | `permission_request` (after routing, see §3) |
| Claude `system`/`init`, `result` / Codex `turn/started`, `turn/completed` | `status` (working, idle) |
| Claude `result` with `is_error`, `api_retry`, process exit / Codex `error`, `turn/completed` failed | `error` |
| Claude `thinking` blocks, Codex `reasoning` | not shown (the status says "Thinking…") |
| Claude `system`/`permission_denied` | `tool_result` (ok false) with the reason |

Subagent messages (Claude lines with a `parent_tool_use_id`) are folded into the card of the tool call that started them.

## 3. Permission requests and the security rules

A structured request goes through the same path as a terminal prompt does today. Only how it is detected and how the answer is delivered change.

1. The adapter's request becomes an entry in `state.prompts`, as `openPrompt` does today, with options **Allow** (`1`) and **Deny**. So it appears in "Needs you", the inbox, notifications, the status line and the heartbeat with no changes there.
2. **Routing** is unchanged: the project's policy decides between Captain and human, and a manager's own requests go to the human.
3. **Sensitive requests** go to the human only: `SECRETS.isSensitive` is checked over the tool name, the full input (command, file paths), the description and the blocked path.
4. **The Captain** answers with `crew allow <id> 1` / `crew deny <id>`, still checked by `CAPTAIN.captainMayAnswer` (open, routed to the Captain, not its own, not sensitive).
5. **The human** answers with the existing `/api/prompts/:id/answer`, now also from the buttons in the chat.
6. `answerPrompt` sends the answer through the adapter (`control_response`, or the JSON-RPC result) instead of key presses. Answering one request still answers every open request with the same key in the project, as today.
7. The **allowlist** and the **`~/.keelfleet` deny rules** are passed on the command line exactly as today, so Claude itself enforces them before any request reaches Keelfleet. Codex keeps its sandbox and approval policy.
8. If the agent stops, its open requests are closed, as today. Nothing is ever approved by default: no answer means no action.

Tests will prove:

- the structured Claude command still carries the allowlist, `--add-dir` and the deny rules, also with `engines.json` overrides;
- a request touching `~/.keelfleet` (a token file, `agent-tokens.json`) is marked sensitive, goes to the human, and the Captain's `crew allow` gets 403;
- a normal request goes to the Captain when the policy says so, and to the human when it doesn't;
- Approve from the chat makes the fake agent run the tool, and Deny makes it report a refusal;
- an agent's own `crew` token can't answer a request (only the Captain's or the human's).

## 4. Everything else keeps working

| Feature | In chat mode |
| --- | --- |
| `crew` commands | Unchanged: the agent runs `crew` through its tools, with the same environment (`KEELFLEET_AGENT_TOKEN`, PATH, identity file). |
| Briefing, `tell()`, checkpoints, Captain messages | `tell()` sends a user message through the adapter instead of typing into a terminal. Messages from Keelfleet show as small "Keelfleet" bubbles, so you can see what the agent was told. |
| Notes, memory, lessons, role files | Unchanged (files in the project). |
| Resume after restart | The session id (Claude) or thread id (Codex) is saved on the agent. Restart resumes it; if the CLI can't find it, the agent starts fresh with its briefing, as `lostConversation` does today. |
| Heartbeat, status line, "working" vs "idle" | Driven by turn start and end events, which is more accurate than watching terminal output. |
| "Needs you", notifications, inbox | Driven by `state.prompts` and `state.questions`, unchanged (see §3). |
| Usage limits | Claude `rate_limit_event` / errors and Codex `account/rateLimits/updated` set the same `limitHit`. |
| Stop, pause, restart, switch engine | Stop sends an interrupt, then ends the process. |
| Chat history | Kept per agent in `~/.keelfleet/logs/<agent>.chat.jsonl` (private, like terminal logs) and replayed when you open the chat; capped like the terminal history. |

## 5. Chat or Terminal

The terminal and the chat can't drive the same session at once: a structured process has no interactive screen, and an interactive CLI emits no events. So:

- Each agent runs in one **mode**: **Chat** (the default for Claude Code and Codex when the installed CLI supports it) or **Terminal** (always for Gemini CLI, OpenCode, custom commands and shells, and for Claude or Codex when `engines.json` overrides their `start` command).
- Each agent shows a **Chat | Terminal** toggle.
  - For a chat-mode agent, **Terminal** shows the live raw stream: the CLI's own stderr, and each event as a plain line. It also offers **Run in an interactive terminal**, which restarts the agent in its CLI's normal interface and continues the same conversation (`claude --resume <id>`, `codex resume <id>`). **Back to chat** does the reverse.
  - For a terminal-mode agent, **Chat** shows a note ("Gemini CLI runs in a terminal: Keelfleet can't read its messages yet") and a message box that types into the terminal, as **Message** does today.
- The **Developer view** gets a setting, "Open agents in: Terminal / Chat", defaulting to **Terminal**. The Simple view always opens the chat.

## 6. The UI

- **Simple view**: each teammate card gets **Chat**, which opens a chat panel: bubbles (agent on the left, you and Keelfleet on the right, smaller), tool cards (a `<details>` with the command or file as its summary; the result, exit code and files inside), and permission cards with **Approve** / **Deny** (disabled with "the Captain is handling it" when routed to the Captain; marked when sensitive). A message box at the bottom (Enter sends, Shift+Enter adds a line).
- **Developer view**: the agent tab's sub-tabs become Chat, Terminal, Changes, Notes, Role.
- **Auto-scroll** follows new events until you scroll up; a "New messages ↓" button brings you back.
- **Markdown**: a small renderer (`lib/chatmd.js`, shared with the browser) builds DOM nodes with `textContent` only: paragraphs, headings, lists, bold and italic, inline code, fenced code blocks, and links (`http`/`https` only, `rel="noopener noreferrer"`, opened in a new tab). Agent output is never put into `innerHTML`, so raw HTML in a message shows as text.
- Long outputs are clipped in the card (first and last lines) with **Show all**.

## 7. Tests

- **Adapter unit tests** (`test/chat-claude.test.js`, `test/chat-codex.test.js`) replay recorded streams from `test/fixtures/chat/`: the Claude and Codex sessions recorded for this design (with paths, ids and account details replaced), covering a message, an allowlisted command, an approved and a denied request, resume, and an error.
- **Markdown** (`test/chatmd.test.js`): every block type, and that `<script>`, `<img onerror>`, `javascript:` links and HTML entities come out as text.
- **End to end** (`test/chat.test.js`): a fake agent (`test/fake-structured.js`) that speaks Claude's stream-json protocol, run as a `claude` on the PATH. It checks: the briefing arrives as a message; tool calls and results appear as events; a permission request appears in "Needs you", is approved from the chat endpoint, and the fake agent then runs the tool; deny; the Captain route and the sensitive route (403 for the Captain); `crew` still works from inside the fake agent; restart resumes with `--resume <same id>`; a missing session starts fresh; the history survives a restart.
- **UI checks** in `test/ui.test.js`: the toggle, the panel, the message box, and no `innerHTML` in the chat code. Then a run in headless Chrome.
- The full suite runs under `caffeinate -i`.

## 8. Risks and open points

- **Claude's host permission protocol is undocumented** (the SDK uses it; the CLI's help doesn't list `--permission-prompt-tool`). Keelfleet checks for the flags it needs, falls back to the terminal if the first lines don't look right, and the recorded fixtures catch format changes.
- **`codex app-server` is marked experimental.** Same safeguards: the adapter reads only the fields it needs and ignores the rest.
- **Codex's sandbox and `crew`**: `crew` calls Keelfleet on `127.0.0.1`. The build must check that `crew` works from Codex's `workspace-write` sandbox. If network access is off there, Keelfleet allows localhost for the thread, or `crew` runs as an approved command.
- **Switching modes** (chat ⇄ interactive terminal) relies on both modes sharing a session id; the build must verify this for each CLI before offering the button.
- **Cost**: the same CLIs and sign-ins as today, no new network calls. Running a CLI in structured mode doesn't change how it is billed.
- **Not in this change**: streaming text as it is typed (whole messages and tool calls are shown as they finish; Codex deltas may be added), images, "Allow always" (only Allow and Deny), and ACP adapters for Gemini CLI and OpenCode.

## 9. As built

What the build settled, where it differs from or adds to the plan above.

- **Where things live**: the adapters are `lib/chat.js` (pure: lines in, chat events, writes and actions out); `lib/engines.js` gives each engine its chat fields (`chat`, `chatStart`, `chatResume`, `chatContinue`, `chatNeeds`); chat history is `lib/chatlog.js` (500 events per agent in memory, `logs/<agent>.chat.jsonl` with mode 0600, removed with the agent); the browser side is `lib/chatmd.js` (safe Markdown) and `lib/chatui.js` (the chat panel, used by the Developer view's Chat tab and the Crew drawer).
- **Who gets chat**: new Claude Code and Codex agents start in Chat; agents saved before this change have no mode and stay in the Terminal. The Developer view's **Open agents in** setting (Terminal by default) picks which tab opens first. **Switch to Chat** / **Switch to Terminal** restarts the agent and resumes the same conversation: Claude by session id (`--resume <id>`, and `--continue` going from the terminal to chat), Codex by thread id (`codex resume <id>`, and `thread/list` for the folder's newest thread going the other way).
- **Turning chat off**: `"chat": false` at the top of `~/.keelfleet/engines.json`, or `KEELFLEET_CHAT=off`. An `engines.json` that replaces an engine's `start` or `flags` without a `chatStart` keeps that engine in the terminal, so your own flags are never bypassed; a custom `chatStart` is also used for resuming.
- **Falling back**: the CLI's `--help` must list the structured flags (`app-server` for Codex) or the agent stays in the terminal with the reason shown. After starting, chat falls back to the terminal on its own when the protocol fails (Codex `initialize` or `thread/start` rejected), when the CLI prints more than 40 lines that aren't JSON before the first JSON line, when nothing structured arrives within 30 seconds of the first message (`KEELFLEET_CHAT_START_MS`), or when it exits before speaking the protocol. The agent's mode becomes Terminal, the reason is kept in `chatFallback`, the chat and the activity feed say so, and it resumes the same task.
- **Codex sandbox**: the thread uses the same policy as the terminal (`workspace-write`, approvals on request), with the project's `.keelfleet` folder added as a writable root (the terminal's `--add-dir`). Network stays off in the sandbox in both modes, so `crew` from Codex asks for approval, exactly as in the terminal.
- **Security, as tested** (`test/chat.test.js`): requests open in `state.prompts`, routed by the project policy; the Captain answers only through `crew allow/deny`, only requests routed to it, and gets 403 for a sensitive one (one that names Keelfleet's data folder or tokens); an agent token can't call `/api/prompts`; the chat command keeps `--add-dir`, `--permission-mode acceptEdits`, the short `--allowedTools` and the `--disallowedTools` deny rules; a request that is closed without an answer (the agent stopped, its engine changed) is denied to the CLI so it never waits.
