import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nodeIdOfStep, type Flow, type FlowNode } from "../src/model/flow.ts";
import { isAllowed } from "../src/runner/agent-env.ts";
import { answerQuestion, readRun } from "../src/runner/host.ts";
import type { RunDetail } from "../src/model/run.ts";
import { cancelRun, lockHolder, orphans, spawnRunner } from "../src/runner/runner.ts";
import { simulate, startSim, type SimScript } from "../src/sim/run.ts";

const agent = (id: string, extra: object = {}): FlowNode => ({ id, kind: "agent", name: id, prompt: "Do it.", exits: [{ id: "done", name: "Done" }], ...extra });
const flowOf = (id: string, start: string[], nodes: FlowNode[], edges: [string, string, string][]): Flow => ({
  format: "agentflows/v1", id, name: id, version: 1, inputs: [], project: "/tmp", start, nodes, edges: edges.map(([from, exit, to]) => ({ from, exit, to })),
});
// a -> b -> ask -> end
const chain = (end = "end-a") =>
  flowOf("chain", ["a"], [agent("a"), agent("b"), { id: "ask", kind: "human", name: "Go on?", title: "Go on?", choices: [{ id: "go", name: "Go" }, { id: "stop", name: "Stop" }] }, { id: end, kind: "end", name: end }], [
    ["a", "done", "b"], ["b", "done", "ask"], ["ask", "go", end], ["ask", "stop", end],
  ]);
const lib = (...flows: Flow[]) => new Map(flows.map((f) => [f.id, f]));
const script = (delays: Record<string, number>): SimScript => ({ agents: Object.fromEntries(Object.entries(delays).map(([id, delayMs]) => [id, [{ exit: "done", message: id, delayMs }]])) });

const read = (runsDir: string, runId: string) => readRun(join(runsDir, runId)) as RunDetail;
const events = (runsDir: string, runId: string) => readFileSync(join(runsDir, runId, "log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
async function until(runsDir: string, runId: string, ok: (d: RunDetail) => boolean) {
  for (let i = 0; i < 200; i++) {
    const d = existsSync(join(runsDir, runId, "run.json")) ? read(runsDir, runId) : undefined;
    if (d && ok(d)) return d;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`${runId} never got there: ${JSON.stringify(read(runsDir, runId)?.run)}`);
}
const start = (...args: Parameters<typeof startSim>) => {
  const child = startSim(...args);
  child.ref();
  return once(child, "exit");
};
const kill = async (runsDir: string, runId: string) => {
  const { pid } = JSON.parse(readFileSync(join(runsDir, runId, "lock"), "utf8"));
  process.kill(pid, "SIGKILL");
  while (lockHolder(join(runsDir, runId))) await new Promise((r) => setTimeout(r, 20));
};
const waiting = (d: RunDetail) => d.run.status === "waiting";
const running = (step: string) => (d: RunDetail) => d.steps.some((s) => s.name === step && s.status === "running");

test("a torn run.json is rebuilt from the log, and a torn last log line is skipped", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const done = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "torn");
  await until(runsDir, "torn", waiting);
  answerQuestion(runsDir, "torn", "ask", "go");
  await done;
  const whole = read(runsDir, "torn");
  assert.equal(whole.run.status, "completed");
  assert.equal(whole.run.engine, "runner");
  writeFileSync(join(runsDir, "torn", "run.json"), '{ "run": { "runId": "to');
  appendFileSync(join(runsDir, "torn", "log.jsonl"), '{"at":"2026-01-01","event":"step_sta');
  assert.deepEqual(read(runsDir, "torn"), whole);
});

