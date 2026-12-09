# Guide images

Screenshots and recordings for the user guide. Each image shows the demo repo `my-app` in `/tmp/flows-demo`, never a real project, path or token, and no T3 text, since T3 isn't configured.

## Screenshots: `npm run docs:capture`

[`scripts/docs-capture.ts`](https://github.com/adamTrz/agentflows/blob/main/scripts/docs-capture.ts) rebuilds the canvas, then redoes every file below from scratch: a fresh data folder and demo repo in `/tmp/flows-demo`, the simulator for the simulated runs, and the fake ACP agent from the tests (`test/fixtures/fake-acp`) as Claude and Copilot. So every take matches and spends no tokens. Rerun it after a UI change. It needs Chrome (set `CHROME` when it isn't at the macOS default path).

| Scene | Files |
|---|---|
| 1. First look | `01-home.png` |
| 2. Tour of `implement-chain` | `02-editor.png`, `02-step-settings.png`, `02-command-settings.png` |
| 3. A new flow | `03-new-flow.png` (empty), `03-not-ready.png` (one exit unwired), `03-new-flow-done.png` |
| 4. Readiness | `04-check.png` (`agentflows check implement-chain --runner` against the agents here, with T3 unset, so `check` prints one `models_not_checked` note in place of T3's model-cache warnings (#190); no page embeds it, since `readiness.md` quotes `check` as text), `04-substitution.png` (the Start dialog asks what to run a missing model on) |
| 5. Running a flow | `05-start-dialog.png`, `05-run-waiting.png` (a Human step waits), `05-run-done.png`, `05-transcript.png` |
| 6. Flows in your repo | `06-project-flows.png` (the project's flow next to the built-ins) |

The editor has no agents panel. Agent detection is the `agentflows agents` command, and the Start dialog's agent list. `agents` prints each agent's command line, which here would be the fake agent's test fixture path, so the guide's readiness page (in #186) shows a real `agents` run as text instead of an image.

The data folder is in `/tmp`, not `.sandbox/docs-home`, because the Start dialog prints its full path.

## Made by hand

`docs:capture` keeps these when it runs again, since they start with `rec-` or `real-`.

- `rec-03-new-flow.mp4` / `.gif`: building `fix-and-test` by drag and drop, wiring every exit until the badge reads Ready, then saving to the project. Recorded with the agent browser's recording tools (`preview_recording_start`/`_stop`), with idle frames cut by ffmpeg's `mpdecimate`.
- `rec-05-run.mp4` / `.gif`: starting a simulated `two-axis-review` run and watching it live on the canvas.
- `real-claude-run.png`: the one real run, `fix-and-test` on Claude (`--agent claude --model sonnet`) on the demo repo. Claude fixed the bug and added a test; it cost $0.16.

To redo a recording, run `npm run docs:capture` first so `/tmp/flows-demo` exists, then serve its data folder with T3 unset: `T3CODE_HOME=/tmp/flows-demo/data/no-t3 node src/cli.ts serve --port 4792 --root /tmp/flows-demo/data`. Encode at 1280 px wide (`-crf 30`) for the MP4, and 830 px at 8 fps for the GIF, so each file stays under about 2 MB.

## Still to record: the Copilot app canvas (scene 7)

These need someone to drive the Copilot desktop app with the agentflows extension loaded (`extensions/copilot`; `scripts/copilot-canvas-check.sh` sets it up). This session had no computer use, so Adam records them:

1. `rec-07-copilot-open.mp4`: ask the chat to open the canvas. It opens on the running `agentflows serve`.
2. `rec-07-copilot-run.mp4`: ask the chat to launch `two-axis-review` in mode `sim`, then watch it run live on the canvas.
3. `rec-07-copilot-answer.mp4`: answer a Human step from the chat, such as `implement-chain`'s "Implement it?".
4. `rec-07-copilot-edit.mp4`: open a flow on the canvas, edit a step's prompt, and save.

Use the same encoding as above. Keep your account name and real repos out of frame: open the session in `/tmp/flows-demo/my-app`.
