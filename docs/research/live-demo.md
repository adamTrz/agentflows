# Live demo in the browser: research (#91)

**Question.** Can the Pages site (#90) host a live demo where a visitor builds a flow in the real editor and runs it with simulated agents, all in the browser, with no `serve` and no install?

**Answer: yes, with one new piece.** The editor, validation and the interpreter (`src/runtime/interpreter.ts`) already run in the browser, or are plain JS. The sim *runner* does not. It is a detached Node process that keeps its journal and its answers in files and runs commands with `/bin/sh`. The demo needs a **demo host** (a small in-browser stand-in for the runner's `src/runner/host.ts`) and a fake API in place of `fetch`. The rest of this note uses "demo host" for the new piece and `host.ts` for the runner's. **Effort: M.**

Sources: this repo at `main` (`9793bad`). Read only; nothing was built or run.

## 1. The `/api/*` calls `web/` makes

The client goes through `call()` in `web/src/api.ts:32-39`, plus one `EventSource` (`web/src/api.ts:61-65`). The one other client is `fileUrl` (`web/src/outputs.ts:4`), which builds `/api/file` URLs. `Inspector.tsx` uses it at 6 call sites: a bare `fetch` (`web/src/Inspector.tsx:397`), the markdown link rewrite (`:298`) and the `img`/`video`/`a` outputs (`:407-414`).

| Call | Route | Server code | Demo |
|---|---|---|---|
| `settings` | `GET /api/settings` | `src/server/server.ts:510-524` | **Needed.** Return a fixed fake (see §4). |
| `setProject` | `PUT /api/settings` | `src/server/server.ts:526-535` | Hide the control. |
| `setDefaults` | `PUT /api/settings/defaults` | `src/server/server.ts:537-555` | Hide the control. |
| `flows` | `GET /api/flows` | `src/server/server.ts:557-563` | **Needed.** Built-in `flows/*.flow.json` plus the visitor's saved ones. |
| `save` | `PUT /api/flows/:id?to=` | `src/server/server.ts:565-577` | **Needed.** `validateFlow`, then write to browser storage, then `checkReadiness`. |
| `readiness` | `POST /api/flows/:id/readiness` | `src/server/server.ts:579` | **Needed.** Just `checkReadiness(body, library)`. |
| `runnerNotes` | `POST /api/flows/:id/runner-notes` | `src/server/server.ts:580-593` | Not called. It only runs in runner mode (`SkillNotes`, `web/src/App.tsx:883`). |
| `compiled` | `GET /api/flows/:id/compiled` | `src/server/server.ts:595` | Optional. Return 404, or compile in the browser (§3). |
| `install` | `POST /api/flows/:id/install` | `src/server/server.ts:596-605` | Hidden. The button shows only with `t3Cli` (`web/src/App.tsx:761`). |
| `start` | `POST /api/flows/:id/runs` | `src/server/server.ts:606-718`, sim branch `:707-717` | **Needed**, sim mode only. |
| `runs` | `GET /api/runs` | `src/server/server.ts:720-733` | **Needed.** The run list. |
| `run` | `GET /api/runs/:id` | `src/server/server.ts:734`, `getDetail` `:297-321` | **Needed.** |
| `watchRun` | `GET /api/runs/:id/events` (SSE) | `src/server/server.ts:864`, `streamRun` `:919-942` | **Needed.** A callback on each journal change, in place of `EventSource`. |
| `answer` | `POST /api/runs/:id/answer` | `src/server/server.ts:736-742`, `src/server/run-source.ts:73-82` | **Needed.** Answers a Human step. |
| `cancel` | `POST /api/runs/:id/cancel` | `src/server/server.ts:743-752` | Nice to have. |
| `transcript` | `GET /api/runs/:id/transcript/:step` | `src/server/server.ts:735` | Sim runs keep no transcript, so 404, as now (`src/server/sim-runs.ts:5-14` sets no `transcript`, and `run-source.ts:88-92` gives 404). |
| `usage` | `GET /api/usage` | `src/server/server.ts:755` | Return `{ available: false, runs: [] }`. |
| file | `GET /api/file?path=` | `src/server/server.ts:866` | Hide the output links. A sim run writes no files. |

**The demo needs 9 calls:** settings, flows, save, readiness, start (sim), runs, run, run events, answer. Cancel and usage are cheap extras.

## 2. What runs in the browser and what is Node-only

**Already browser-safe.**
- `src/model/validate.ts`: in today's bundle; `checkReadiness` is imported by `web/src/App.tsx:14`. It imports only `./flow.ts` (`src/model/validate.ts:1`).
- `src/model/flow.ts` and `src/model/run.ts`: in today's bundle, imported throughout `web/src`. `run.ts` imports only types (`src/model/run.ts:4`).
- `src/server/run-source.ts`: **not** in today's bundle: its three `web/src` imports are `import type` (`web/src/api.ts:5`, `web/src/Inspector.tsx:10`, `web/src/transcript.ts:3`), so Vite erases them. Its only import is `../model/run.ts` (`:3`), so adding it pulls in nothing Node-only. The demo would be the first to bundle it. `createRunSource` (`:51`) is the existing adapter seam, and its answer check (`:73-82`) can be reused as is.
- `effect` (the runner's only runtime dependency, `package.json`) runs in the browser.

**The interpreter.** `src/runtime/interpreter.ts` is plain JS that uses only the globals `T3`, `Effect`, `Schema` and `Option` (`:1-8`). Two parts touch Node:
- Command nodes call `runShell` → `exec` (`:13-19`, `:136-149`). In the runner build, `runShell` is swapped for `spawn("/bin/sh")` with process groups (`src/runtime/runner-shell.js:9-48`).
- `flow.worktree` runs `git worktree add` through `runShell` (`:220-243`). Only `implement-chain` sets it (`flows/implement-chain.flow.json:35`).

**Node-only. This is the gap.**
- `src/compiler/compile.ts`: reads the interpreter text with `readFileSync` (`:7`, `:9`), loads libraries from disk (`:57-66`), and hashes with `node:crypto` (`:1`, `:85`). The compile logic itself (`:102-136`) is pure string work.
- `src/sim/run.ts`: `sleep` from `node:timers/promises` (`:4`), `sim.json` through `fs` (`:51`, `:56`), and `startSim` → `spawnRunner` (`:54-58`). `simBackend` (`:23-48`) is pure apart from `sleep`.
- `src/runner/runner.ts`: `spawnRunner` starts a detached `node cli.ts run` process (`:76-82`) with pid locks (`:26-54`).
- `src/runner/host.ts`, the T3 primitives:
  - the journal is `log.jsonl` + `run.json` on disk (`openJournal` `:126-137`)
  - Human answers are found by polling `answers/<step>.json` every 250 ms (`ask` `:437-454`, written by `answerQuestion` `:598-606`)
  - cancel polls `cancel.json` (`:526-529`)
  - agent slots are lock files (`agentSlot` `:219-252`) and transcripts are `appendFileSync` (`:377`)
  - worktrees use `git` through `execFile` (`:257-286`)
  - the workflow is loaded by `import()` of a file URL with globals set first (`loadWorkflowFile` `:515-524`)
- `src/server/server.ts`: `node:http`, `node:sqlite`, `child_process` (`:3-8`). `summarizeRun` (`:64-90`) is pure but sits in this Node module.

**Two gaps that matter for the demo's design:**
1. **Sim runs still run real commands.** The Start dialog says so: "Simulate (scripted agents, real commands)" (`web/src/hostText.ts:21`). `SimScript.commands` is declared for canned results (`src/sim/run.ts:15-16`), but nothing reads it. `grep` finds no other use.
2. **A new flow has no sim script.** `simBackend` throws `sim script has no answer for agent "<id>"` (`src/sim/run.ts:32`). The server falls back to `{ agents: {} }` when no file exists (`src/server/server.ts:707-709`). So a flow the visitor builds would pause at its first agent node.

## 3. The seam

**A build flag, `VITE_DEMO=1`, that swaps the `api` object and `watchRun` in `web/src/api.ts` for `web/src/demo/api.ts`.** Every server call in `web/` goes through that module (§1) except `fileUrl`, so the only other change is a demo-aware `fileUrl` (`web/src/outputs.ts:4`) that yields nothing, plus hiding its outputs in `Inspector.tsx` (§4). Use a Vite alias or `import.meta.env.VITE_DEMO ? demoApi : httpApi`, so the normal build doesn't ship the demo code.

What the fake API holds:

- **Flow library.** Built-in flows from `import.meta.glob("../../../flows/*.flow.json", { eager: true })` (the path is relative to `web/src/demo/api.ts`, so it climbs three levels to the repo root). `flows/` and `sims/` sit outside the Vite root (`web/vite.config.ts:5`). The app already imports `../../src/...` from outside that root (`web/src/App.tsx:14`), and Vite's dev server serves out-of-root files when an allowed file imports them, so the globs should work the same way. If the build refuses, add an alias or a `server.fs.allow` entry for the repo root; nothing in the repo uses `import.meta.glob` yet. Saves go to `localStorage` as source `"personal"`, and a saved flow shadows the built-in with the same id, the same layering `loadLibrary` does on disk (`src/compiler/compile.ts:57-82`, id clashes at `:72-79`; the `Library` class at `:46-51` is portable, `loadLibrary` is the part that reads `fs`). `save` runs `validateFlow` and then `checkReadiness`, as the route does (`src/server/server.ts:568-576`). `invalid` is always `[]`.
- **Sim scripts.** From `import.meta.glob("../../../sims/*.sim.json")`, under the same root note. There are 7 scripts for the 8 built-in flows; `live-smoke` has none. **Fallback:** for an agent node with no script entry, answer with its first exit and a stock message, so a flow the visitor builds runs to the end.
- **Runs.** Kept in memory, or in `sessionStorage` if a reload should keep them. A memory-backed implementation of the existing `RunAdapter` interface (`src/server/run-source.ts:25-43`), fed by the demo host, is wrapped by the existing `createRunSource`, so the answer check and the run views come free. `getDetail`'s extra fields can be stubbed: `flows` from the library, `produced: []`, `retry: null`, `retryOf: null`, `retries: []` (`src/server/server.ts:309-320`). `summarizeRun` needs moving out of `server.ts` into a shared module, or a copy.
- **Demo host.** This is the real work. The browser needs a `T3` object (`workflow`, `step`, `agent`, `ask`, `invoke`, `title`, `stop`), which is today's `makeHost` (`src/runner/host.ts:311-477`), plus `runDefinition` (`:532-596`), with:
  - the journal as an in-memory event list, reusing `apply` (`:81-101`) to fold events into a `RunDetail`, and notifying subscribers in place of SSE
  - `ask` waiting on an in-memory promise that `answer` resolves, in place of the file poll
  - cancel as an `AbortController`, or a `Deferred` raced with the body as `cancelRequest` is
  - `agent` calling `simBackend` straight away, with no slots, worktrees, transcripts, permissions or resume
  - command steps answering from `script.commands[nodeId]`, or `{ code: 0, output: "(demo: command not run)" }`
  - `flow.worktree` short-circuited, because the `"worktree"` step is a `runShell` call (`src/runtime/interpreter.ts:228-243`)

  Two ways to build it:
  - **(a) Recommended: a separate small demo host**, about 200-300 lines, that loads the interpreter text with Vite `?raw`, cuts out the `const runShell = …` block up to `const render = ` the way the runner build does (`src/compiler/compile.ts:21-27`, swap point noted at `src/runtime/interpreter.ts:36`), and evaluates the rest with `new Function("T3","Effect","Schema","Option","runShell", ...)`. Without the cut, `runShell` would be both a parameter and a `const` (`interpreter.ts:13`) and `new Function` would throw a SyntaxError. The compiled header (`compile.ts:124-128`) is `PREFIX`, `ORDER` and `FLOWS` built from the library. Doing that in the browser means taking the pure part of `compileFlow` out of its `fs` and `crypto` imports. The `runShell` it binds is the demo host's own canned function; `src/runtime/runner-shell.js` is Node-only (`spawn`, process groups) and can't be reused.
  - **(b)** Change `host.ts` so the journal, answers, cancel and slots sit behind a storage interface that has a file version and a memory version. That gives one code path but touches the runner core that real-agent runs depend on. The demo needs none of resume, locks, slots, worktrees or permissions.

  With (a), add a test that runs each `sims/*.sim.json` through `simulate` (`src/sim/run.ts:61-76`) and through the demo host, and compares the step names, exits and endings. That catches drift between the demo host and `host.ts`. **Precondition:** the Node sim runs commands for real while the demo host cans them, so a `command` node can exit differently (`implement-chain` and `two-axis-review` have them). Wire `SimScript.commands` into the Node sim first (Risk 2), so both answer commands from the script. Until then, the test can only assert on flows with no `command` nodes.

## 4. What the demo hides or disables

Most of it falls out of the fake `settings`: `{ t3: false, t3Cli: false, agents: [], agentsError: "<demo message>", workflowsDir: null, project: "/demo", projects: [], ... }`.
- **T3 run and Install:** hidden when `t3Cli` is false (Install `web/src/App.tsx:761`, the T3 radio `web/src/hostText.ts:19`). The header already reads "Runs use the simulator" with the fake settings (`web/src/hostText.ts:10-14`), so it needs no demo text.
- **Real agents (runner mode):** the radio is disabled when `agentsError` is set (`web/src/hostText.ts:20`), and `defaultMode` then picks `"sim"` (`web/src/engine.ts:8`). The demo should hide the radio and the agent-config error (`web/src/App.tsx:886`) instead.
- **Project folders:** the `ProjectPicker` (`web/src/App.tsx:100-153`, used at `:269` and `:753`) and the per-project Defaults dialog (`:155-218`) need a demo flag to hide them. Flows that template `{{input.project}}` need a fake path, because `agent()` refuses a step with no `project` (`src/runner/host.ts:329`).
- **The "real commands" label** (`web/src/hostText.ts:21`) should read "commands are not run".
- **Output links and transcripts:** hide everything built on `fileUrl` (6 call sites: `web/src/Inspector.tsx:298`, `:397`, `:407-414`) and the transcript tab (`:591-593`) for demo runs.
- **Usage page:** hide it, or show it empty.
- **Save target:** hide the project/personal choice, `TargetPicker` (`web/src/App.tsx:331`, rendered at `:392` and `:757`). `defaultTarget` (`web/src/layers.ts:13`) picks the default from `project`. Everything saves to browser storage.

## Effort: M

- Fake API, flow library and storage: S.
- Demo host, browser compile and sim fallback: M. It needs a careful port of `journaled`/`ask`/`invoke` semantics (`src/runner/host.ts:190-206`, `:437-470`).
- UI demo flag (hide controls, label text): S.
- Pages build (`vite build web` with `VITE_DEMO=1` and a `base` path): S, and it depends on #90.

## Risks

1. **The demo host drifts from `host.ts`.** The demo shows how a run behaves, so a gap between the two misleads visitors. The parity test in §3 reduces this.
2. **Canned command results.** The demo can't show a real `fail` → fix loop unless a sim script scripts it. `SimScript.commands` needs wiring in the Node sim as well as the demo host. Both must read it the same way before the parity test in §3 can pass on flows with `command` nodes.
3. **Visitor-built flows** run on the fallback answer (always the first exit). That's honest, but it can't show branching unless the editor lets visitors pick exits for the demo.
4. **The library layering moves to the browser** (personal shadows built-in). The rules live in `loadLibrary` (`compile.ts:57-82`) and `src/home.ts:203` `flowLayers`, so a copy can drift.
5. **`new Function` / Blob import:** this fails under a strict CSP. GitHub Pages sets none, so it only matters if the demo is hosted elsewhere.
6. **Bundle size:** the web bundle has no `effect` today (no `web/src` file imports it). The demo build adds it, with the interpreter as a few KB of text. `elkjs` is already there (`web/src/layout.ts:1`).