test("a held lock refuses a second runner, and a dead runner's lock is taken over", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const first = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "locked");
  await until(runsDir, "locked", waiting);
  const holder = lockHolder(join(runsDir, "locked"))!;
  const second = spawnRunner(runsDir, "locked");
  second.ref();
  const [code] = await once(second, "exit");
  assert.equal(code, 1);
  assert.match(readFileSync(join(runsDir, "locked", "runner.log"), "utf8"), new RegExp(`held by runner pid ${holder.pid}`));
  assert.equal(lockHolder(join(runsDir, "locked"))?.pid, holder.pid);
  await kill(runsDir, "locked");
  await first;
  assert.ok(existsSync(join(runsDir, "locked", "lock")), "a killed runner leaves its lock behind");
  const third = start("chain", lib(chain()), {}, script({}), runsDir, "locked");
  await until(runsDir, "locked", waiting);
  assert.notEqual(lockHolder(join(runsDir, "locked"))?.pid, holder.pid);
  answerQuestion(runsDir, "locked", "ask", "go");
  await third;
  assert.equal(read(runsDir, "locked").run.status, "completed");
  assert.ok(!existsSync(join(runsDir, "locked", "lock")), "the lock is released when the runner ends");
});

test("a runner killed mid-step resumes: completed steps replay and the running step is redone", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const first = start("chain", lib(chain()), {}, script({ a: 5, b: 3000 }), runsDir, "crash");
  await until(runsDir, "crash", running("b"));
  await kill(runsDir, "crash");
  await first;
  assert.deepEqual(orphans(runsDir), ["crash"], "the server would restart it");
  const second = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "crash");
  await until(runsDir, "crash", waiting);
  assert.deepEqual(orphans(runsDir), [], "a run with a live runner is not an orphan");
  answerQuestion(runsDir, "crash", "ask", "go");
  await second;
  const detail = read(runsDir, "crash");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const started = events(runsDir, "crash").filter((e) => e.event === "step_started").map((e) => e.step);
  assert.deepEqual(started, ["a", "b", "b", "ask", "end-a"]);
  assert.equal(events(runsDir, "crash").filter((e) => e.event === "run_resumed").length, 1);
});

test("a resumed run uses its snapshot, not the edited flow file", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const first = start("chain", lib(chain("end-a")), {}, script({ a: 5, b: 5 }), runsDir, "snap");
  await until(runsDir, "snap", waiting);
  await kill(runsDir, "snap");
  await first;
  const answered = setTimeout(() => answerQuestion(runsDir, "snap", "ask", "go"), 300);
  const detail = await simulate("chain", lib(chain("end-b")), {}, script({}), runsDir, "snap");
  clearTimeout(answered);
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.equal((detail.run.result as { ending: string }).ending, "end-a");
});

test("cancel ends the run with the reason, from a live runner or with none", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const live = start("chain", lib(chain()), {}, script({ a: 5, b: 5000 }), runsDir, "c1");
  await until(runsDir, "c1", running("b"));
  cancelRun(runsDir, "c1", "Not needed any more.");
  await live;
  const detail = read(runsDir, "c1");
  assert.equal(detail.run.status, "cancelled");
  assert.equal(detail.run.detail, "Not needed any more.");
  assert.ok(detail.run.endedAt);
  assert.deepEqual(detail.steps.find((s) => s.name === "b"), { ...detail.steps.find((s) => s.name === "b"), status: "failed", detail: "cancelled" });
  assert.throws(() => cancelRun(runsDir, "c1", "again"), /already ended/);

  const dead = start("chain", lib(chain()), {}, script({ a: 5, b: 5 }), runsDir, "c2");
  await until(runsDir, "c2", waiting);
  await kill(runsDir, "c2");
  await dead;
  cancelRun(runsDir, "c2", "Gone.");
  const ended = await until(runsDir, "c2", (d) => d.run.status === "cancelled");
  assert.equal(ended.run.detail, "Gone.");
});

