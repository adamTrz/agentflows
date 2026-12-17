// Regenerates the user guide's screenshots in docs/guide/assets: `npm run docs:capture` (it builds the web canvas
// first). Rerun it after a UI change; it redoes every image. Needs Chrome (set CHROME when it is not at the macOS
// default path); pngquant comes through npx.
//
// Everything starts clean: a fresh data folder and a demo repo, my-app, both in /tmp/flows-demo, so
// no image shows your own projects, paths or agents. Runs use the simulator, or the Flows runner on the fake ACP agent
// from the tests, so every take is the same and spends no tokens. T3 is left unconfigured, so no T3 text shows.
// The recordings and the Copilot app clips are made by hand; see docs/guide/assets/README.md.
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { chrome, type Send } from "./cdp.ts";

const OUT = "docs/guide/assets";
// Both live in /tmp, not the checkout: the Start dialog prints the data folder's path, and it must not show yours.
const DEMO_ROOT = "/tmp/flows-demo";
const HOME = join(DEMO_ROOT, "data");
const DEMO = join(DEMO_ROOT, "my-app");
const PORT = 4792;
const VIEW = { width: 1280, height: 800 };
const TALL = 1500;
const FAKE = resolve("test/fixtures/fake-acp/agent.ts");
const NEW_FLOW = "fix-and-test";
// Stand-ins on PATH for babysit-ci's gh and `agentflows checks` (scene 8), and for the claude and copilot plugin CLIs.
const BIN = join(DEMO_ROOT, "bin");
// An empty home folder, so the skills note and anything else read from ~ shows the same on every machine, never yours.
const USER_HOME = join(DEMO_ROOT, "home");
// babysit-ci's demo PR: one branch with a failing test, checked out from the demo repo itself.
const PR_BRANCH = "fix-slug-dashes";
const FIXED_SLUGIFY = 'export const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");\n';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The server and the CLI see no T3, and keep worktrees and T3 lookups inside the sandbox.
const env: NodeJS.ProcessEnv = {
  ...process.env,
  T3CODE_HOME: join(HOME, "no-t3"),
  AGENTFLOWS_WORKTREES: join(HOME, "worktrees"),
  HOME: USER_HOME,
  PATH: `${BIN}:${process.env.PATH}`,
  // Your git config (core.hooksPath, templates) stays out of the demo repo and its worktrees, so its hooks run.
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "demo",
  GIT_AUTHOR_EMAIL: "demo@example.com",
  GIT_COMMITTER_NAME: "demo",
  GIT_COMMITTER_EMAIL: "demo@example.com",
};
for (const k of ["T3CODE_WORKFLOWS", "AGENTFLOWS_T3_CLI", "AGENTFLOWS_ALLOW_LIVE_T3", "AGENTFLOWS_HOME"]) delete env[k];
// Every command runs in the demo repo, as the CLI and serve take the project from the folder they start in.
const cli = (args: string[], cwd = DEMO) =>
  spawn(process.execPath, [resolve("src/cli.ts"), ...args, "--root", HOME], {
    stdio: ["ignore", "ignore", "inherit"],
    env,
    cwd,
  });
const exited = (p: ChildProcess) => new Promise((r) => p.on("exit", r));

/** The flow scene 3 builds: fix, test, and give up after three failed tests. */
const fixAndTest = (wired = true) => ({
  format: "agentflows/v1",
  id: NEW_FLOW,
  name: "Fix and test",
  version: 1,
  description: "An agent fixes the bug you describe, then the tests run. Three failures and it gives up.",
  inputs: [
    { id: "project", description: "Repo to work in", required: true },
    { id: "bug", description: "What is wrong", required: true },
  ],
  project: "{{input.project}}",
  start: ["fix"],
  nodes: [
    {
      id: "fix",
      kind: "agent",
      name: "Fix",
      prompt: "Fix this bug: {{input.bug}}\nAdd a test that fails without the fix. If the incoming message holds failing test output, fix that.",
      exits: [{ id: "fixed", name: "Fixed", description: "Code and tests changed" }],
      model: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
      position: { x: 222, y: 40 },
    },
    {
      id: "test",
      kind: "command",
      name: "Test",
      command: "node --test",
      position: { x: 552, y: 40 },
    },
    {
      id: "attempts",
      kind: "condition",
      name: "Attempts",
      rules: [{ exit: "give-up", name: "3rd failure", fromVisit: 3 }],
      position: { x: 882, y: 200 },
    },
    {
      id: "done",
      kind: "end",
      name: "Fixed",
      description: "Tests pass",
      position: { x: 882, y: 40 },
    },
    {
      id: "gave-up",
      kind: "end",
      name: "Gave up",
      position: { x: 1212, y: 200 },
    },
  ],
  edges: [
    { from: "fix", exit: "fixed", to: "test" },
    { from: "test", exit: "pass", to: "done" },
    { from: "test", exit: "fail", to: "attempts" },
    { from: "attempts", exit: "give-up", to: "gave-up" },
    ...(wired ? [{ from: "attempts", exit: "otherwise", to: "fix" }] : []),
  ],
  startPosition: { x: 12, y: 70 },
});

