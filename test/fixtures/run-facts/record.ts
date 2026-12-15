// Records the sim runs test/run-facts.test.ts reads: `node test/fixtures/run-facts/record.ts`. Sim agents only; it
// keeps each run's run.json, log.jsonl and step transcripts, and drops the rest (runner.log, start.json, workflow.ts).
import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Flow } from "../../../src/model/flow.ts";
import { answerQuestion } from "../../../src/runner/host.ts";
import { cancelRun } from "../../../src/runner/runner.ts";
import { simulate, startSim } from "../../../src/sim/run.ts";

const here = new URL(".", import.meta.url).pathname;
const runs = mkdtempSync(join(tmpdir(), "run-facts-"));

const flow: Flow = {
  format: "agentflows/v1",
  id: "facts",
  name: "Facts",
  version: 1,
  inputs: [],
  project: "/tmp",
  start: ["draft"],
  nodes: [
    { id: "draft", kind: "agent", name: "Draft", prompt: "Draft it.", exits: [{ id: "done", name: "Done" }] },
    { id: "review", kind: "human", name: "Review", title: "Approve the draft?", choices: [{ id: "approve", name: "Approve" }, { id: "reject", name: "Reject", requireReason: true }] },
    { id: "build", kind: "agent", name: "Build", prompt: "Build it.", retries: 1, exits: [{ id: "done", name: "Done" }] },
    { id: "shipped", kind: "end", name: "Shipped" },
  ],
  edges: [
    { from: "draft", exit: "done", to: "review" },
    { from: "review", exit: "reject", to: "draft" },
    { from: "review", exit: "approve", to: "build" },
    { from: "build", exit: "done", to: "shipped" },
  ],
};
const library = new Map([[flow.id, flow]]);

/** Answers each Human step as it opens, in order; with `cancel`, cancels the run at the first question left unanswered. */
function answerer(runId: string, answers: { step: string; choice: string; reason?: string }[], cancel = false) {
  const timer = setInterval(() => {
    const file = join(runs, runId, "run.json");
    if (!existsSync(file)) return;
    const open = JSON.parse(readFileSync(file, "utf8")).steps.find((s: { kind: string; status: string }) => s.kind === "ask" && s.status === "running");
    if (!open) return;
    if (cancel && !answers.length) {
      clearInterval(timer);
      cancelRun(runs, runId, "cancelled from the terminal");
    } else if (answers[0]?.step === open.name) {
      const a = answers.shift()!;
      answerQuestion(runs, runId, a.step, a.choice, a.reason);
    }
  }, 50);
  return () => clearInterval(timer);
}

// finished: the reviewer sends the first draft back with a reason, the second draft needs a correction prompt, and
// build's first attempt fails and its retry succeeds.
let stop = answerer("finished", [{ step: "review", choice: "reject", reason: "It misses the empty-string case." }, { step: "review#2", choice: "approve" }]);
await simulate("facts", library, {}, {
  agents: {
    draft: [
      { exit: "done", message: "First draft.", delayMs: 30 },
      { exit: "done", message: "Second draft, with the empty string.", delayMs: 30, rejected: [{ exit: "nope", message: "x" }] },
    ],
    build: [
      { exit: "done", message: "", fail: "the agent's turn was cut short: refusal", delayMs: 30 },
      { exit: "done", message: "Built.", delayMs: 30 },
    ],
  },
}, runs, "finished");
stop();

// cancelled: cancelled while the Human step waits.
stop = answerer("cancelled", [], true);
const child = startSim("facts", library, {}, { agents: { draft: [{ exit: "done", message: "Only draft.", delayMs: 30 }] } }, runs, "cancelled");
child.ref();
await once(child, "exit");
stop();

// failed: both of build's attempts fail and no failed exit is wired, so the run pauses on the error.
stop = answerer("failed", [{ step: "review", choice: "approve" }]);
await simulate("facts", library, {}, {
  agents: { draft: [{ exit: "done", message: "Draft.", delayMs: 30 }], build: [{ exit: "done", message: "", fail: "timed out after 30 minutes", delayMs: 30 }] },
}, runs, "failed");
stop();

for (const id of ["finished", "cancelled", "failed"]) {
  const to = join(here, "runs", id);
  rmSync(to, { recursive: true, force: true });
  for (const f of ["runner.log", "start.json", "workflow.ts", "sim.json", "cancel.json", "answers", "lock"]) rmSync(join(runs, id, f), { recursive: true, force: true });
  cpSync(join(runs, id), to, { recursive: true });
}
rmSync(runs, { recursive: true, force: true });