test("a node timeout fails the agent step and pauses the run; an unanswered timed question takes its timeout exit", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const slow = flowOf("slow", ["a"], [agent("a", { timeout: "1 second" }), { id: "end", kind: "end", name: "End" }], [["a", "done", "end"]]);
  const detail = await simulate("slow", lib(slow), {}, script({ a: 5000 }), runsDir, "slow");
  assert.equal(detail.run.status, "paused");
  assert.equal(detail.run.endedAt, null);
  const step = detail.steps.find((s) => s.name === "a")!;
  assert.equal(step.status, "failed");
  assert.match(String(step.detail), /timed out after 1 second/);
  assert.deepEqual(orphans(runsDir), [], "a paused run waits for a person");

  const quiet = flowOf("quiet", ["q"], [
    { id: "q", kind: "human", name: "Q", title: "Q?", choices: [{ id: "yes", name: "Yes" }, { id: "no", name: "No" }], timeout: "1 second" },
    { id: "late", kind: "end", name: "Late" },
    { id: "fine", kind: "end", name: "Fine" },
  ], [["q", "timeout", "late"], ["q", "yes", "fine"], ["q", "no", "fine"]]);
  const asked = await simulate("quiet", lib(quiet), {}, script({}), runsDir, "quiet");
  assert.equal(asked.run.status, "completed", String(asked.run.detail));
  assert.equal((asked.run.result as { ending: string }).ending, "late");
});

test("at most 3 agent steps run at once; a fourth is queued until one ends", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const ids = ["a", "b", "c", "d"];
  const wide = flowOf("wide", ids, [...ids.map((id) => agent(id)), { id: "j", kind: "join", name: "Join" }, { id: "end", kind: "end", name: "End" }], [
    ...ids.map((id): [string, string, string] => [id, "done", "j"]), ["j", "output", "end"],
  ]);
  const detail = await simulate("wide", lib(wide), {}, script({ a: 600, b: 600, c: 600, d: 600 }), runsDir, "wide");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const log = events(runsDir, "wide");
  const queued = log.filter((e) => e.event === "step_queued");
  assert.equal(queued.length, 1);
  const opened = log.findIndex((e) => e.event === "step_updated" && e.step === queued[0].step && String(e.set.detail).startsWith("Do it."));
  const firstDone = log.findIndex((e) => e.event === "step_completed" && ids.includes(nodeIdOfStep(e.step)));
  assert.ok(firstDone < opened, "the queued step opened only after another agent step finished");
});

const command = (id: string, cmd: string, extra: object = {}): FlowNode => ({ id, kind: "command", name: id, command: cmd, ...extra });
const oneCommand = (id: string, cmd: string, extra: object = {}) =>
  flowOf(id, ["cmd"], [command("cmd", cmd, extra), { id: "passed", kind: "end", name: "Passed" }, { id: "failed", kind: "end", name: "Failed" }], [
    ["cmd", "pass", "passed"], ["cmd", "fail", "failed"],
  ]);
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
/** A killed process stays a zombie until its parent reaps it, and kill(pid, 0) still succeeds on one. */
const isZombie = (pid: number) => {
  try {
    return execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" }).trim().startsWith("Z");
  } catch {
    return false; // ps exits non-zero when the pid is gone
  }
};
/** Polls ok every 50 ms until it holds or 10 s pass, not a fixed 2 s, so a busy machine has time to kill and reap; says whether it held. */
const eventually = async (ok: () => boolean) => {
  const end = Date.now() + 10_000;
  while (!ok()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
};
const isGone = (pid: number) => !isAlive(pid) || isZombie(pid);
/** Waits for the run's journal to log group_ended for the group led by pids[0], then gives the whole group one 10 s deadline and asserts each pid is gone. */
const groupGone = async (runsDir: string, runId: string, pids: number[], what: string) => {
  const [pgid] = pids;
  assert.ok(await eventually(() => events(runsDir, runId).some((e) => e.event === "group_ended" && e.pgid === pgid)), `${runId} never logged group_ended for pgid ${pgid}`);
  await eventually(() => pids.every(isGone));
  for (const pid of pids) assert.ok(isGone(pid), `pid ${pid} of ${what} is still alive`);
};
/** Kills what a test left running, so a failed assertion does not leave sleeps behind. */
const sweep = (pids: number[]) => {
  for (const pid of pids)
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
};
const pidsIn = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(Number) : []);
// The shell's pid, then a background sleep's pid; the second visit (a redone step) exits at once.
const groupCommand = (dir: string) =>
  `n=$(($(cat ${dir}/visits 2>/dev/null || echo 0) + 1)); echo $n > ${dir}/visits; [ $n -ge 2 ] && exit 0; echo $$ > ${dir}/pids; sleep 600 & echo $! >> ${dir}/pids; wait`;
