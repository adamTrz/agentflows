# Continue a run in another app

Flows such as `investigate-and-decide` end with a spec or a decision. **Continue in…** carries that work on in a new conversation in T3 Code, Claude or the GitHub Copilot app. Flows writes a short brief from the run, you read and edit it, and on your confirm Flows opens the app on the run's project.

This works on macOS only. You always start it yourself: a flow never hands off on its own.

## Which runs

A top-level run that completed at one of its endings, any ending. Failed, cancelled and still-open runs can't be handed off, and neither can a subflow's run (hand off its parent). The run must name its project as an absolute folder that still exists, since that is where the app opens.

You can hand off the same run more than once.

## Start it

- **Run view:** a finished run's header has **Continue in…**. That includes the [Copilot app canvas](copilot-app.md).
- **CLI:** `agentflows handoff <run> [--to t3|claude|copilot] [--edit] [--yes]`. See [below](#from-the-cli).

## The dialog

- **App:** T3 Code, Claude and GitHub Copilot. An app that can't work here is greyed out, with the reason next to it.
- **Warnings:** a file the run listed that no longer exists (for example after `$TMPDIR` was cleared), and items left out of the brief.
- **Brief:** editable text. What is in the box is exactly what is sent. Control and text-reordering characters that you type or paste are written out (`\x1b`, `\u202e`), as in the project trust prompt; newlines and tabs stay. Serve escapes the text again when it sends it.
- **Note:** what confirming does for the chosen app, and that the agent there works with that app's own permissions and settings.

Confirming is the approval. There is no project-trust check, because a hand-off runs no project flow or sim file.

After a hand-off, the run view's header lists it ("Continued in Claude", with the time).

### Which app is picked

The dialog preselects, among the apps that are available:

1. the app the run was started from: GitHub Copilot for a run started by the Copilot app extension, T3 Code for any run on T3's engine;
2. else the app you continued in last from this browser;
3. else the first available app.

You can switch before you confirm. The CLI does the same without step 2.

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
| T3 Code | Checks that the project is a T3 project, copies the brief to the clipboard (replacing what is on it), and runs `t3 app <project>`. Paste the brief into a new thread and send it. | `AGENTFLOWS_T3_CLI` is set: in serve's environment for the run view, in your shell for the CLI. The run's project must also be a T3 project, which is checked only when you confirm |
| Claude | Opens `claude://code/new` with the project folder and the brief as a draft. You send it in Claude. | An app opens `claude://` links (the Claude desktop app) |
| GitHub Copilot | Copies the brief to the clipboard (replacing what is on it) and runs `copilot app` in the project folder. Paste the brief into a new session and send it. | `copilot` is on `PATH` |

**T3 Code** opens paused: nothing starts until you paste and send. The aim is to start the thread on `approval-required` at once, but `t3 thread start` has no flag to set the mode (verified on t3 v0.1.14-nightly.20261201.5550), so Flows opens it paused instead. If the project isn't a T3 project, the hand-off stops with a `t3 project add <path>` hint. Flows never adds it.

**Claude** cuts the prompt in a `claude://` link at 14336 characters (verified on Claude.app 18.57950.1). Flows refuses a longer brief rather than cut it: shorten it and try again. The dialog says when the brief is too long.

**GitHub Copilot** has no link that carries a prompt, and `copilot app` takes no folder, so Flows runs it in the project folder (verified on GitHub Copilot CLI 1.0.124).

A launcher (`t3 app`, `copilot app`) that fails to start or exits with an error within 3 seconds fails the hand-off, and nothing is recorded. The brief is still on the clipboard then, and the error says so.

### Not passed to the app

Flows passes no workspace, permission mode or model, so the app's own defaults apply:

- **T3 Code:** its `defaultThreadEnvMode` setting. Flows doesn't read T3's settings files.
- **Claude:** its worktree toggle and presets.
- **GitHub Copilot:** a worktree by default.

The T3 build checked (nightly 0.1.14) has no runtime-mode flag on `thread start`, and whether a build applies the project's default mode was not checked, so there is no minimum T3 version to name yet. When a build's `thread start` takes a mode, the T3 path can start the thread directly with the brief.

## The records

- `<data>/runs/<run>/handoffs.json`: one entry per hand-off, oldest first: `target`, `threadId`, `at` (the time) and `briefSha256` (a hash of the brief; the brief itself isn't kept). `threadId` is `null` on every current path, since no app reports one. The file is private (0600). A run on T3's engine gets a `runs/<run>/` folder for it. If the file can't be read, the run view says so, and the next hand-off moves it to `handoffs.json.bad` and starts a new one.
- `<data>/runs/started-from.json`: the app each run was started from, keyed by run id, for the preselection. Only the Copilot app extension's starts are noted (`"copilot"`); T3 runs count as T3 by their engine. Each write drops the entries of runs whose folder is gone and that were noted more than a day ago, so a start still making its folder keeps its tag. A file that can't be read is moved to `started-from.json.bad`, and the start goes on.

Cleanup removes worktrees, never run folders, so it keeps `handoffs.json` with its run. A T3 run's folder that holds only `handoffs.json` is skipped like any ended run.

## From the CLI

```sh
agentflows handoff <run> [--to t3|claude|copilot] [--edit] [--yes]
```

It prints the warnings, the brief and what confirming does, then asks `y/N`.

- `--to`: the app. Without it, the app the run was started from when it is available, else the first available one.
- `--edit`: opens the brief in `$VISUAL` or `$EDITOR` (`vi` when neither is set) first. It needs a terminal.
- `--yes`: hands off without asking. With no terminal, or with `CI` set, it stops after printing the brief unless `--yes` is given.

The CLI launches the app in its own process. For a T3 run, it reads the run through `AGENTFLOWS_T3_CLI` in your shell.

Next: [reference](reference.md).
