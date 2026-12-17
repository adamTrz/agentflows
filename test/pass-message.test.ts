// A command node's passMessage (#403): its message is its result, a `---` line, then the incoming message. Off by default.
// The Flows runner and the simulator run one interpreter (ADR-0002, ADR-0003), so `simulate` covers both; T3 runs its compile.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Effect, Option, Schema } from "effect";
import { compileFlow } from "../src/compiler/compile.ts";
import type { Flow } from "../src/model/flow.ts";
import { validateFlow } from "../src/model/validate.ts";
import { agentNode, done, run } from "./retry-flows.ts";

const project = mkdtempSync(join(tmpdir(), "t3f-pass-message-"));

/** An agent, then a command, then an ending: the shape #403 is about. */
const agentThenCommand = (extra: object = {}): Flow => ({
  format: "agentflows/v1",
  id: "pass-message",
  name: "Pass message",
  version: 1,
  inputs: [],
  project,
  start: ["try"],
  nodes: [
    agentNode(),
    { id: "check", kind: "command", name: "Check", command: "echo checked", ...extra },
    { id: "ok", kind: "end", name: "OK" },
    { id: "no", kind: "end", name: "No" },
  ],
  edges: [
    { from: "try", exit: "done", to: "check" },
    { from: "check", exit: "pass", to: "ok" },
    { from: "check", exit: "fail", to: "no" },
  ],
});

const own = "checked\n\nexit code 0\n$ echo checked";

test("with passMessage, a command step's message is its result, a --- line, then the incoming message", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await run(agentThenCommand({ passMessage: true }), { agents: { try: [done("The plan.")] } }, runsDir, "on");
  assert.equal(detail.run.status, "completed", String(detail.run.detail));
  assert.deepEqual(detail.run.result, { ending: "ok", message: `${own}\n\n---\nThe plan.` });
});

test("without passMessage, or with it false, the result replaces the incoming message as before", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  for (const [id, extra] of [["off", {}], ["false", { passMessage: false }]] as const) {
    const detail = await run(agentThenCommand(extra), { agents: { try: [done("The plan.")] } }, runsDir, id);
    assert.deepEqual(detail.run.result, { ending: "ok", message: own }, id);
  }
});

test("on T3, passMessage passes the incoming message on the same way", async () => {
  const flow = agentThenCommand({ passMessage: true });
  const bodies: ((payload: object) => Effect.Effect<unknown, unknown>)[] = [];
  const T3 = {
    workflow: (_name: string, _opts: unknown, body: (payload: object) => Effect.Effect<unknown, unknown>) => (bodies.push(body), body),
    agent: Object.assign(() => Effect.succeed({ value: { exit: "done", message: "The plan." }, thread: { threadId: "t" } }), {
      try: () => Effect.succeed({ outcome: "done", value: { exit: "done", message: "The plan." }, thread: { threadId: "t" } }),
    }),
    step: (_name: string, _opts: unknown, effect: Effect.Effect<unknown>) => effect,
    title: () => Effect.void,
    stop: (reason: string) => Effect.fail(new Error(reason)),
    ask: () => Effect.die(new Error("no ask")),
    invoke: () => Effect.die(new Error("no invoke")),
  };
  const file = join(mkdtempSync(join(tmpdir(), "t3f-t3-")), "flow.mjs");
  writeFileSync(file, compileFlow(flow.id, new Map([[flow.id, flow]]), "t3").source);
  Object.assign(globalThis, { T3, Effect, Schema, Option });
  await import(pathToFileURL(file).href);
  const result = await Effect.runPromise(bodies.at(-1)!({}) as Effect.Effect<unknown>);
  assert.deepEqual(result, { ending: "ok", message: `${own}\n\n---\nThe plan.` });
});

test("check takes passMessage as true or false only", () => {
  const codes = (extra: object) => validateFlow(agentThenCommand(extra)).map((i) => i.code);
  assert.ok(!codes({ passMessage: true }).includes("invalid_pass_message"));
  assert.ok(!codes({ passMessage: false }).includes("invalid_pass_message"));
  assert.ok(codes({ passMessage: "yes" }).includes("invalid_pass_message"));
  const onAgent = agentThenCommand();
  Object.assign(onAgent.nodes[0], { passMessage: true });
  assert.ok(validateFlow(onAgent).some((i) => i.code === "invalid_pass_message" && i.path.endsWith(".passMessage")), "only command nodes take it");
});

test("with passMessage, a non-zero exit takes fail and still passes the incoming message on", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await run(agentThenCommand({ passMessage: true, command: "echo broke; exit 3" }), { agents: { try: [done("The plan.")] } }, runsDir, "fail");
  assert.deepEqual(detail.run.result, { ending: "no", message: "broke\n\nexit code 3\n$ echo broke; exit 3\n\n---\nThe plan." });
});

test("with passMessage and a retry, the last attempt's result comes first, then the incoming message once", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const marker = join(runsDir, "tried");
  const command = `test -f ${marker} || (touch ${marker} && exit 1)`;
  const detail = await run(agentThenCommand({ passMessage: true, command, retries: 1 }), { agents: { try: [done("The plan.")] } }, runsDir, "retry");
  assert.deepEqual(detail.run.result, { ending: "ok", message: `\n\nexit code 0 (attempt 2 of 2)\n$ ${command}\n\n---\nThe plan.` });
});

test("with passMessage and an empty incoming message, there is no dangling --- line", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await run(agentThenCommand({ passMessage: true }), { agents: { try: [done("")] } }, runsDir, "empty-in");
  assert.deepEqual(detail.run.result, { ending: "ok", message: own });
});

test("with passMessage and a command that prints nothing, the exit code line still leads and the message follows", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await run(agentThenCommand({ passMessage: true, command: "true" }), { agents: { try: [done("The plan.")] } }, runsDir, "empty-out");
  assert.deepEqual(detail.run.result, { ending: "ok", message: "\n\nexit code 0\n$ true\n\n---\nThe plan." });
});

test("with passMessage, a long incoming message is clipped to the message cap", async () => {
  const runsDir = mkdtempSync(join(tmpdir(), "t3f-runs-"));
  const detail = await run(agentThenCommand({ passMessage: true }), { agents: { try: [done("x".repeat(70_000))] } }, runsDir, "long");
  const message = (detail.run.result as { message: string }).message;
  assert.ok(message.startsWith(`${own}\n\n---\n`));
  assert.ok(message.endsWith("\n[cut]"), "cut at the cap");
  assert.equal(message.length, 60_000 + "\n[cut]".length);
});