const groupUp = (dir: string) => (d: RunDetail) => running("cmd")(d) && pidsIn(join(dir, "pids")).length === 2;
// Spawns a sleep in its own session holding the command's stdout, then waits.
const escapeCommand = (pidFile: string) =>
  `node -e 'require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(require("child_process").spawn("sleep", ["300"], { detached: true, stdio: "inherit" }).pid))'; sleep 60`;

test("cancel during a command kills its whole process group", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  try {
    const live = start("long", lib(oneCommand("long", groupCommand(runsDir))), {}, script({}), runsDir, "long");
    await until(runsDir, "long", groupUp(runsDir));
    cancelRun(runsDir, "long", "Stop it.");
    await groupGone(runsDir, "long", pidsIn(join(runsDir, "pids")), "the command's group");
    await live;
    const detail = read(runsDir, "long");
    assert.equal(detail.run.status, "cancelled");
    assert.equal(detail.steps.find((s) => s.name === "cmd")?.detail, "cancelled");
  } finally {
    sweep(pidsIn(join(runsDir, "pids")));
  }
});

test("a resumed runner kills the group its dead predecessor left before it redoes the command", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  try {
    const flow = lib(oneCommand("resume-cmd", groupCommand(runsDir)));
    const first = start("resume-cmd", flow, {}, script({}), runsDir, "resume-cmd");
    await until(runsDir, "resume-cmd", groupUp(runsDir));
    await kill(runsDir, "resume-cmd");
    await first;
    const [shell, sleeper] = pidsIn(join(runsDir, "pids"));
    assert.ok(isAlive(shell) && isAlive(sleeper), "a killed runner leaves its command group running");
    await start("resume-cmd", flow, {}, script({}), runsDir, "resume-cmd");
    const detail = read(runsDir, "resume-cmd");
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    assert.equal((detail.run.result as { ending: string }).ending, "passed");
    await groupGone(runsDir, "resume-cmd", [shell, sleeper], "the old group");
    const log = events(runsDir, "resume-cmd");
    const killed = log.findIndex((e) => e.event === "group_ended" && e.pgid === shell && e.killed);
    const redone = log.findLastIndex((e) => e.event === "step_started" && e.step === "cmd");
    assert.ok(killed > 0 && killed < redone, "the old group is killed before the step is redone");
  } finally {
    sweep(pidsIn(join(runsDir, "pids")));
  }
});

test("a cancel after the runner died kills the command group it left", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  try {
    const first = start("orphan-cmd", lib(oneCommand("orphan-cmd", groupCommand(runsDir))), {}, script({}), runsDir, "orphan-cmd");
    await until(runsDir, "orphan-cmd", groupUp(runsDir));
    await kill(runsDir, "orphan-cmd");
    await first;
    cancelRun(runsDir, "orphan-cmd", "Gone.");
    await groupGone(runsDir, "orphan-cmd", pidsIn(join(runsDir, "pids")), "the old group");
    await until(runsDir, "orphan-cmd", (d) => d.run.status === "cancelled");
  } finally {
    sweep(pidsIn(join(runsDir, "pids")));
  }
});

