# The Copilot app canvas

The GitHub Copilot desktop app can show the Flows editor and the live run canvas in a canvas next to the chat. The Copilot agent in the chat can also start, follow and answer runs. Runs still go to the Flows runner through `agentflows serve`. The chat's agent only drives them and doesn't do the steps' work.

Recordings of this page are still to come; [assets/README.md](assets/README.md#still-to-record-the-copilot-app-canvas-scene-7) lists them.

## Install the extension

The extension is `.github/extensions/agentflows/` in the agentflows repo. It isn't in the npm package yet, so take it from a clone of [adamTrz/agentflows](https://github.com/adamTrz/agentflows):

- **In every session:** link or copy that folder to `~/.copilot/extensions/agentflows`.
- **In one repo:** copy it to that repo's `.github/extensions/agentflows/`. The app loads it for sessions in the repo.

An app launched from the Dock doesn't see your shell's PATH, so tell the extension how to start `agentflows serve`. Put the command in `config.json` in the extension's folder:

```json
{ "cli": ["/path/to/node", "/path/to/agentflows"], "port": 4747, "root": "/path/to/data", "project": null }
```

`cli` defaults to `agentflows`, `port` to 4747, `root` to serve's default data folder, and `project` to the session's repo. The env vars `AGENTFLOWS_CLI`, `AGENTFLOWS_PORT` and `AGENTFLOWS_HOME` win over the file. The extension reads serve's API token from `server.token` in `root` on every use, so `root` must be the data folder the running serve uses; otherwise its actions fail with `token_refused`. Links the agent gets back in the chat leave the token out: open them from the canvas panel, or in a tab that already has the page open. In a checkout of agentflows, `scripts/copilot-canvas-check.sh` writes the file and walks you through the checks in the app.

## Use it

Ask the chat to open the Flows canvas. It uses the `agentflows serve` already listening on the port, or starts one, and shows its page. From there it's the same editor and run canvas as in a browser.

The chat's agent gets these actions:

| Action | Does |
|---|---|
| `list_flows` | The flows and their inputs. With `flowId`, that flow's whole file |
| `launch_flow` | Starts a run (`flowId`, `input`, and optionally `mode`, `agent`, `model`). It runs on real agents unless you say `mode: sim` |
| `get_run` | A run's status, its steps, and the questions it waits on |
| `answer_human` | Answers a Human step (`runId`, `choice`, and optionally `step` and `reason`) |
| `cancel_run` | Cancels a run |
| `validate_flow` | A saved or draft flow's readiness issues |
| `edit_flow` | Saves a whole flow to `personal` or `project` |

For example: "Open the Flows canvas, then run two-axis-review in sim mode on this repo and tell me when it needs me."

## Limits

- The canvas shows only in Copilot app sessions. A session started over ACP, such as one in T3 Code, doesn't get it.
- One `agentflows serve` per port serves every session. It starts in the folder of the first session that needs it, so a session in another repo sees the first repo's project flows.
- `config.json` is read on the extension's first use. After you edit it, reload extensions (ask the agent, or `/clear`).
- The app's canvas API is experimental. The extension is tested against the SDK that GitHub Copilot app 1.5.0 ships.

Next: [reference](reference.md).