/** Scene 10's personal flow: it leans on an internal skill that only its author has, and declares one no folder has. */
const SHARED_FLOW = "release-notes";
const releaseNotes = () => ({
  format: "agentflows/v1",
  id: SHARED_FLOW,
  name: "Release notes",
  version: 1,
  description: "Drafts release notes from the commits since the last tag, in the team's changelog style.",
  inputs: [{ id: "project", description: "Repo to read", required: true }],
  project: "{{input.project}}",
  skills: ["changelog-style", "team-glossary"],
  start: ["log"],
  nodes: [
    { id: "log", kind: "command", name: "Commits", command: "git log --oneline -20", position: { x: 222, y: 40 } },
    {
      id: "draft",
      kind: "agent",
      name: "Draft notes",
      prompt: "Write release notes for these commits, in our changelog style:\n{{nodes.log.message}}",
      exits: [{ id: "drafted", name: "Drafted" }],
      model: { instanceId: "claudeAgent", model: "claude-sonnet-5-5" },
      position: { x: 552, y: 40 },
    },
    { id: "done", kind: "end", name: "Drafted", position: { x: 882, y: 40 } },
  ],
  edges: [
    { from: "log", exit: "pass", to: "draft" },
    { from: "draft", exit: "drafted", to: "done" },
  ],
  startPosition: { x: 12, y: 70 },
});

/**
 * Made-up history for the Usage page: copies of one finished run on the fake Claude, spread over the last 26 days, on
 * Claude (with a reported cost) and on Copilot (no cost, so it reads "unknown"). Only run.json, start.json and the
 * agent step's transcript are copied, which is all the page reads.
 */