// #128, agreed by Adam on 2026-12-08: agents get an allowlist, command steps keep the server's whole environment,
// except AZURE_DEVOPS_EXT_PAT off an Azure Boards project (#511, the test below).
test("a command step gets the server's whole environment, names the agent allowlist leaves out included", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const out = join(runsDir, "env.txt");
  // A made-up name with a credential ending, so agentEnv would withhold it; the value is a marker, not a token.
  const marker = "AGENTFLOWS_TEST_MARKER_TOKEN";
  assert.equal(isAllowed(marker), false);
  process.env[marker] = "env-marker-128";
  try {
    const detail = await simulate("env-cmd", lib(oneCommand("env-cmd", `env > ${JSON.stringify(out)}`)), {}, script({}), runsDir, "env-cmd");
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    assert.equal((detail.run.result as { ending: string }).ending, "passed");
  } finally {
    delete process.env[marker];
  }
  const env = new Map(readFileSync(out, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  assert.equal(env.get(marker), "env-marker-128");
  // The shell sets PWD, OLDPWD, SHLVL and _ itself; every other variable the test process has must arrive unchanged.
  const shellSets = new Set(["PWD", "OLDPWD", "SHLVL", "_", "AZURE_DEVOPS_EXT_PAT"]);
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined && !value.includes("\n") && !shellSets.has(name)) assert.equal(env.get(name), value, `${name} is missing or changed`);
});

/** A git repo whose project.json names the tracker `kind`. */
const trackedRepo = (kind: string) => {
  const dir = mkdtempSync(join(tmpdir(), `t3f-${kind}-`));
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("mkdir", ["-p", join(dir, ".agentflows")]);
  writeFileSync(join(dir, ".agentflows", "project.json"), JSON.stringify({ tickets: { kind, url: "https://example.test/o/r" }, code: { url: "" } }));
  return dir;
};

test("a run gets AZURE_DEVOPS_EXT_PAT only when its project tracks tickets in Azure Boards (#511)", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const before = process.env.AZURE_DEVOPS_EXT_PAT;
  process.env.AZURE_DEVOPS_EXT_PAT = "pat-marker-511";
  const seen = async (runId: string, payload: Record<string, string>) => {
    const out = join(runsDir, `${runId}.txt`);
    const detail = await simulate("pat", lib(oneCommand("pat", `printf %s "\${AZURE_DEVOPS_EXT_PAT-unset}" > ${JSON.stringify(out)}`)), payload, script({}), runsDir, runId);
    assert.equal(detail.run.status, "completed", String(detail.run.detail));
    return readFileSync(out, "utf8");
  };
  try {
    const broken = trackedRepo("github");
    writeFileSync(join(broken, ".agentflows", "project.json"), "{ not json");
    assert.equal(await seen("azure", { project: trackedRepo("azure") }), "pat-marker-511");
    assert.equal(await seen("github", { project: trackedRepo("github") }), "unset");
    assert.equal(await seen("none", { project: trackedRepo("none") }), "unset");
    assert.equal(await seen("no-project", {}), "unset", "no project input: dropped");
    assert.equal(await seen("broken", { project: broken }), "unset", "a project.json that can't be read: dropped");
  } finally {
    if (before === undefined) delete process.env.AZURE_DEVOPS_EXT_PAT;
    else process.env.AZURE_DEVOPS_EXT_PAT = before;
  }
});

