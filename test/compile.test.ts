import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { compileFlow, loadLibrary } from "../src/compiler/compile.ts";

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
    assert.match(runner, /runShell\(signal, command, cwd, node\.timeout\)/, id);
  }
});
