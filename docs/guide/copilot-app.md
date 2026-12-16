# The Copilot app canvas

The agentflows extension for the GitHub Copilot desktop app opens the Flows editor and the live run canvas in a panel next to the chat. With it, the chat's agent can also list, start, follow and answer runs for you. The runs still happen on the Flows runner, through `agentflows serve`, so the chat's agent never does the steps' work itself.

Screenshots of this page are still to come; [assets/README.md](assets/README.md#still-to-record-the-copilot-app-canvas-scene-7) lists them.

## What you need first

- **The GitHub Copilot desktop app**, signed in. The extension was tested with version 1.5.0.
- **Node 24 or newer**, and Flows installed: `npm i -g agentflows-studio@latest` ([Getting started](getting-started.md#install)).
- **git**, to get the extension. It isn't in the npm package yet, so it comes from the agentflows repo.

The commands below are for a macOS or Linux shell.

## Install the extension

The app loads extensions from `~/.copilot/extensions/`. You put the extension's folder there, then tell it how to start `agentflows serve`.

**1. Get the extension.** Clone the repo anywhere. This page uses `~/agentflows`:

```sh
git clone https://github.com/adamTrz/agentflows.git ~/agentflows
```

The extension is the folder `~/agentflows/extensions/copilot`. It holds `extension.mjs`, `lib.mjs` and `package.json`. You don't run `npm install` in it: the app supplies the Copilot SDK the extension imports.

**2. Link it into the app's extensions folder** as `agentflows`:

```sh
mkdir -p ~/.copilot/extensions
ln -s ~/agentflows/extensions/copilot ~/.copilot/extensions/agentflows
```

A link keeps the extension current when you `git pull`. A copy (`cp -R` instead of `ln -s`) works too, but you then have to copy it again after each update, and the copy needs its own `config.json`: the extension reads the one in the folder the app loads. Without it, opening the canvas fails with `serve_failed` and "was not found". The command in step 3 writes it where the app loads it, so it works for a link and a copy alike.

**3. Tell the extension how to start `agentflows serve`.** The app doesn't see your shell's PATH when you open it from the Dock, so a bare `agentflows` usually isn't found there. Write the full command into `config.json` in the extension's folder:

```sh
cat > ~/.copilot/extensions/agentflows/config.json <<EOF
{ "cli": ["$(command -v node)", "$(npm root -g)/agentflows-studio/dist/src/cli.js"] }
EOF
cat ~/.copilot/extensions/agentflows/config.json
```

Run it in the shell where `agentflows` works, so both paths point at your Node 24 and your global install. The file should show two absolute paths, such as `/Users/you/.nvm/versions/node/v24.11.0/bin/node` and `/Users/you/.nvm/versions/node/v24.11.0/lib/node_modules/agentflows-studio/dist/src/cli.js`. `config.json` is gitignored, so `git pull` leaves it alone.

**4. Restart the Copilot app**, or start a new session, so it loads the extension.

### Everything `config.json` can hold

```json
{ "cli": ["/path/to/node", "/path/to/agentflows"], "port": 4747, "root": "/path/to/data", "project": null }
```

| Field | Default | What it does |
|---|---|---|
| `cli` | `["agentflows"]` | The command that starts serve. The extension adds `serve --port <port>`, and `--root` and `--project` when you set them |
| `port` | `4747` | The port serve listens on |
| `root` | `~/.agentflows` | serve's data folder. The extension reads serve's API token from `server.token` here, so it must be the folder the running serve uses |
| `project` | the session's folder | The repo serve starts in |

The env vars `AGENTFLOWS_CLI` (a JSON array, or a space-separated command), `AGENTFLOWS_PORT` and `AGENTFLOWS_HOME` win over the file. A relative `root` or `project` is relative to the extension's folder.

When the first entry of `cli` is an absolute path to a file named `node`, the extension puts that folder first on serve's PATH, so serve and the agents it starts use that Node even when the app's default `node` is older. Any other first entry leaves PATH as it is.

### Install it for one repo only

Instead of step 2, copy the folder into that repo as `.github/extensions/agentflows/`, with its own `config.json`. The app loads it for sessions in that repo. Use one place or the other: with both, the app loads two copies.

The agentflows repo itself keeps the extension out of `.github/extensions/` on purpose: the app loads that folder for every session in the repo, worktrees included, and a worktree's copy has no `config.json`.

## Check that it works

1. In the Copilot app, start a new session on any repo.
2. Ask the chat: **"List the loaded extensions and their canvases."** You should see an extension named `agentflows` with a canvas named `Agentflows`.
3. Ask: **"Open the Agentflows canvas."** A panel opens beside the chat with the Flows home page: the flow cards and the runs table. If no `agentflows serve` is running on its port, the extension starts one, which can take a few seconds.

If the panel shows "Agentflows: not started" instead, the page says what went wrong and what to fix: see [Troubleshooting](#troubleshooting).

## Use it

You talk to the chat. The canvas panel is the same editor and run canvas as in a browser, so you can also click through it directly.

### Open a flow

Ask: "Open the two-axis-review flow on the Agentflows canvas." The agent opens the canvas with `flowId`, which shows that flow in the editor. "What flows do I have?" lists them with their inputs.

### Start a run

Ask, for example: "Run morning-digest in sim mode on this repo, then open its run."

- The agent calls `launch_flow` with the flow, its inputs and the mode, and gets back a run id.
- Without `sim`, the run uses real agents (Claude, Copilot, Codex) and spends tokens. Say "in sim mode" to try a flow first: the agents answer from a script.
- You can also name an agent ("on claude") and a model, which then runs every step.

To carry the conversation's work into the run, ask the agent to hand it off. It writes a brief in five sections (Goal, Done so far, Decisions made, Files and links, Open questions), shows you the flow, its inputs and the brief, and starts the run only after you say yes. The run's first agent step gets the brief as its incoming message, and the run page says "Started from a Copilot app conversation". Flows refuses an empty brief, one over 16,000 characters, and a brief for a flow that has an input named `message`; it tells the agent why and never cuts a brief.

### Answer a question

When a Human step waits on you, the run shows `needs you`. Either answer it on the canvas, or ask the chat: "What is the run waiting on? Answer it with nothing." The agent reads the question with `get_run`, then answers it with `answer_human`. Some choices need a reason, so give one with the answer.

### Follow the run

The canvas shows the run live: each step's status, the exits taken, and the transcripts ([Run a flow](running.md)). In the chat, "How is the run doing?" gets the status, the steps and any open questions. "Cancel the run" stops it.

### Everything the agent can do

| Action | Does |
|---|---|
| `list_flows` | The flows and their inputs. With `flowId`, that flow's whole file |
| `launch_flow` | Starts a run (`flowId`, `input`, and optionally `mode`, `agent`, `model`, `brief`). It runs on real agents unless you say `mode: sim` |
| `get_run` | A run's status, its steps, who runs it, and the questions it waits on |
| `answer_human` | Answers a Human step (`runId`, `choice`, and optionally `step` and `reason`) |
| `cancel_run` | Cancels a run |
| `validate_flow` | A saved or draft flow's readiness issues |
| `edit_flow` | Saves a whole flow to `personal` or `project` |

Links to runs that the agent posts in the chat leave out the API token, so the token stays out of the conversation. Open them from the canvas panel, or in a browser tab that already has Flows open.

## Troubleshooting

When the extension can't start or reach serve, the canvas opens an error page with an error code, the message, and what to fix. Fix it, then ask for the canvas again: after a failed start, the extension reads `config.json` again. The extension keeps the 20 error pages viewed most recently; an older one says "This error page has expired", so open the canvas again.

- **No `agentflows` extension in the list.** Check that `~/.copilot/extensions/agentflows` exists and holds `extension.mjs`: `ls ~/.copilot/extensions/agentflows/`. A link to a folder that moved or was deleted shows nothing. Then restart the app.
- **`serve_failed`, with "was not found".** The app couldn't run the first entry of `cli`, usually because there's no `config.json` and the app has no `agentflows` on its PATH. Do [step 3](#install-the-extension), and make sure both paths are absolute.
- **`serve_failed`, with "exited with code".** serve started and then stopped. Its output is in `agentflows-serve-<port>.log` in the OS temp folder (`$TMPDIR` on macOS, usually `/tmp` on Linux); the error message prints the exact path. The usual cause is serve's doctor failing in the app: an agent's command, such as `claude-agent-acp`, isn't on the app's PATH, or the app's `node` is older than 24 and `cli` doesn't name a `node` file. Fix what the log names, or start `agentflows serve` yourself in a terminal: the extension uses a serve that is already running on its port.
- **`token_refused`.** A serve is running on the port, but with a different data folder from `root`. Set `root` to that serve's data folder (serve prints it at start), or stop that serve and let the extension start its own.
- **`port_taken` or `port_busy`.** Something else holds the port, or a stuck serve doesn't answer. Stop it, or set another `port` in `config.json`.
- **`bad_config`.** `config.json` isn't valid JSON, or a field has the wrong type. The message names the field.
- **You edited `config.json` and nothing changed.** The extension reads it on first use, and again only after a failed start. Restart the Copilot app so it loads the extension again. A serve that is already running on the port keeps going and gets reused, so stop it first if you changed `cli`, `root` or `project`.
- **A run link from the chat opens a page that refuses you.** The link carries no token, and the page needs one. Open the run from the canvas panel, or in a tab that already has Flows open.
- **The project flows are from another repo.** One serve per port serves every session, and it starts in the folder of the first session that needed it. Stop that serve, and the next session that opens the canvas starts one in its own repo.

### Moving from `.github/extensions/agentflows`

The extension used to live at `.github/extensions/agentflows/` in the agentflows repo. After you pull, a link there holds only your old `config.json`, so the app loads no agentflows extension. Move it by hand:

```sh
cd ~/agentflows
mv .github/extensions/agentflows/config.json extensions/copilot/   # if you had one
rmdir .github/extensions/agentflows .github/extensions 2>/dev/null
rm ~/.copilot/extensions/agentflows && ln -s "$PWD/extensions/copilot" ~/.copilot/extensions/agentflows
```

`scripts/copilot-canvas-check.sh` does the same, and then walks through checks of the canvas in the app. It's meant for testing the extension from a checkout: it writes a `config.json` on port 4787 with the checkout's `.sandbox/home` as data folder, so run step 3 again afterwards for everyday use.

## Limits

- The canvas shows only in Copilot app sessions. A session started over ACP, such as a Copilot thread in T3 Code, doesn't get it.
- `edit_flow` to `project` saves into the repo serve started in, which may not be the session's repo (see the last troubleshooting item).
- The app's canvas API is experimental. When the app updates, the extension may need an update too.
- Without the extension, you can still open the link `agentflows serve` prints (`http://127.0.0.1:4747/#token=…`) in the app's Browser canvas. The chat's agent then gets none of the actions above.

Next: [reference](reference.md).
