# Chat for Gemini CLI and OpenCode: what their structured modes support

Checked in December 2026 from the published sources of Gemini CLI 0.74.1 and OpenCode 1.19.6 and the Agent Client Protocol (ACP) v1 documentation. **Neither CLI has been run against Keelfleet yet**: the adapter is tested with fake processes that copy these message shapes. Run the Chat section of [smoke-test.md](smoke-test.md) with a real sign-in before relying on it.

| | Gemini CLI | OpenCode |
| --- | --- | --- |
| Command | `gemini --acp` | `opencode acp` |
| Protocol | ACP v1: JSON-RPC 2.0, one message per line, over stdin and stdout | The same |
| Send a message | `session/prompt`; its response ends the turn | The same. One prompt at a time, so Keelfleet queues |
| Replies | `session/update` with `agent_message_chunk`, `tool_call`, `tool_call_update` | The same |
| Interrupt | `session/cancel` | The same |
| Permission | `session/request_permission`. The title is the complete shell command | `session/request_permission`. The command is in `rawInput.command` |
| Asks before commands by default? | Yes (`--approval-mode auto_edit` only skips edits) | **No.** Everything is allowed unless configured |
| Resume | `session/load`, which repeats the old messages (Keelfleet ignores the repeat) | `session/resume` |
| Model | `--model` | `session/set_model` |
| Decision | **Chat supported** | **Chat supported for version 1**, with the settings below |

## Why OpenCode needs extra settings

- OpenCode allows every tool by default. For its chat agents, Keelfleet sets `OPENCODE_PERMISSION` in that process only: commands, web access and folders outside the worktree ask. Your OpenCode config files are not changed. A permission set on a single OpenCode agent in your own config still wins over this.
- In 1.19.6, a request that comes from a subagent is dropped without an answer, so the agent would wait for ever. Keelfleet turns subagents (`task`) off in chat. The `question` tool is off too: agents ask with `crew ask`.
- Version 2 uses other names and a different format for permissions. Keelfleet can't be sure such a version would ask, so it refuses and uses the terminal.

OpenCode also has an HTTP server (`opencode serve`). ACP was chosen because it needs no open port and one adapter covers both CLIs.

## How Keelfleet uses it

`lib/acp.js` has the same interface as the Claude Code and Codex adapters. Permission requests go through the same rating and routing. "Always allow" is kept by Keelfleet: the CLI is only told "once" or "no". If the request's command can't be seen, it is rated high risk. If chat doesn't start (missing flag, wrong version, not signed in), the agent moves to the terminal and one line in its chat says why.

## Sources

- [ACP v1: tool calls and permissions](https://agentclientprotocol.com/protocol/v1/tool-calls), [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn), [sessions](https://agentclientprotocol.com/protocol/v1/session-setup)
- [Gemini CLI: ACP mode](https://geminicli.com/docs/cli/acp-mode/), and `packages/cli/src/acp` at [v0.74.1](https://github.com/google-gemini/gemini-cli/tree/v0.74.1/packages/cli/src/acp)
- [OpenCode: ACP](https://opencode.ai/docs/cli/acp/) (describes version 2), and `packages/opencode/src/acp` at [v1.19.6](https://github.com/anomalyco/opencode/tree/v1.19.6/packages/opencode/src/acp)