test("a resumed runner scopes the token again: a GitHub project's run doesn't get it after a restart either (#511)", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const before = process.env.AZURE_DEVOPS_EXT_PAT;
  process.env.AZURE_DEVOPS_EXT_PAT = "pat-marker-511";
  const print = (file: string) => `printf %s "\${AZURE_DEVOPS_EXT_PAT-unset}" > ${JSON.stringify(join(runsDir, file))}`;
  const flow = flowOf("pat-resume", ["first"], [
    command("first", print("first.txt")),
    { id: "ask", kind: "human", name: "Go on?", title: "Go on?", choices: [{ id: "go", name: "Go" }, { id: "stop", name: "Stop" }] },
    command("second", print("second.txt")),
    { id: "done", kind: "end", name: "Done" },
  ], [["first", "pass", "ask"], ["first", "fail", "done"], ["ask", "go", "second"], ["ask", "stop", "done"], ["second", "pass", "done"], ["second", "fail", "done"]]);
  try {
    const payload = { project: trackedRepo("github") };
    const first = start("pat-resume", lib(flow), payload, script({}), runsDir, "resume-pat");
    await until(runsDir, "resume-pat", waiting);
    await kill(runsDir, "resume-pat");
    await first;
    const second = start("pat-resume", lib(flow), payload, script({}), runsDir, "resume-pat");
    await until(runsDir, "resume-pat", waiting);
    answerQuestion(runsDir, "resume-pat", "ask", "go");
    await second;
    assert.equal(read(runsDir, "resume-pat").run.status, "completed");
    assert.equal(events(runsDir, "resume-pat").filter((e) => e.event === "run_resumed").length, 1, "the second runner resumed the run");
    assert.equal(readFileSync(join(runsDir, "first.txt"), "utf8"), "unset");
    assert.equal(readFileSync(join(runsDir, "second.txt"), "utf8"), "unset", "the resumed runner dropped it too");
  } finally {
    if (before === undefined) delete process.env.AZURE_DEVOPS_EXT_PAT;
    else process.env.AZURE_DEVOPS_EXT_PAT = before;
  }
});

test("a command step's message is its output, then the exit code line, then the script (#377)", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const printed = await simulate("printed", lib(oneCommand("printed", "echo done; echo more")), {}, script({}), runsDir, "printed");
  assert.equal((printed.run.result as { message: string }).message, "done\nmore\n\nexit code 0\n$ echo done; echo more");
  // With no output the exit code line still starts after a newline, so a rule matching `\nexit code 4\n` still matches.
  const silent = await simulate("silent", lib(oneCommand("silent", "exit 4")), {}, script({}), runsDir, "silent");
  assert.equal((silent.run.result as { message: string }).message, "\n\nexit code 4\n$ exit 4");
  assert.match((silent.run.result as { message: string }).message, new RegExp("\nexit code 4\n"));
});

test("a command timeout takes the fail exit with a timed out line", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const detail = await simulate("slow-cmd", lib(oneCommand("slow-cmd", "echo started; sleep 60", { timeout: "1 second" })), {}, script({}), runsDir, "slow-cmd");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const { ending, message } = detail.run.result as { ending: string; message: string };
  assert.equal(ending, "failed");
  assert.match(message, /exit code 1/);
  // Under load the shell can outlive its killed child long enough to report it on stderr ("Killed: 9  sleep 60", #428),
  // and stderr follows stdout, so whole lines may sit between the output and the timed out line.
  assert.match(message, /^started\n(?:.*\n)*\[timed out after 1 second\]\n\nexit code 1\n\$ echo started; sleep 60$/);
});

test("a timed-out command ends even when a process that left its group holds the output pipe", { timeout: 15000 }, async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const pid = join(runsDir, "pid");
  try {
    const detail = await simulate("escape", lib(oneCommand("escape", escapeCommand(pid), { timeout: "1 second" })), {}, script({}), runsDir, "escape");
    assert.match((detail.run.result as { message: string }).message, /^(?:.*\n)*\[timed out after 1 second\]\n\nexit code 1\n\$ /, "the shell may report its killed child first (#428)");
  } finally {
    sweep(pidsIn(pid));
  }
});

test("a cancelled command's runner exits even when a process that left its group holds the output pipe", { timeout: 15000 }, async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const pid = join(runsDir, "pid");
  try {
    const live = start("escape-cancel", lib(oneCommand("escape-cancel", escapeCommand(pid))), {}, script({}), runsDir, "escape-cancel");
    await until(runsDir, "escape-cancel", (d) => running("cmd")(d) && pidsIn(pid).length === 1);
    const cancelled = Date.now();
    cancelRun(runsDir, "escape-cancel", "Stop it.");
    await live;
    assert.ok(Date.now() - cancelled < 5000, `the runner took ${Date.now() - cancelled} ms to exit`);
    assert.equal(read(runsDir, "escape-cancel").run.status, "cancelled");
  } finally {
    sweep(pidsIn(pid));
  }
});

