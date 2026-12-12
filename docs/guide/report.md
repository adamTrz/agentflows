# Report a problem

When agentflows itself, or a flow it ships, does something wrong, **Report a problem** fills in a GitHub issue for [adamTrz/agentflows](https://github.com/adamTrz/agentflows/issues) for you. You read it, change it, and submit it on GitHub yourself.

Nothing is sent until you submit on GitHub. agentflows has no telemetry, and it doesn't post the issue for you: it only opens GitHub's issue form, filled in.

## Where to start it

- **From a run:** the run page's header has **Report a problem** next to **Run again** and **Edit flow**, on every run: running, paused, failed or finished. A run that "finished" but did the wrong thing is worth a report too.
- **From any other page:** the flow list, Usage, the editor, and a missing or broken flow each have **Report a problem** in the header. It reports with no run: the kind, what happened, the agentflows version and your OS.
- **From the CLI:** `agentflows report [run]`. See [below](#from-the-cli).

## The pop-up

![The Report a problem pop-up on a run: the warnings, the kind, a box for what happened, and Sent with the report, one checkbox per item: agentflows version, OS, engine, agents, flow id and version, declared skills, with Logs unticked](assets/07-report.png)

- **Kind:** "agentflows itself misbehaved" (the default), "a flow agentflows ships misbehaved", or "the agent did something wrong". The kind goes in as the first line of what happened ("Kind: …"), because GitHub's form leaves its own Kind dropdown empty. Pick the kind again on GitHub; it can't be pre-filled.
- **What happened:** your own words, up to 4000 characters. When you leave the box, agentflows scrubs it as it does the rest (a home path becomes `~`), and counts what it took out with the rest of the report. If scrubbing makes it longer than 4000 characters (a name becomes `<project>`), its end is cut and the pop-up says so.
- **Sent with the report:** one checkbox per item, each shown exactly as it will be sent. Untick anything you don't want to send.
- **Logs:** unticked to start with, since they may still hold private text. Tick them to see the scrubbed ends of the logs in an editable box, with what scrubbing took out ("3 paths, 1 token removed"). What you leave in the box is what gets sent. Logs can paraphrase or quote your prompts, inputs and files in their own words, which scrubbing can't catch, so read them before you include them.
- **Warnings**, always shown: check what you send for private information, since you are responsible for what you send. Check for your project or repo name before you submit.
- **Open on GitHub:** opens the issue form, filled in, in a new tab. Pick the kind in the form's Kind dropdown, add any screenshots or files, tick the form's own "I checked this report for private information" box, and submit.
- **Copy report:** copies the whole report as text at any time, with the logs when you've ticked them.

### Your own flows

For a flow agentflows didn't ship (one of yours, or a project's), the pop-up hides "a flow agentflows ships misbehaved" and says: "This flow is yours. Report it only if agentflows itself misbehaved (the runner, the app, a crash). Problems in the flow's prompts or your project's setup are yours to fix."

### When the report is too long for the link

GitHub's issue links stop working at about 8000 characters. If the report doesn't fit, the logs leave the link: **Open on GitHub** copies them to your clipboard, says so, and the issue's Logs field reads "Logs copied: paste them here". Paste them there. If the copy fails, the field says the logs were left out, and **Copy report** has them. If it still doesn't fit, the flow details, then what happened, then the environment are cut and marked `[cut: too long for the link]`.

## What is sent

Each item can be turned off:

- the kind and what happened
- the agentflows version and your OS
- for a run: the engine (Flows runner or T3 Code), the agents and their versions, the flow's id and version (and whether agentflows ships it), the failed step and its kind, the error, and the flow's declared skills
- the logs, only when you tick them: about the last 50 lines of the failed step's output (the agent's own messages and tool names, never its prompt or tool inputs), `log.jsonl` reduced to times, events, steps, statuses and errors, and `runner.log`

## What is never sent

The run's inputs, prompts, your flow files, serve's API token, environment variables, and the repo or project name as an item of its own. The one exception is a checkout of agentflows itself: when the project's origin is adamTrz/agentflows, its name is kept. Attachments are only what you add on GitHub.

## What is scrubbed

Before anything is shown, every item is scrubbed:

- serve's API token and secret-looking environment values (`TOKEN`, `KEY`, `SECRET`, `PASSWORD` and the like) become `<token>`
- the run's input values of 8 characters or more become `<input>`
- your home folder becomes `~`
- the project path is removed when agentflows knows it (an absolute `project` input on the run): the folder, links to its repo, the repo's path and the folder's and repo's names become `<project>`. With no such input, or with no run, check names yourself
- your OS user name becomes `<user>`
- anything that looks like a key or token (GitHub, GitLab, Slack and AWS keys, JWTs, private keys, `Bearer` values, cookies, passwords in links, long hex such as commit SHAs, long random-looking strings) becomes `<token>`

Paths and exact values are found in the spellings logs usually give them: JSON-escaped, URL-encoded, with a space as `%20`, `+` or `\ `.

A project or repo name isn't chased in every spelling it could take, such as inside a worktree or branch name, encoded, or as part of another word. **Check for your project or repo name before you submit.** You read the report before it goes anywhere: scrubbing helps, but what you send is your call.

## From the CLI

```
agentflows report [run] [--what <text>] [--kind agentflows|flow|agent] [--logs] [--copy]
```

It builds the same report as the pop-up, prints it with the link on stdout (its advice, such as to check for names, goes to stderr, so `agentflows report > report.txt` holds only the report), and opens the link in your browser when there is one (macOS `open`, or `xdg-open` on Linux with a display). It never opens one with no terminal, with `CI` set, or with `AGENTFLOWS_NO_BROWSER` set.

- `run`: a run id, from the Flows runner or T3. Leave it out to report with no run.
- `--what`: what happened. On a terminal it asks when you leave it out.
- `--kind`: `agentflows` (the default), `flow` (only for a flow agentflows ships; refused for your own) or `agent`.
- `--logs`: adds the scrubbed logs.
- `--copy`: macOS only. Copies the logs when they don't fit in the link, else the whole report.

Logs that don't fit in the link are printed with the report, so you can paste them on GitHub.
