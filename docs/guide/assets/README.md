# Guide images

Screenshots and recordings for the user guide. Each image shows the demo repo `my-app` in `/tmp/flows-demo`, never a real project, path or token, and no T3 text, since T3 isn't configured.

## Screenshots: `npm run docs:capture`

[`scripts/docs-capture.ts`](https://github.com/adamTrz/agentflows/blob/main/scripts/docs-capture.ts) rebuilds the canvas, then redoes every file below from scratch: a fresh data folder and demo repo in `/tmp/flows-demo`, the simulator for the simulated runs, and the fake ACP agent from the tests (`test/fixtures/fake-acp`) as Claude and Copilot. So every take matches and spends no tokens. The CLI and serve run in the demo repo, with `HOME` set to an empty `/tmp/flows-demo/home`, so no shot shows your own projects or installed skills. Stand-ins in `/tmp/flows-demo/bin` answer for `gh`, `agentflows checks` and the `claude` and `copilot` plugin lists. Rerun it after a UI change. It needs Chrome (set `CHROME` when it isn't at the macOS default path).

| Scene | Files |
|---|---|
| 1. First look | `01-home.png` |
| 2. Tour of `implement-chain` | `02-editor.png`, `02-step-settings.png`, `02-command-settings.png`, `02-subflow.png` (the Two-axis review subflow selected) |
| 3. A new flow | `03-new-flow.png` (empty), `03-not-ready.png` (one exit unwired), `03-new-flow-done.png` |
| 4. Readiness | `04-check.png` (`agentflows check implement-chain --runner` against the agents here, with T3 unset, so `check` prints one `models_not_checked` note in place of T3's model-cache warnings (#190); no page embeds it, since `readiness.md` quotes `check` as text), `04-substitution.png` (the Start dialog notes a missing declared skill and asks what to run a missing model on) |
| 5. Running a flow | `05-start-dialog.png`, `05-run-waiting.png` (a Human step waits; the summary card shows the question), `05-run-done.png`, `05-continue.png` (the Continue in… dialog), `05-transcript.png`, `05-permission.png` (a simulated `fix-and-test` run, from a project sim script, whose Fix step asks to run the tests; the question's dialog) |
| 6. Flows in your repo | `06-project-flows.png` (the project's flow next to the built-ins) |
| 7. Report a problem | `07-report.png` (the pop-up on a finished run) |
| 8. babysit-ci | `08-babysit-push.png`: a run on the fake Claude waiting at "Push this fix?". The demo repo is its own origin with a PR branch whose new test fails, and a `post-checkout` hook writes the fix the fake agent can't, so "Show the change" has a real diff |
| 9. Usage | `09-usage.png`: 30 days of history. Besides the fake Claude runs, it has 14 made-up runs over the last 26 days, copied from the `fix-and-test` run with new dates, tokens and agents. The three on Copilot report no cost, so they read unknown |
| 10. Share a flow | `10-share.png` (the Share dialog after **Copy to my-app**, for a personal `release-notes` flow that declares `changelog-style`, a skill in the empty home's `~/.claude/skills`, and `team-glossary`, which no folder has), `10-import.png` (the Import dialog reading the flow's export, after the personal flow and skill are removed as on a teammate's machine, with the skill ticked) |

The editor has no agents panel. Agent detection is the `agentflows agents` command, and the Start dialog's agent list. `agents` prints each agent's command line, which here would be the fake agent's test fixture path, so the guide's readiness page (in #186) shows a real `agents` run as text instead of an image.

The data folder is in `/tmp`, not `.sandbox/docs-home`, because the Start dialog prints its full path.

## Made by hand

`docs:capture` keeps these when it runs again, since they start with `rec-` or `real-`.

- `rec-03-new-flow.mp4` / `.gif`: building `fix-and-test` by drag and drop, wiring every exit until the badge reads Ready, then saving to the project. Recorded with the agent browser's recording tools (`preview_recording_start`/`_stop`), with idle frames cut by ffmpeg's `mpdecimate`.
- `rec-05-run.mp4` / `.gif`: starting a simulated `two-axis-review` run and watching it live on the canvas.
- `real-claude-run.png`: the one real run, `fix-and-test` on Claude (`--agent claude --model sonnet`) on the demo repo, with its own data folder (`/tmp/flows-demo/real`, `runtimeMode` `full-access`) so the real agents load. Claude fixed the bug and added a test; it cost $0.155. Shot with the Fix step open in History.

To redo a recording, run `npm run docs:capture` first so `/tmp/flows-demo` exists, then serve its data folder with T3 unset: `T3CODE_HOME=/tmp/flows-demo/data/no-t3 node src/cli.ts serve --port 4792 --root /tmp/flows-demo/data`. Encode at 1280 px wide (`-crf 30`) for the MP4, and 830 px at 8 fps for the GIF, so each file stays under about 2 MB.

## Still to record: the Copilot app canvas (scene 7)

These need someone to drive the Copilot desktop app with the agentflows extension loaded (`extensions/copilot`; `scripts/copilot-canvas-check.sh` sets it up). This session had no computer use, so Adam records them:

1. `rec-07-copilot-open.mp4`: ask the chat to open the canvas. It opens on the running `agentflows serve`.
2. `rec-07-copilot-run.mp4`: ask the chat to launch `two-axis-review` in mode `sim`, then watch it run live on the canvas.
3. `rec-07-copilot-answer.mp4`: answer a Human step from the chat, such as `implement-chain`'s "Implement it?".
4. `rec-07-copilot-edit.mp4`: open a flow on the canvas, edit a step's prompt, and save.

Use the same encoding as above. Keep your account name and real repos out of frame: open the session in `/tmp/flows-demo/my-app`.
