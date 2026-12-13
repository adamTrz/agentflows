# The Copilot app canvas

The GitHub Copilot desktop app can show the Flows editor and the live run canvas in a canvas next to the chat. The Copilot agent in the chat can also start, follow and answer runs. Runs still go to the Flows runner through `agentflows serve`. The chat's agent only drives them and doesn't do the steps' work.

Recordings of this page are still to come; [assets/README.md](assets/README.md#still-to-record-the-copilot-app-canvas-scene-7) lists them.

## Install the extension

The extension is `extensions/copilot/` in the agentflows repo. It isn't in the npm package yet, so take it from a clone of [adamTrz/agentflows](https://github.com/adamTrz/agentflows):

- **In every session:** link or copy that folder to `~/.copilot/extensions/agentflows`.
- **In one repo:** copy it to that repo's `.github/extensions/agentflows/`. The app loads it for sessions in the repo. Use one or the other: with both, the app loads two copies, and each needs its own `config.json`.

The agentflows repo keeps it out of `.github/extensions/` on purpose: the app loads that folder for every session in a repo, worktrees included, and a worktree's copy has no `config.json`, since it is gitignored (#78).

An app launched from the Dock doesn't see your shell's PATH, so tell the extension how to start `agentflows serve`. Put the command in `config.json` in the extension's folder:

```json
{ "cli": ["/path/to/node", "/path/to/agentflows"], "port": 4747, "root": "/path/to/data", "project": null }
```

When the first entry of `cli` is an absolute path to `node`, the extension puts its folder first on serve's PATH, so serve and the agents it starts use that Node, even when the app's default `node` is older than 26. Any other first entry leaves PATH as it is.

`cli` defaults to `agentflows`, `port` to 4747, `root` to serve's default data folder, and `project` to the session's repo. The env vars `AGENTFLOWS_CLI`, `AGENTFLOWS_PORT` and `AGENTFLOWS_HOME` win over the file. The extension reads serve's API token from `server.token` in `root` on every use, so `root` must be the data folder the running serve uses; otherwise its actions fail with `token_refused`. Links the agent gets back in the chat leave the token out: open them from the canvas panel, or in a tab that already has the page open. In a checkout of agentflows, `scripts/copilot-canvas-check.sh` writes the file and walks you through the checks in the app.

If the extension can't start serve, for example because there's no `config.json` and the app can't find `agentflows`, the canvas opens an error page with the error and what to fix. (It keeps the 20 pages viewed most recently; an older one says it has expired.) Fix it, then open the canvas again: the extension reads `config.json` again after a failed start.

### Moving from `.github/extensions/agentflows`

Before #78 the extension lived at `.github/extensions/agentflows/`. After you pull, a link at `~/.copilot/extensions/agentflows` still points there, and the old folder holds only your gitignored `config.json`, so the app loads no agentflows extension. Run `scripts/copilot-canvas-check.sh`: it moves `config.json` to `extensions/copilot/` and points the link at the new folder. By hand:

```sh
mv .github/extensions/agentflows/config.json extensions/copilot/   # if you had one
rmdir .github/extensions/agentflows .github/extensions 2>/dev/null
rm ~/.copilot/extensions/agentflows && ln -s "$PWD/extensions/copilot" ~/.copilot/extensions/agentflows
```

## Use it

Ask the chat to open the Flows canvas. It uses the `agentflows serve` already listening on the port, or starts one, and shows its page. From there it's the same editor and run canvas as in a browser.

The chat's agent gets these actions:

| Action | Does |
|---|---|
| `list_flows` | The flows and their inputs. With `flowId`, that flow's whole file |
| `launch_flow` | Starts a run (`flowId`, `input`, and optionally `mode`, `agent`, `model`, `brief`). It runs on real agents unless you say `mode: sim` |
| `get_run` | A run's status, its steps, and the questions it waits on |
| `answer_human` | Answers a Human step (`runId`, `choice`, and optionally `step` and `reason`) |
| `cancel_run` | Cancels a run |
| `validate_flow` | A saved or draft flow's readiness issues |
| `edit_flow` | Saves a whole flow to `personal` or `project` |

For example: "Open the Flows canvas, then run two-axis-review in sim mode on this repo and tell me when it needs me."

To carry the conversation's work into a run, the agent writes a hand-off brief in five sections: Goal, Done so far, Decisions made, Files and links, Open questions. It shows you the flow, its inputs and the brief in the chat, and starts the run only after you say yes. The run's first agent step gets the brief as its incoming message, and the run page says "Started from a Copilot app conversation". Flows refuses an empty brief or one over 16,000 characters and tells the agent why; it never cuts one.

## Limits

- The canvas shows only in Copilot app sessions. A session started over ACP, such as one in T3 Code, doesn't get it.
- One `agentflows serve` per port serves every session. It starts in the folder of the first session that needs it, so a session in another repo sees the first repo's project flows.
- `config.json` is read on the extension's first use, and again after a failed start. After you edit a working one, reload extensions (ask the agent, or `/clear`).
- The app's canvas API is experimental. The extension is tested against the SDK that GitHub Copilot app 1.5.0 ships.

Next: [reference](reference.md).