const transcript = (runsDir: string, runId: string, step: string) =>
  readFileSync(join(runsDir, runId, "steps", `${step}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const prompts = (runsDir: string, runId: string, step: string) => transcript(runsDir, runId, step).filter((u) => u.kind === "prompt").map((u) => u.text as string);
const single = flowOf("single", ["a"], [agent("a"), { id: "end", kind: "end", name: "End" }], [["a", "done", "end"]]);

test("a rejected result gets a correction prompt on the same session, and the corrected result completes the step", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const rejected: SimScript = { agents: { a: [{ exit: "done", message: "fixed", delayMs: 5, rejected: [{ exit: "nope", message: "x" }] }] } };
  const detail = await simulate("single", lib(single), {}, rejected, runsDir, "fix");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const step = detail.steps.find((s) => s.name === "a")!;
  assert.deepEqual(step.result, { value: { exit: "done", message: "fixed" }, thread: "sim-thread-fix-a" });
  assert.equal(step.threadId, "sim-thread-fix-a");
  const asked = prompts(runsDir, "fix", "a");
  assert.equal(asked.length, 2);
  assert.match(asked[0], /^Do it\./);
  assert.match(asked[1], /^The result you submitted does not fit: Expected "done"[\s\S]*Do not redo the work: call `submit_output` again with a corrected result\.$/);
});

test("three rejected results fail the agent step after two corrections and pause the run", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const wrong = { exit: "nope", message: "x" };
  const rejected: SimScript = { agents: { a: [{ exit: "done", message: "never", delayMs: 5, rejected: [null, wrong, wrong] }] } };
  const detail = await simulate("single", lib(single), {}, rejected, runsDir, "fail");
  assert.equal(detail.run.status, "paused");
  assert.equal(detail.run.endedAt, null);
  const step = detail.steps.find((s) => s.name === "a")!;
  assert.equal(step.status, "failed");
  assert.match(String(step.detail), /the agent's result did not fit: Expected "done"/);
  const asked = prompts(runsDir, "fail", "a");
  assert.equal(asked.length, 3, "the brief and two corrections");
  assert.equal(asked[1], "Your turn ended without an accepted result. Do not redo the work: call `submit_output` now with the result of what you did.");
  assert.match(asked[2], /^The result you submitted does not fit/);
});

test("parallel branches that continue one session take turns on it; other agent steps still run side by side", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runner-"));
  const nodes = [agent("plan"), agent("b1", { continueThreadOf: "plan" }), agent("b2", { continueThreadOf: "plan" }), agent("free"), { id: "j", kind: "join", name: "Join" } as FlowNode, { id: "end", kind: "end", name: "End" } as FlowNode];
  const forked = flowOf("forked", ["plan"], nodes, [["plan", "done", "b1"], ["plan", "done", "b2"], ["plan", "done", "free"], ["b1", "done", "j"], ["b2", "done", "j"], ["free", "done", "j"], ["j", "output", "end"]]);
  const detail = await simulate("forked", lib(forked), {}, script({ plan: 0, b1: 600, b2: 600, free: 600 }), runsDir, "forked");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  const log = events(runsDir, "forked");
  // Branch steps are named <node>@<branch>.
  const at = (event: string, node: string) => log.findIndex((e) => e.event === event && e.step && nodeIdOfStep(e.step) === node && (event !== "step_updated" || String(e.set.detail).startsWith("Do it.")));
  const [first, second] = ["b1", "b2"].sort((a, b) => at("step_updated", a) - at("step_updated", b));
  assert.ok(at("step_completed", first) < at("step_updated", second), "the second branch opened the session only after the first was done with it");
  assert.ok(at("step_updated", "free") < at("step_completed", first), "a step on its own session did not wait");
});
