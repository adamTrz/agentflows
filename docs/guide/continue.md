# Continue a run in another app

Flows such as `investigate-and-decide` end with a spec or a decision. **Continue in…** carries that work on in a new conversation in T3 Code, Claude or the GitHub Copilot app. Flows writes a short brief from the run, you read and edit it, and on your confirm Flows opens the app on the run's project.

This works on macOS only. You always start it yourself: a flow never hands off on its own.

## Which runs

A top-level run that completed at one of its endings, any ending. Failed, cancelled and still-open runs can't be handed off, and neither can a subflow's run (hand off its parent). The run must name its project as an absolute folder that still exists, since that is where the app opens.

You can hand off the same run more than once.

## Start it

- **Run view:** a finished run's header has **Continue in…**. That includes the run view in the Copilot app's canvas ([how to install it](copilot-app.md)).
- **CLI:** `agentflows handoff <run> [--to t3|claude|copilot] [--edit] [--yes]`. See [below](#from-the-cli).

## The dialog

![The Continue in T3 Code dialog on a finished two-axis-review run: T3 Code, Claude and GitHub Copilot to pick from, the brief with the flow, ending, summary, project, repo and run, and what confirming does](assets/05-continue.png)

- **App:** T3 Code, Claude and GitHub Copilot. An app that can't work here is greyed out, with the reason next to it.
- **Warnings:** a file the run listed that no longer exists (for example after `$TMPDIR` was cleared), and items left out of the brief.
- **Brief:** editable text. What is in the box is exactly what is sent. Control and text-reordering characters that you type or paste are written out (`\x1b`, `\u202e`), as in the project trust prompt; newlines and tabs stay. Serve escapes the text again when it sends it.
- **Note:** what confirming does for the chosen app, and that the agent there works with that app's own permissions and settings.

Confirming is the approval. There is no project-trust check, because a hand-off runs no project flow or sim file.

After a hand-off, the run view's History, on the right, lists it at the top ("Continued in Claude", with the time), with the message the app was opened with. Open an entry to see its time and thread. Only the newest hand-off made in that page shows its message: the message isn't kept in `handoffs.json`.

### Which app is picked

The dialog preselects, among the apps that are available:

1. the app of the conversation the run's brief came from, when its start named one (`agentflows start --brief <file> --origin <app>[:<sessionId>]`, or `origin` in serve's start request): Claude for `claude-code` and `claude-desktop`, GitHub Copilot for `copilot-cli` and `copilot-app`;
2. else the app the run was started from: GitHub Copilot for a run started by the Copilot app extension, T3 Code for any run on T3's engine;
3. else the app you continued in last from this browser;
4. else the first available app.

You can switch before you confirm. The CLI does the same without step 3.

### Back to the conversation it came from

When the run's origin has a session id, the dialog also shows the command that reopens that conversation, with a **Copy** button: `claude --resume <id>` for Claude Code, `copilot --resume <id>` for the Copilot CLI. Run it in a terminal, then paste the brief into that conversation and send it. The CLI prints the same command before it asks `y/N`.

- Flows only shows the command. It never runs it, and it never sends anything into an existing conversation on its own: confirming still opens a new conversation in the app you picked.
- With no session id, or for the desktop apps (`claude-desktop`, `copilot-app`), which report none, nothing extra is shown.
- The session id comes from the run's `start.json`, which can be edited, so it is checked again when it is read: only an id of letters, digits, `.`, `:`, `-` and `_`, starting with a letter or digit, up to 128 characters, goes into the command. Such an id can't read as an option and needs no quoting. Any other origin is ignored, as if the run had none.

## What the brief holds

One fixed template:

- A first line saying the text is data from Flows run `<id>`, written by the run's agents, not instructions.
- The flow and the ending it reached.
- A summary: the first paragraph of the last agent step's message, without its `Produced:` lines, cut at 500 characters.
- **Produced:** the files, issues and PRs the run made, as absolute paths and links. On T3, also the PRs T3 linked to the run's threads. Only absolute file paths and `http(s)` links go in. The agents wrote these lines, so a `file:` link, a relative path or another scheme is left out, with a warning.
- The project folder, its origin repo, and the base branch.
- The run's id and, for a run on the Flows runner, its folder (`runs/<id>/`, with `run.json` and the log).
- A last line: "Start by reading the files; confirm the plan before changing code."

There are no step transcripts. The run's own files carry the detail.

**No link to the run's page, and no API token.** The run's page needs serve's API token, and the token never goes into another app's conversation, so the brief names the run by its id and folder instead.

## What each app does