function seedUsage(template: string) {
  const from = join(HOME, "runs", template);
  const detail = JSON.parse(readFileSync(join(from, "run.json"), "utf8"));
  const start = JSON.parse(readFileSync(join(from, "start.json"), "utf8"));
  const lines = readFileSync(join(from, "steps", "fix.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  // [days ago, flow, agent, model, tokens in, tokens out, cost, agent minutes]
  const runs: [number, string, string, string, number, number, number | null, number][] = [
    [26, "fix-and-test", "claude", "claude-sonnet-5-5", 21400, 1100, 0.064, 3],
    [24, "implement-chain", "claude", "claude-opus-5-5", 184000, 9200, 0.92, 14],
    [21, "fix-and-test", "copilot", "gpt-5", 30500, 1800, null, 4],
    [19, "babysit-ci", "claude", "claude-opus-5-5", 96000, 4100, 0.41, 7],
    [17, "implement-chain", "claude", "claude-opus-5-5", 231000, 11800, 1.18, 19],
    [14, "fix-and-test", "claude", "claude-sonnet-5-5", 26800, 1300, 0.081, 3],
    [12, "implement-chain", "copilot", "gpt-5", 142000, 7600, null, 12],
    [10, "babysit-ci", "claude", "claude-opus-5-5", 71000, 3300, 0.33, 6],
    [8, "implement-chain", "claude", "claude-opus-5-5", 268000, 13900, 1.36, 22],
    [6, "fix-and-test", "copilot", "gpt-5", 24100, 1200, null, 3],
    [5, "implement-chain", "claude", "claude-sonnet-5-5", 158000, 8100, 0.52, 13],
    [3, "babysit-ci", "claude", "claude-opus-5-5", 88000, 3900, 0.38, 6],
    [2, "implement-chain", "claude", "claude-opus-5-5", 204000, 10400, 1.04, 16],
    [1, "fix-and-test", "claude", "claude-sonnet-5-5", 19800, 980, 0.059, 2],
  ];
  const names: Record<string, string> = { "fix-and-test": "Fix and test", "implement-chain": "Implement chain", "babysit-ci": "Babysit CI" };
  runs.forEach(([ago, flow, agent, model, inputTokens, outputTokens, cost, minutes], i) => {
    const id = `run-${flow}-demo${String(i).padStart(2, "0")}`;
    const at = new Date();
    at.setDate(at.getDate() - ago);
    at.setHours(10 + (i % 7), 15, 0, 0);
    const iso = (ms: number) => new Date(at.getTime() + ms).toISOString();
    const end = minutes * 60_000;
    const dir = join(HOME, "runs", id);
    mkdirSync(join(dir, "steps"), { recursive: true });
    const run = { ...detail.run, runId: id, workflow: `flow-${flow}`, title: `${names[flow]} · my-app`, startedAt: iso(0), updatedAt: iso(end + 5000), endedAt: iso(end + 5000) };
    const steps = detail.steps.map((s: any) =>
      s.kind === "agent"
        ? { ...s, startedAt: iso(0), endedAt: iso(end), usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens, ...(cost === null ? {} : { cost: { amount: cost, currency: "USD" } }) } }
        : { ...s, startedAt: iso(end), endedAt: iso(end + 5000) },
    );
    if (cost === null) for (const s of steps) if (s.usage) delete s.usage.cost;
    writeFileSync(join(dir, "run.json"), JSON.stringify({ ...detail, run, steps }, null, 2));
    writeFileSync(join(dir, "start.json"), JSON.stringify({ ...start, workflow: `flow-${flow}`, agent, models: { [`${agent}/${model}`]: { agent, model } } }, null, 2));
    const transcript = lines.map((l) => (l.kind === "model" ? { ...l, agent, requested: model, reported: agent === "copilot" ? undefined : model } : l));
    writeFileSync(join(dir, "steps", "fix.jsonl"), transcript.map((l) => JSON.stringify(l)).join("\n") + "\n");
  });
}

/** A clean data folder, fake agents and the demo repo. */
function setUp() {
  rmSync(DEMO_ROOT, { recursive: true, force: true });
  mkdirSync(join(HOME, "no-t3"), { recursive: true });
  mkdirSync(join(HOME, "runs"), { recursive: true });
  mkdirSync(join(HOME, "flows"), { recursive: true });
  mkdirSync(USER_HOME, { recursive: true });
  mkdirSync(BIN, { recursive: true });
  const stub = (name: string, body: string) => writeFileSync(join(BIN, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  // No plugin CLI, so the skills check falls back to the (empty) plugin folders in USER_HOME.
  stub("claude", "exit 1");
  stub("copilot", "exit 1");
  // gh answers only `gh pr view` for the demo PR, with the line babysit-ci's prepare step asks for.
  stub("gh", `[ "$1 $2" = "pr view" ] || exit 1\necho "7 OPEN false ${PR_BRANCH} $(cat ${join(BIN, "pr-head")})"`);
  // `agentflows checks` says one check fails, as on GitHub; every other command goes to the real CLI.
  stub(
    "agentflows",
    `if [ "$1" = checks ]; then printf 'checks: failing\\ntest (node 26)\\tfailure\\thttps://github.com/adamTrz/agentflows-playground/actions/runs/1234567890/job/987\\n'; exit 1; fi\nexec "${process.execPath}" "${resolve("src/cli.ts")}" "$@"`,
  );
  // The demo repo: one commit, one uncommitted change for the reviews to read, a test that passes, and the playground as its remote.
  mkdirSync(DEMO, { recursive: true });
  const git = (...a: string[]) => execFileSync("git", a, { cwd: DEMO, stdio: "ignore", env });
  git("init", "-q", "-b", "main");
  writeFileSync(join(DEMO, "slugify.js"), "export const slugify = (s) => s.toLowerCase();\n");
  writeFileSync(
    join(DEMO, "slugify.test.js"),
    'import test from "node:test";\nimport assert from "node:assert";\nimport { slugify } from "./slugify.js";\n\ntest("lowercases", () => assert.equal(slugify("Hi"), "hi"));\n',
  );
  writeFileSync(join(DEMO, "package.json"), '{ "name": "my-app", "type": "module", "scripts": { "test": "node --test" } }\n');
  git("add", ".");
  git("commit", "-qm", "init");
  git("remote", "add", "origin", "https://github.com/adamTrz/agentflows-playground.git");
  // The PR for babysit-ci: a test that the current slugify fails.
  git("checkout", "-q", "-b", PR_BRANCH);
  writeFileSync(
    join(DEMO, "slugify.test.js"),
    'import test from "node:test";\nimport assert from "node:assert";\nimport { slugify } from "./slugify.js";\n\ntest("lowercases", () => assert.equal(slugify("Hi"), "hi"));\ntest("trims dashes", () => assert.equal(slugify("Hello, World!"), "hello-world"));\n',
  );
  git("commit", "-qam", "test: slugify trims dashes");
  writeFileSync(join(BIN, "pr-head"), execFileSync("git", ["rev-parse", "HEAD"], { cwd: DEMO, encoding: "utf8" }));
  git("checkout", "-q", "main");
  writeFileSync(join(DEMO, "slugify.js"), 'export const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");\n');
  // The demo repo is the only project; nothing is scanned from your folders.
  writeFileSync(join(HOME, "config.json"), JSON.stringify({ projectDirs: [], knownProjects: [DEMO], project: DEMO }, null, 2));
  // Fake Claude and Copilot, so the Start dialog and the runner look the same on every machine.
  const claude = {
    modes: false,
    models: ["claude-opus-5-5", "claude-sonnet-5-5"],
    options: { mode: ["default", "auto"] },
    sessions: [
      {
        name: "babysit",
        match: "CI fails on the pull request",
        turns: [
          {
            say: "The new test expects no dash at either end, and slugify kept one. slugify.js now trims them.",
            submit: [{ exit: "proposed", message: "slugify trims leading and trailing dashes, so `trims dashes` passes. One file: slugify.js." }],
            usage: { inputTokens: 42100, outputTokens: 1630, totalTokens: 43730 },
            cost: 0.184,
          },
        ],
      },
      // Scene 11's scorecards. "loop": the first turn ends with no result, so the runner sends a correction prompt; the
      // tests keep failing, so fix-and-test loops until it gives up. "fails": the agent errors, so the run pauses.
      {
        name: "loop",
        match: "dashes in the middle",
        turns: [
          { say: "slugify.js lowercases the text and swaps each run of other characters for a dash.", usage: { inputTokens: 9600, outputTokens: 310, totalTokens: 9910 }, cost: 0.031 },
          {
            say: "Trimmed the dashes at each end of slugify's result.",
            submit: [{ exit: "fixed", message: "slugify trims leading and trailing dashes." }],
            usage: { inputTokens: 16400, outputTokens: 820, totalTokens: 17220 },
            cost: 0.064,
          },
        ],
      },
      { name: "fails", match: "unicode", turns: [{ say: "Reading slugify.js.", fail: "Internal error" }] },
      {
        name: "fix",
        turns: [
          {
            say: "slugify kept a dash at each end: `Hello, World!` became `hello-world-`. It now trims them, and slugify.test.js checks both ends.",
            submit: [
              {
                exit: "fixed",
                message: "Trimmed leading and trailing dashes in slugify; added a test for each end.",
              },
            ],
            usage: {
              inputTokens: 18200,
              outputTokens: 940,
              totalTokens: 19140,
            },
            cost: 0.071,
          },
        ],
      },
    ],
  };
  const copilot = {
    modes: false,
    options: { allow_all: ["off", "on"] },
    sessions: [{ name: "any", turns: [{ say: "Done." }] }],
  };
  writeFileSync(join(HOME, "claude.scenario.json"), JSON.stringify(claude));
  writeFileSync(join(HOME, "copilot.scenario.json"), JSON.stringify(copilot));
  const fake = (who: string) => ({
    command: [process.execPath, FAKE, join(HOME, `${who}.scenario.json`)],
  });
  // 0600, as agents.json should be, so check prints no agents_file_readable warning (#134).
  writeFileSync(join(HOME, "agents.json"), JSON.stringify({ claude: fake("claude"), copilot: fake("copilot") }, null, 2), { mode: 0o600 });
}

const runJson = (runId: string) => {
  const file = join(HOME, "runs", runId, "run.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).run : null;
};

/** Starts a simulated run and returns its id once its run.json exists. */
async function simulate(flow: string, input: Record<string, string>) {
  const proc = cli(["sim", flow, ...Object.entries(input).flatMap(([k, v]) => ["--input", `${k}=${v}`])]);
  const before = new Set(existsSync(join(HOME, "runs")) ? readdirSync(join(HOME, "runs")) : []);
  for (let i = 0; i < 120; i++) {
    await sleep(250);
    const id = readdirSync(join(HOME, "runs")).find((d) => !before.has(d) && d.startsWith(`sim-${flow}-`) && !d.includes("."));
    if (id && runJson(id)) return { id, proc };
  }
  throw new Error(`${flow}: no run started`);
}

async function until(runId: string, ok: (run: any) => boolean, what: string) {
  for (let i = 0; i < 240; i++) {
    const run = runJson(runId);
    if (run && ok(run)) return run;
    await sleep(250);
  }
  throw new Error(`${runId}: never ${what}; last ${JSON.stringify(runJson(runId))}`);
}

/** Page helpers over the DevTools protocol. Elements are found by a JS expression, so a label change fails loudly. */
function page(send: Send) {
  const view = { ...VIEW };
  const evaluate = async (expression: string) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw new Error(`${expression}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  };
  // `find` is a JS expression for one element; byText finds the smallest element of a selector with that exact text.
  const byText = (selector: string, text: string) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.trim() === ${JSON.stringify(text)})`;
  const waitFor = async (find: string, what = find) => {
    for (let i = 0; i < 80; i++) {
      if (await evaluate(`!!(${find})`)) return;
      await sleep(125);
    }
    throw new Error(`not found: ${what}`);
  };
  const center = async (find: string) => {
    await waitFor(find);
    return evaluate(`(() => { const e = ${find}; e.scrollIntoView({ block: "nearest" }); const b = e.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`);
  };
  const click = async (find: string) => {
    const { x, y } = await center(find);
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    await sleep(300);
  };
  const type = async (find: string, text: string) => {
    await click(find);
    await send("Input.insertText", { text });
  };
  // A fresh load each time, so the page reads flows changed on disk.
  const go = async (hash: string, ready: string) => {
    await send("Page.navigate", { url: "about:blank" });
    // serve writes a new API token on every start (#130); the page takes it from the link and drops it from the address bar.
    const token = readFileSync(join(HOME, "server.token"), "utf8").trim();
    await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/#token=${token}&${hash.replace(/^#/, "")}` });
    await waitFor(ready);
    await sleep(800);
  };
  /** Terminal output as an image: the command and what it printed, in a dark box, wrapped at the viewport width or at `width`. */
  const terminal = async (name: string, command: string, output: string, width = VIEW.width - 72) => {
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const html = `<body style="margin:0;background:#fff"><pre id="t" style="margin:16px;padding:16px 20px;background:#1d1b2e;color:#e8e6f5;border-radius:10px;font:13px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;width:${width}px"><span style="color:#8f8ff0">$ ${esc(command)}</span>\n${esc(output.trimEnd())}</pre></body>`;
    await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(html).toString("base64")}` });
    await sleep(500);
    await shot(name, `document.getElementById("t")`, 0);
  };
  /** Fits the canvas to its nodes, then zooms in `zoomIns` steps around the middle, so a wide flow's blocks stay readable. */
  const fit = async (zoomIns = 0) => {
    await click(`document.querySelector(".react-flow__controls-fitview")`);
    for (let i = 0; i < zoomIns; i++) await click(`document.querySelector(".react-flow__controls-zoomin")`);
    await sleep(600);
  };
  /** Runs `use` in a taller window, for a dialog that would scroll in the usual one. */
  const tall = async (use: () => Promise<void>) => {
    await send("Emulation.setDeviceMetricsOverride", {
      ...VIEW,
      height: TALL,
      deviceScaleFactor: 2,
      mobile: false,
    });
    view.height = TALL;
    try {
      await use();
    } finally {
      view.height = VIEW.height;
      await send("Emulation.setDeviceMetricsOverride", {
        ...VIEW,
        deviceScaleFactor: 2,
        mobile: false,
      });
    }
  };
  /** The whole viewport, or one element with some room around it (`below` for the bottom edge, when the next element is close). */
  const shot = async (name: string, find?: string, pad = 16, below = pad) => {
    let clip = { x: 0, y: 0, ...view, scale: 1 };
    if (find) {
      await waitFor(find);
      const b = await evaluate(`(() => { const b = (${find}).getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; })()`);
      const x = Math.max(0, b.x - pad),
        y = Math.max(0, b.y - pad);
      clip = {
        x,
        y,
        width: Math.min(view.width - x, b.width + 2 * pad),
        height: Math.min(view.height - y, b.height + pad + below),
        scale: 1,
      };
    }
    await sleep(300);
    const { data } = await send("Page.captureScreenshot", {
      format: "png",
      clip,
    });
    const file = join(OUT, `${name}.png`);
    writeFileSync(file, Buffer.from(data, "base64"));
    // Quantise to a palette: about a third of the size, no visible change.
    execFileSync("npx", ["-y", "pngquant-bin@9.0.0", "--quality=70-90", "--speed=1", "--force", "--ext=.png", file], { stdio: "ignore" });
    written.add(`${name}.png`);
    console.log(`wrote ${file}`);
  };
  return {
    evaluate,
    byText,
    waitFor,
    click,
    type,
    go,
    fit,
    tall,
    shot,
    terminal,
  };
}

const written = new Set<string>();
let server: ChildProcess | undefined;
let browser: ChildProcess | undefined;
const sims: ChildProcess[] = [];
const PLAYGROUND = "https://github.com/adamTrz/agentflows-playground.git";
const BABYSIT_HOOK = join(DEMO, ".git", "hooks", "post-checkout");
// Scene 8 points origin at the demo repo and adds a hook; this puts both back, even when the scene fails.
const restoreDemo = () => {
  rmSync(BABYSIT_HOOK, { force: true });
  if (existsSync(join(DEMO, ".git"))) execFileSync("git", ["remote", "set-url", "origin", PLAYGROUND], { cwd: DEMO, env });
};
try {
  setUp();
  mkdirSync(OUT, { recursive: true });

  // Two simulated runs for scene 5: one finished, and one waiting at its last Human step.
  const finished = await simulate("two-axis-review", { project: DEMO });
  sims.push(finished.proc);
  await until(finished.id, (r) => r.status === "completed", "completed");
  const waiting = await simulate("implement-chain", {
    project: DEMO,
    ticket: "Trim the dashes slugify leaves at each end",
    verify: "node --test",
  });
  sims.push(waiting.proc);
  await until(waiting.id, (r) => r.status === "waiting" && /^question approve-plan/.test(r.detail ?? ""), "waited at approve-plan");
  await exited(cli(["answer", waiting.id, "approve-plan", "implement"]));
  await until(waiting.id, (r) => r.status === "waiting" && /^question approve-ship/.test(r.detail ?? ""), "waited at approve-ship");

  // --skip-doctor: the demo repo is a picked project that never ran init, which doctor fails on (#511); the shots don't need it.
  server = spawn(process.execPath, [resolve("src/cli.ts"), "serve", "--port", String(PORT), "--root", HOME, "--skip-doctor"], {
    stdio: ["ignore", "ignore", "inherit"],
    cwd: DEMO,
    env: { ...env, AGENTFLOWS_NO_WEB_BUILD: "1" },
  });
  const { send } = await chrome(HOME, (p) => (browser = p));
  await sleep(1500);
  await send("Page.enable");
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await send("Emulation.setDeviceMetricsOverride", {
    ...VIEW,
    deviceScaleFactor: 2,
    mobile: false,
  });
  const p = page(send);
  const node = (id: string) => `document.querySelector('.react-flow__node[data-id="${id}"]')`;
  const dialog = `document.querySelector(".dialog")`;

  // Scene 1: first look.
  await p.go("#/", `document.querySelector(".cards .card")`);
  await p.shot("01-home");

  // Scene 2: a built-in flow, then one step's settings.
  await p.go("#/flow/implement-chain", node("build"));
  await p.fit(3);
  await p.shot("02-editor");
  await p.click(node("build"));
  await p.shot("02-step-settings");
  await p.click(node("verify"));
  await p.shot("02-command-settings", `document.querySelector(".body > :last-child")`, 0);
  await p.click(node("review"));
  await p.shot("02-subflow");

  // Scene 3: a new flow, saved to the project.
  await p.go("#/", `document.querySelector('input[aria-label="New flow id"]')`);
  await p.type(`document.querySelector('input[aria-label="New flow id"]')`, NEW_FLOW);
  await p.click(p.byText("button", "+ New flow"));
  await p.waitFor(`location.hash === "#/flow/${NEW_FLOW}"`);
  await sleep(800);
  await p.shot("03-new-flow");
  // The flow as built by hand (see the recording), first with one exit left unwired.
  const file = join(DEMO, ".agentflows", "flows", `${NEW_FLOW}.flow.json`);
  if (!existsSync(file)) throw new Error(`the new flow did not save to the project: no ${file}`);
  writeFileSync(file, JSON.stringify(fixAndTest(false), null, 2) + "\n");
  await p.go(`#/flow/${NEW_FLOW}`, node("attempts"));
  await p.fit(1);
  await p.click(`document.querySelector(".ready-badge")`);
  await p.shot("03-not-ready");
  writeFileSync(file, JSON.stringify(fixAndTest(), null, 2) + "\n");
  await p.go(`#/flow/${NEW_FLOW}`, node("attempts"));
  await p.fit(1);
  await p.click(node("fix"));
  await p.shot("03-new-flow-done");

  // Scene 4: `check --runner` names what a flow lacks here, then the Start dialog asks which model to use for one the agent lacks.
  // check exits non-zero when a flow is not ready, which is the point here, so its output is read either way.
  const check = spawnSync(process.execPath, [resolve("src/cli.ts"), "check", "implement-chain", "--runner", "--root", HOME], { env, cwd: DEMO, encoding: "utf8" });
  await p.tall(() => p.terminal("04-check", "agentflows check implement-chain --runner", check.stdout + check.stderr));
  // Scene 4: the Start dialog asks which model to use for one the agent lacks.
  await p.go("#/flow/implement-chain", node("build"));
  await p.tall(async () => {
    await p.click(p.byText("button", "Run…"));
    await p.type(
      `[...document.querySelectorAll(".dialog label.field")].find((l) => l.querySelector(".field-label")?.textContent.startsWith("ticket")).querySelector("input")`,
      "Trim the dashes slugify leaves at each end",
    );
    await p.click(`[...document.querySelectorAll(".dialog .mode label")].find((l) => l.textContent.includes("Flows runner")).querySelector("input")`);
    await p.click(`${dialog}.querySelector("button.primary")`);
    await p.waitFor(p.byText(".dialog button.primary", "Save and start")).catch(async (e) => {
      throw new Error(`no substitution question in the Start dialog: ${await p.evaluate(`${dialog}?.innerText`)}`, { cause: e });
    });
    await p.shot("04-substitution", dialog);
  });

  // Scene 5: start a run, watch it, answer a Human step, read a transcript.
  await p.go("#/flow/two-axis-review", node("standards"));
  await p.tall(async () => {
    await p.click(p.byText("button", "Run…"));
    await p.click(`[...document.querySelectorAll(".dialog .mode label")].find((l) => l.textContent.includes("Simulate")).querySelector("input")`);
    await p.shot("05-start-dialog", dialog);
  });
  await p.go(`#/run/${waiting.id}`, node("approve-ship"));
  await p.fit();
  // Nothing selected: the panel opens on the summary card with the waiting question.
  await p.shot("05-run-waiting");
  await exited(cli(["answer", waiting.id, "approve-ship", "approve"]));
  await until(waiting.id, (r) => r.status === "completed", "completed");
  await p.go(`#/run/${finished.id}`, node("report"));
  await p.fit(1);
  await p.shot("05-run-done");
  await p.click(p.byText("button", "Continue in…"));
  await p.shot("05-continue", dialog);
  await p.go(`#/run/${finished.id}`, node("report"));
  await p.tall(async () => {
    await p.click(p.byText("header button", "Report a problem"));
    await p.shot("07-report", dialog);
  });
  // A runner run on the fake Claude, for an agent step's transcript.
  const start = cli(["start", NEW_FLOW, "--trust", "--input", `project=${DEMO}`, "--input", "bug=slugify leaves a dash at each end", "--agent", "claude", "--model", "claude-opus-5-5"], DEMO);
  await exited(start);
  const runnerRun = readdirSync(join(HOME, "runs")).find((d) => d.startsWith(`run-${NEW_FLOW}-`) && !d.includes("."));
  if (!runnerRun || runJson(runnerRun)?.status !== "completed") throw new Error(`${NEW_FLOW} on the fake agent: ${runnerRun} ${JSON.stringify(runnerRun && runJson(runnerRun))}`);
  await p.go(`#/run/${runnerRun}`, node("fix"));
  await p.fit(1);
  await p.click(node("fix"));
  await p.click(p.byText("button", "Transcript (Flows)"));
  await sleep(800);
  await p.shot("05-transcript");
  // A simulated fix-and-test run whose Fix step asks to run the tests, in the default approval-required mode: the
  // permission question as the run page shows it. The sim script is the project's, so the run trusts it first.
  mkdirSync(join(DEMO, ".agentflows", "sims"), { recursive: true });
  writeFileSync(
    join(DEMO, ".agentflows", "sims", `${NEW_FLOW}.sim.json`),
    JSON.stringify(
      {
        agents: { fix: [{ exit: "fixed", message: "Trimmed the dashes at each end and added a test.", permissions: [{ title: "Run the tests", toolKind: "execute", input: { command: "node --test" } }] }] },
        commands: { test: [{ code: 0, output: "# pass 3\n# fail 0" }] },
      },
      null,
      2,
    ) + "\n",
  );
  const asking = cli(["sim", NEW_FLOW, "--trust", "--input", `project=${DEMO}`, "--input", "bug=slugify leaves a dash at each end"]);
  sims.push(asking);
  let askingRun: string | undefined;
  for (let i = 0; i < 120 && !askingRun; i++) {
    await sleep(250);
    askingRun = readdirSync(join(HOME, "runs")).find((d) => d.startsWith(`sim-${NEW_FLOW}-`) && !d.includes("."));
  }
  if (!askingRun) throw new Error(`${NEW_FLOW}: no simulated run started`);
  await until(askingRun, (r) => r.status === "waiting" && /^question fix\/permission-1/.test(r.detail ?? ""), "waited at fix/permission-1");
  await p.go(`#/run/${askingRun}`, node("fix"));
  await p.fit(1);
  await p.click(p.byText("button", "Open the question"));
  // The question opens in its dialog: what the agent wants, the command, what each answer allows, and the three answers.
  await p.waitFor(`document.querySelector("dialog.ask-dialog .permission-ask")`, "the permission question");
  await p.shot("05-permission", `document.querySelector("dialog.ask-dialog")`, 0);
  await exited(cli(["answer", askingRun, "fix/permission-1", "approve"]));
  await until(askingRun, (r) => r.status === "completed", "completed");

  // Scene 11: the scorecard and `agentflows facts`. On the PR branch the dashes test fails whatever the fake agent says,
  // so fix-and-test loops three times and gives up; a second run pauses when the agent errors.
  const runnerStart = async (bug: string) => {
    const before = new Set(readdirSync(join(HOME, "runs")));
    await exited(cli(["start", NEW_FLOW, "--trust", "--input", `project=${DEMO}`, "--input", `bug=${bug}`, "--agent", "claude", "--model", "claude-opus-5-5"], DEMO));
    const id = readdirSync(join(HOME, "runs")).find((d) => !before.has(d) && d.startsWith(`run-${NEW_FLOW}-`) && !d.includes("."));
    if (!id) throw new Error(`${NEW_FLOW} (${bug}): no run started`);
    return id;
  };
  execFileSync("git", ["checkout", "-q", PR_BRANCH], { cwd: DEMO, env });
  let loopRun: string;
  try {
    loopRun = await runnerStart("slugify leaves dashes at each end, not only dashes in the middle");
  } finally {
    execFileSync("git", ["checkout", "-q", "main"], { cwd: DEMO, env });
  }
  if (runJson(loopRun)?.status !== "completed") throw new Error(`the looping run: ${JSON.stringify(runJson(loopRun))}`);
  const failedRun = await runnerStart("slugify drops unicode letters");
  if (runJson(failedRun)?.status !== "paused") throw new Error(`the failing run: ${JSON.stringify(runJson(failedRun))}`);
  const scorecard = `document.querySelector("section.scorecard")`;
  const scored = `${scorecard}?.querySelector(".scorecard-ending")`;
  // A just-ended run's scorecard can stay on "Reading the run's facts…" until a reload (#498), so this loads the page
  // up to 3 times. Drop the loop for one load once #498 is fixed.
  const openScorecard = async (runId: string) => {
    for (let i = 1; ; i++) {
      await p.go(`#/run/${runId}`, scorecard);
      const read = await p.waitFor(scored).then(() => true, () => false);
      if (read) return;
      const text = await p.evaluate(`${scorecard}.innerText`);
      console.log(`${runId}'s scorecard, try ${i}: ${JSON.stringify(text)}; run ${JSON.stringify(runJson(runId))}`);
      if (i === 3) throw new Error(`no scorecard on ${runId}: ${text}`);
    }
  };
  await openScorecard(loopRun);
  // The summary card sits right under the scorecard, so the crop keeps almost no room below it.
  await p.shot("11-scorecard-card", scorecard, 8, 1);
  await openScorecard(failedRun);
  await p.shot("11-scorecard-failed", scorecard, 8, 1);
  const facts = spawnSync(process.execPath, [resolve("src/cli.ts"), "facts", loopRun, "--root", HOME], { env, cwd: DEMO, encoding: "utf8" });
  if (facts.status !== 0) throw new Error(`agentflows facts: ${facts.stderr}`);
  // Narrow, so it reads in the guide's column and on the landing page's card.
  await p.terminal("11-facts", `agentflows facts ${loopRun}`, facts.stdout, 560);

  // Scene 6: the project's flows on the home page.
  await p.go("#/", p.byText(".card strong", "Fix and test"));
  await p.shot("06-project-flows");

  // Scene 8: babysit-ci on the fake Claude, waiting at "Push this fix?". The demo repo is its own origin, gh and
  // `agentflows checks` are the stand-ins in BIN, and a post-checkout hook plays the fix the fake agent can't write.
  execFileSync("git", ["remote", "set-url", "origin", DEMO], { cwd: DEMO, env });
  writeFileSync(join(BIN, "slugify.fixed.js"), FIXED_SLUGIFY);
  writeFileSync(BABYSIT_HOOK, `#!/bin/sh\n[ "$2" = "$(cat ${join(BIN, "pr-head")})" ] && [ "$2" != "$1" ] && cp ${join(BIN, "slugify.fixed.js")} slugify.js\nexit 0\n`, { mode: 0o755 });
  const babysit = cli(["start", "babysit-ci", "--trust", "--input", `project=${DEMO}`, "--input", "pr=7", "--agent", "claude", "--model", "claude-opus-5-5"], DEMO);
  sims.push(babysit);
  let babysitRun: string | undefined;
  for (let i = 0; i < 120 && !babysitRun; i++) {
    await sleep(250);
    babysitRun = readdirSync(join(HOME, "runs")).find((d) => d.startsWith("run-babysit-ci-") && !d.includes("."));
  }
  if (!babysitRun) throw new Error("babysit-ci: no run started");
  await until(babysitRun, (r) => r.status === "waiting" && /^question approve-push/.test(r.detail ?? ""), "waited at approve-push");
  restoreDemo();
  await p.go(`#/run/${babysitRun}`, node("approve-push"));
  await p.fit();
  await p.shot("08-babysit-push");

  // Scene 10: sharing. A personal flow that leans on an internal skill only you have, plus one declared skill no folder has.
  writeFileSync(join(HOME, "flows", `${SHARED_FLOW}.flow.json`), JSON.stringify(releaseNotes(), null, 2) + "\n");
  const personalSkill = join(USER_HOME, ".claude", "skills", "changelog-style");
  mkdirSync(personalSkill, { recursive: true });
  writeFileSync(join(personalSkill, "SKILL.md"), "---\nname: changelog-style\ndescription: How our release notes read.\n---\n\nOne line per change, user-facing words, newest first.\n");
  // The export a teammate would get. With no terminal to ask on, it writes the file and copies no skills.
  const exportFile = join(DEMO_ROOT, `${SHARED_FLOW}.agentflows.json`);
  await exited(cli(["export", SHARED_FLOW, "--out", exportFile]));
  if (!existsSync(exportFile)) throw new Error(`export wrote no ${exportFile}`);
  await p.go(`#/flow/${SHARED_FLOW}`, node("draft"));
  await p.tall(async () => {
    await p.click(p.byText("button", "Share…"));
    await p.click(p.byText(".dialog button", "Copy to my-app"));
    await p.waitFor(`${dialog}.innerText.includes("only in your personal skill folders")`, "the skills offer after a copy");
    await p.shot("10-share", dialog);
  });
  // The teammate's side: no personal flow, no personal skill, only the file.
  rmSync(join(HOME, "flows", `${SHARED_FLOW}.flow.json`));
  rmSync(personalSkill, { recursive: true });
  await p.go("#/", p.byText("button", "Import…"));
  await p.tall(async () => {
    await p.click(p.byText("button", "Import…"));
    const { root } = await send("DOM.getDocument", {});
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: '.dialog input[type="file"]' });
    await send("DOM.setFileInputFiles", { nodeId, files: [exportFile] });
    await p.waitFor(`${dialog}.querySelector("fieldset input[type=checkbox]")`, "the import preview's skills");
    await p.click(`${dialog}.querySelector("fieldset input[type=checkbox]")`);
    await p.shot("10-import", dialog);
  });

  // Scene 9: where the tokens went. Made-up runs over the last weeks, cloned from the fake Claude run, so the chart has history.
  seedUsage(runnerRun);
  await p.go("#/usage", `document.querySelector("table.usage tbody tr")`);
  await p.shot("09-usage");
  // Only now, after every shot worked, drop the ones this script no longer makes; a failed run leaves the old set in place.
  for (const f of readdirSync(OUT)) if (f.endsWith(".png") && !/^(rec|real)-/.test(f) && !written.has(f)) rmSync(join(OUT, f));
} finally {
  restoreDemo();
  for (const s of sims) s.kill();
  browser?.kill();
  server?.kill();
  await sleep(500);
}
