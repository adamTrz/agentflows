// A stand-in for the `t3` CLI: it lists one open T3 run, a moment late, as a T3 just starting up would.
export {};

const [, command, runId] = process.argv.slice(2);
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
} else if (command === "show" && runId === run.runId) console.log(JSON.stringify({ run, steps: [step] }));
else if (command === "questions") console.log("[]");
else process.exit(1);
