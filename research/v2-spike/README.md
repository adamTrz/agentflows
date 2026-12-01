# v2 spike: agents without T3

Throwaway. It answers whether one ACP client can drive Claude Code and Copilot for a Flows agent step. Nothing here is product code.

Packages (exact pins, this folder only, not in agentflows' package.json):
- `@agentclientprotocol/claude-agent-acp` 0.113.0 (pulls `@agentclientprotocol/sdk` 2.12.0 and `@anthropic-ai/claude-agent-sdk` 0.3.331)
- `@agentclientprotocol/sdk` 2.12.0 (installed, not used: the client is about 60 lines of hand-written JSON-RPC)

Agents: `copilot --acp` (Copilot CLI 1.0.117), `claude-agent-acp` (uses the signed-in Claude Code account). All runs used a throwaway git repo in the session scratchpad with one file, `math.js`, holding a bug in `add`.

| Script | What it does |
| --- | --- |
| `submit-mcp.mjs` | stdio MCP server with one tool, `submit_output({exit, message})`, checked against an exit list; writes the accepted result to a file |
| `acp-run.mjs` | initialize, `session/new` with that MCP server, pick a model through config options, prompt, up to 2 correction prompts, then a cancel test |
| `acp-reload.mjs` | remember a word in one agent process, recall it from a new process with `session/resume` or `session/load` |
| `acp-modes.mjs` | lists modes and config options from `session/new`; sends no prompt |

Logs: `claude-acp.log`, `claude-cancel.log`, `copilot-acp.log`, `reload.log`, `modes.log`.

Run again: `npm ci` here, then for example `node acp-run.mjs <repo> haiku cancel -- $PWD/node_modules/.bin/claude-agent-acp`.
