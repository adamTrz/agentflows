# agentflows canvas for the GitHub Copilot app

A canvas next to the Copilot chat that shows agentflows' live run canvas and flow editor, plus actions the
Copilot agent calls to drive flows. Runs go to the agentflows runner through `agentflows serve`; the chat's
agent only starts, follows and answers them.

| Action | Does |
| --- | --- |
| `list_flows` | The flows and their inputs; with `flowId`, that flow's whole JSON |
| `launch_flow` | Start a run (`flowId`, `input`, optional `mode`, `agent`, `model`, `brief`); returns the run id, its mode and its canvas URL |
| `get_run` | Status, steps, who runs it (`source` runner or sim, and its `agents`) and the questions a run waits on |
| `answer_human` | Answer a Human step (`runId`, `choice`, optional `step` and `reason`) |
| `cancel_run` | Cancel a run, on real agents or sim |
| `validate_flow` | Readiness issues of a saved flow (`flowId`) or a draft (`flow`) |
| `edit_flow` | Save a whole flow `to` `personal` or `project` |

Opening the canvas (optionally with `runId` or `flowId`) reuses the `agentflows serve` already listening on
the port, or starts one detached, and returns its `http://127.0.0.1:<port>` page.

## Starting a run from the conversation

`launch_flow` can carry this conversation's work into a run as a hand-off brief. Before it starts one, the
agent:

1. Writes the brief in these sections, with only what the run needs: **Goal**, **Done so far**, **Decisions
   made**, **Files and links**, **Open questions**.
2. Proposes the flow, its inputs and the brief in the chat.
3. Waits for the person's yes, and only then calls `launch_flow` with `brief`.

The run's first agent step gets the brief as its incoming message, after a header line saying it came from a
Copilot app conversation and was approved by the person. The run page says "Started from a Copilot app
conversation" and shows the brief. agentflows refuses an empty brief, one over 16,000 characters, and a brief
for a flow that has an input named `message`; the refusal comes back to the agent with the reason, and nothing
starts. agentflows never cuts a brief.

## Install

Step by step, with the checks and the common failures: [The Copilot app canvas](https://adamtrz.github.io/agentflows/guide/copilot-app) (`docs/guide/copilot-app.md` in the agentflows repo).

- **User scope**: copy this folder to `~/.copilot/extensions/agentflows`, so every session loads it. The npm
  package ships it with `install.sh`, which copies it there from the global install and writes `config.json`:
  `sh "$(npm root -g)/agentflows-studio/extensions/copilot/install.sh"`.
  To test a checkout of the agentflows repo, its `scripts/copilot-canvas-check.sh` links this folder there instead, and moves an old link
  (and its `config.json`) over from `.github/extensions/agentflows`.
- **Project scope, in another repo**: copy this folder to that repo's `.github/extensions/agentflows/`, with its
  own `config.json`. This repo keeps it out of `.github/extensions/` on purpose: the app loads that folder for
  every session in the repo, worktrees included, and a worktree's copy has no `config.json` (#78).
- **Plugin**: not packaged as an app plugin yet.

The app resolves `@microsoft/copilot-sdk/extension` to the SDK it bundles; nothing is installed here.
`package.json` pins the version it was tested against (the one GitHub Copilot.app 1.5.0 ships). The canvas
API is experimental, so check `canvas.d.ts` in the app bundle again when the app updates.

## Config

A Dock-launched app does not see your shell's PATH. Put the serve command in `config.json` here
(gitignored), or set the env vars, which win:

```json
{ "cli": ["/path/to/node26/bin/node", "/path/to/agentflows/src/cli.ts"], "port": 4747, "root": "/path/to/data", "project": null }
```

| Field | Env | Default |
| --- | --- | --- |
| `cli` | `AGENTFLOWS_CLI` (JSON array or space-separated) | `["agentflows"]` |
| `port` | `AGENTFLOWS_PORT` | `4747` |
| `root` | `AGENTFLOWS_HOME` | serve's default (`~/.agentflows`) |
| `project` | | the session's repo |

A relative `root` or `project` in `config.json` is relative to this folder.

When `cli[0]` is a node executable (an absolute path named `node`), serve starts with its directory first on
PATH, ahead of the app's PATH. serve's doctor and the agent adapters (`#!/usr/bin/env node`) run the first `node`
on PATH, so they get the Node that `cli` names even when the app's default `node` is older (#270). Any other
`cli[0]` (bare, relative, or a wrapper such as an `agentflows` bin) leaves PATH as it is.

serve needs its API token on every call (#130). The extension reads it from `server.token` in `root` on each
use, so `root` must be the data folder the running serve uses; if it is not, actions fail with
`token_refused` and name the file they read. The canvas panel's URL carries the token for the page. The
`canvasUrl` that actions return to the agent leaves it out, so the token stays out of the chat: open those
links from the canvas panel, or in a tab that already has the page open.

`scripts/copilot-canvas-check.sh` writes this file and walks through the in-app checks.

## Limits

- `launch_flow` runs on real agents (Claude, Copilot) on serve's runner unless it is given `mode: "sim"`, so a
  launch spends tokens. `agent` runs every step on that agent; without it, each step's model resolves through
  the agent config in the data folder, as `agentflows start` does. `model`, given with `agent`, runs every step on that model of that agent. Serve
  checks the agents and models before it starts, so a launch can take as long as an agent takes to open a session.
- `cancel_run` uses the one cancel route serve has for runner and sim runs. It asks the runner to cancel: the
  runner stops the run's agents, then marks the run cancelled, so `get_run` may show it running for a moment.
- One serve per port serves every session. It starts in the folder of the first session that needs it, so a
  session in another repo still sees the first repo's project flows, and `edit_flow` to `project` saves into
  that first repo.
- `config.json` is read on the extension's first use, and again after a failed start. After editing a working
  one, reload extensions (ask the agent to, or `/clear`).
- When serve can't be reached or started (no `config.json` and no `agentflows` on the app's PATH, a bad
  `config.json`, a taken port), the canvas opens an error page from the extension's own `127.0.0.1` port with the
  error and what to fix, and `open`'s status says the same to the agent. It keeps the 20 pages viewed most
  recently; an older one answers "This error page has expired", so open the canvas again.
- No zero-setup fallback is needed: without the extension, open the link `agentflows serve` printed (`http://127.0.0.1:4747/#token=…`) in the app's Browser canvas.