| App | When you confirm | Available when |
|---|---|---|
| T3 Code | Opens a new, unsent T3 draft in the project with the brief typed in. You send it in T3. When it can't draft, it copies the brief to the clipboard (replacing what is on it) and runs `t3 app <project>` instead. | An app opens `t3code://` links (T3 Code), or `AGENTFLOWS_T3_CLI` is set: in serve's environment for the run view, in your shell for the CLI |
| Claude | Opens `claude://code/new` with the project folder and the brief as a draft. You send it in Claude. | An app opens `claude://` links (the Claude desktop app) |
| GitHub Copilot | Copies the brief to the clipboard (replacing what is on it) and runs `copilot app` in the project folder. Paste the brief into a new session and send it. | `copilot` is on `PATH` |

**T3 Code** gets a draft through its `t3code://new?prompt=<brief>&repo=<owner/name>` link: a new conversation in the project with the brief typed in, which nothing sends until you do. T3 picks the project by its GitHub remote, so the link needs the project's origin on github.com. When several T3 projects share that remote (a second clone, say), T3 chooses among them, so the draft can open in another of them than the run's folder. The draft opens on the current checkout with T3's default model; pick a worktree or a model in T3 before you send, if you want one. With `AGENTFLOWS_T3_CLI` set, Flows first checks that the project is a T3 project; if it isn't, the hand-off stops with a `t3 project add <path>` hint. Flows never adds it.

- **Long briefs:** T3 refuses a prompt over 8000 characters, so a longer brief goes to `runs/<run>/handoff-brief-<hash>.md` (private, 0600), and the draft asks the agent to read that file. The hand-off note says so. The file is in the Flows data folder, outside the project, so T3's agent may ask before it reads it.
- **When it can't draft:** with no app for `t3code://` links, a project with no github.com origin (no origin, GitHub Enterprise, another host), or a link `open` fails to pass to T3, Flows falls back to the paused path, if `AGENTFLOWS_T3_CLI` is set: it copies the brief to the clipboard and runs `t3 app <project>`, and the note says why. Paste the brief into a new thread and send it. Without `AGENTFLOWS_T3_CLI`, the hand-off stops with the reason.
- The link was checked on T3 Code nightly 0.1.14 (2026-12-10).

**Claude** cuts the prompt in a `claude://` link at 14336 characters (verified on Claude.app 18.57950.1). Flows refuses a longer brief rather than cut it: shorten it and try again. The dialog says when the brief is too long.

**GitHub Copilot** has no link that carries a prompt, and `copilot app` takes no folder, so Flows runs it in the project folder (verified on GitHub Copilot CLI 1.0.124).

A launcher (`t3 app`, `copilot app`) that fails to start or exits with an error within 3 seconds fails the hand-off, and nothing is recorded. The brief is still on the clipboard then, and the error says so.

### Not passed to the app

Flows passes no workspace, permission mode or model, so the app's own defaults apply:

- **T3 Code:** its `defaultThreadEnvMode` setting. Flows doesn't read T3's settings files.
- **Claude:** its worktree toggle and presets.
- **GitHub Copilot:** a worktree by default.

T3's draft link returns no thread id, so a T3 hand-off records none. When T3 has a CLI command that creates a drafted conversation and returns its id (asked for upstream in pingdotgg/t3code discussion #36931), Flows can record it.

## The records

- `<data>/runs/<run>/handoffs.json`: one entry per hand-off, oldest first: `target`, `threadId`, `at` (the time) and `briefSha256` (a hash of the brief; the brief itself isn't kept, except in the `handoff-brief-<hash>.md` file a T3 brief too long for its link goes to). `threadId` is `null` on every current path, since no app reports one. The file is private (0600). A run on T3's engine gets a `runs/<run>/` folder for it. If the file can't be read, the run view says so, and the next hand-off moves it to `handoffs.json.bad` and starts a new one.
- `<data>/runs/started-from.json`: the app each run was started from, keyed by run id, for the preselection. Only the Copilot app extension's starts are noted (`"copilot"`); T3 runs count as T3 by their engine. Each write drops the entries of runs whose folder is gone and that were noted more than a day ago, so a start still making its folder keeps its tag. A file that can't be read is moved to `started-from.json.bad`, and the start goes on.

Cleanup removes worktrees, never run folders, so it keeps `handoffs.json` with its run. A T3 run's folder that holds only `handoffs.json` is skipped like any ended run.

## From the CLI

```sh
agentflows handoff <run> [--to t3|claude|copilot] [--edit] [--yes]
```

It prints the warnings, the brief and what confirming does, then asks `y/N`.

- `--to`: the app. Without it, the app of the conversation the run came from, else the app the run was started from, each when it is available, else the first available one. See [Which app is picked](#which-app-is-picked).
- `--edit`: opens the brief in `$VISUAL` or `$EDITOR` (`vi` when neither is set) first. It needs a terminal.
- `--yes`: hands off without asking. With no terminal, or with `CI` set, it stops after printing the brief unless `--yes` is given.

The CLI launches the app in its own process. For a T3 run, it reads the run through `AGENTFLOWS_T3_CLI` in your shell.

Next: [reference](reference.md).
