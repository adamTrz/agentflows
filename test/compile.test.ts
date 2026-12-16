import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { Effect, Option, Schema } from "effect";
import { compileFlow, loadLibrary } from "../src/compiler/compile.ts";
import type { Flow } from "../src/model/flow.ts";

const root = new URL("..", import.meta.url).pathname;
const library = loadLibrary(join(root, "flows"));
const interpreter = readFileSync(join(root, "src/runtime/interpreter.ts"), "utf8").split("// --- inline below ---\n")[1];

test("T3 output keeps the exec runShell and the interpreter byte for byte; runner output swaps it", () => {
  for (const id of library.keys()) {
    const t3 = compileFlow(id, library).source;
    assert.equal(t3.split("\n")[1], `import { exec } from "node:child_process";`, id);
    assert.ok(t3.endsWith(interpreter), `${id}: T3 output ends with the interpreter as written`);
    const runner = compileFlow(id, library, "runner").source;
    assert.equal(runner.split("\n")[1], `import { spawn } from "node:child_process";`, id);
    assert.doesNotMatch(runner, /[^.]exec\(/, id);
    assert.match(runner, /runShell\(signal, files, command, cwd, node\.timeout\)/, id);
  }
});

// #127: T3's own default is full-access, so the T3 file names the mode of every agent node that sets none.
test("T3 output gives agent nodes with no runtimeMode the default mode; runner output leaves it to the host", async () => {
  const flow: Flow = {
    format: "agentflows/v1", id: "modes", name: "modes", version: 1, inputs: [], project: "/tmp", start: ["review"],
    nodes: [
      { id: "review", kind: "agent", name: "Review", prompt: "Review the PR.", exits: [{ id: "done", name: "Done" }] },
      { id: "build", kind: "agent", name: "Build", prompt: "Build it.", runtimeMode: "full-access", exits: [{ id: "done", name: "Done" }] },
      { id: "end", kind: "end", name: "end" },
    ],
    edges: [{ from: "review", exit: "done", to: "build" }, { from: "build", exit: "done", to: "end" }],
  };
  const modes = async (source: string) => {
    const seen: Record<string, unknown> = {};
    const defs: { body: (p: unknown) => Effect.Effect<unknown> }[] = [];
    const T3 = {
      workflow: (_name: string, _opts: unknown, body: (p: unknown) => Effect.Effect<unknown>) => (defs.push({ body }), body),
      agent: (name: string, options: { runtimeMode?: string }) => ((seen[name] = options.runtimeMode), Effect.succeed({ thread: name, value: { exit: "done", message: "" } })),
      title: () => Effect.succeed(undefined),
      step: (_name: string, _opts: unknown, effect: Effect.Effect<unknown>) => effect,
    };
    Object.assign(globalThis, { T3, Effect, Schema, Option });
    const dir = mkdtempSync(join(tmpdir(), "t3f-modes-"));
    try {
      writeFileSync(join(dir, "w.mjs"), source);
      await import(pathToFileURL(join(dir, "w.mjs")).href);
      await Effect.runPromise(defs.at(-1)!.body({}));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    return seen;
  };
  const library = new Map([["modes", flow]]);
  assert.deepEqual(await modes(compileFlow("modes", library).source), { review: "approval-required", build: "full-access" });
  assert.deepEqual(await modes(compileFlow("modes", library, "t3", "auto").source), { review: "auto", build: "full-access" }, "config.json's mode, as passed at install");
  const runner = compileFlow("modes", library, "runner").source;
  assert.match(runner, /^const DEFAULT_RUNTIME_MODE = undefined;$/m, "the runner applies config.json's mode at start");
});
