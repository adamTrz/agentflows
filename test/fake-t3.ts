// A stand-in for the `t3` CLI: it lists one open T3 run, a moment late, as a T3 just starting up would.
// `--down-if <file>` before the T3 arguments makes it fail, as a T3 that stopped would, once that file exists.
// With FAKE_T3_SIGNALS set, `workflow signal` appends its arguments to that file as a JSON line.
// With FAKE_T3_CALLS set, `workflow list` appends a line to that file once it has answered.
import { appendFileSync, existsSync } from "node:fs";

const args = process.argv.slice(2);
if (args[0] === "--down-if" && existsSync(args.splice(0, 2)[1])) process.exit(1);
const [, command] = args;
// A positional run id follows `--`.
const runId = args.includes("--") ? args[args.indexOf("--") + 1] : undefined;
const run = {
  runId: "t3-ask-1",
  workflow: "flow-investigate-and-decide",
  version: 1,
  title: "Investigate and decide",
  status: "waiting",
  detail: null,
  result: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  endedAt: null,
};
const request = { title: "Worth fixing?", choices: ["yes", "no"] };
const step = { name: "answer", kind: "ask", status: "running", attempts: 1, detail: null, threadId: null, result: null, startedAt: run.startedAt, endedAt: null, request };
if (command === "list") {
  await new Promise((r) => setTimeout(r, 300));
  console.log(JSON.stringify([run]));
  if (process.env.FAKE_T3_CALLS) appendFileSync(process.env.FAKE_T3_CALLS, "list\n");
} else if (command === "show" && runId === run.runId) console.log(JSON.stringify({ run, steps: [step] }));
else if (command === "questions") console.log("[]");
else if (command === "signal" && process.env.FAKE_T3_SIGNALS) appendFileSync(process.env.FAKE_T3_SIGNALS, JSON.stringify(args.slice(2)) + "\n");
else process.exit(1);
