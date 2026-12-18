// A permission question reads as a summary (#479): what the agent wants to do and on what, from the tool call's details,
// with the whole input behind Details.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { INPUT_LIMIT, permissionDetails } from "../src/model/permission.ts";
import type { RunDetail } from "../src/model/run.ts";
import { answerQuestion, readRun } from "../src/runner/host.ts";
import { startSim, type SimScript } from "../src/sim/run.ts";
import { clip, permissionView } from "../web/src/permission-ask.ts";

test("a command, a file edit, a read and a fetch each say what the agent wants to do and on what", () => {
  const command = permissionView(permissionDetails({ title: "Run tests", kind: "execute", rawInput: { command: "npm test -- --watch=false" } }));
  assert.deepEqual([command.action, command.target], ["run a command", { label: "Command", text: "npm test -- --watch=false" }]);
  const edit = permissionView(permissionDetails({ title: "Edit slugify.js", kind: "edit", locations: [{ path: "/repo/slugify.js" }], rawInput: { file_path: "/repo/slugify.js", old_string: "a", new_string: "b" } }));
  assert.deepEqual([edit.action, edit.target], ["edit a file", { label: "File", text: "/repo/slugify.js" }]);
  const read = permissionView(permissionDetails({ title: "Read change.txt", kind: "read", rawInput: { file_path: "/tmp/change.txt", offset: 1 } }));
  assert.deepEqual([read.action, read.target], ["read a file", { label: "File", text: "/tmp/change.txt" }]);
  const fetch = permissionView(permissionDetails({ title: "Fetch docs", kind: "fetch", rawInput: { url: "https://example.com/docs", prompt: "summarize" } }));
  assert.deepEqual([fetch.action, fetch.target], ["fetch a URL", { label: "URL", text: "https://example.com/docs" }]);
  assert.match(command.allows, /this one call only/);
});

test("details come from the tool call's own fields: an argv command, several files, an MCP tool, and a kind left out", () => {
  const d = permissionDetails({ title: "x", rawInput: { command: ["git", "status"] } });
  assert.equal(d.command, "git status");
  assert.equal(permissionView(d).action, "run a command", "a command with no kind still reads as one");
  assert.deepEqual(permissionDetails({ title: "x", kind: "edit", locations: [{ path: "/a" }, { path: "/b" }, { path: "/a" }] }).paths, ["/a", "/b"]);
  assert.deepEqual(permissionView(permissionDetails({ title: "x", kind: "edit", locations: [{ path: "/a" }, { path: "/b" }] })).target, { label: "Files", text: "/a\n/b" });
  const mcp = permissionView(permissionDetails({ title: "x", kind: "other", _meta: { is_mcp_tool_call: true }, rawInput: { server: "github", tool: "create_issue", arguments: {} } }));
  assert.deepEqual([mcp.action, mcp.target], ["use a tool", { label: "Tool", text: "create_issue on github" }]);
  // Arguments that happen to be called server and tool don't name an MCP tool unless the agent marks the call as one.
  assert.equal(permissionDetails({ title: "x", kind: "other", rawInput: { server: "github", tool: "create_issue" } }).mcp, undefined);
  assert.equal(permissionView(permissionDetails({ title: "x", kind: "made-up" })).action, "use a tool");
  assert.equal(permissionDetails({ title: "x" }).input, undefined);
});

test("an argv command keeps its argument boundaries; a file tool's sub-command never hides its file; a search names its pattern", () => {
  assert.equal(permissionDetails({ title: "x", rawInput: { command: ["rm", "-rf", "build dir"] } }).command, "rm -rf 'build dir'");
  assert.equal(permissionDetails({ title: "x", rawInput: { command: ["bash", "-lc", "a && b"] } }).command, "bash -lc 'a && b'");
  assert.equal(permissionDetails({ title: "x", rawInput: { command: ["echo", "it's"] } }).command, `echo 'it'\\''s'`);
  const create = permissionView(permissionDetails({ title: "x", kind: "edit", rawInput: { command: "create", path: "/etc/hosts", file_text: "…" } }));
  assert.deepEqual(create.target, { label: "File", text: "/etc/hosts" });
  const grep = permissionView(permissionDetails({ title: "x", kind: "search", rawInput: { pattern: "API_KEY", path: "/home/me" } }));
  assert.deepEqual([grep.action, grep.target], ["search files", { label: "Search", text: "for API_KEY\nin /home/me" }]);
});

test("what an answer does follows the options the agent offered", () => {
  const allows = (offers?: string[]) => permissionView(permissionDetails({ title: "x", kind: "execute", rawInput: { command: "ls" } }, offers)).allows;
  assert.match(allows(["allow_once", "allow_always", "reject_once"]), /^Approve allows this one call only.*Deny refuses it, and the agent goes on without it\.$/);
  assert.match(allows(["allow_always", "reject_once"]), /later calls like it/);
  assert.match(allows(["allow_once"]), /Deny cancels the step's turn/);
  assert.match(allows(["reject_once"]), /approving cancels the step's turn/);
  assert.match(allows(), /this one call only/, "a simulated request with no list asks once per call");
  assert.match(allows(["allow_once", "reject_once"]), /Approve for this step also lets the agent run any command again without asking until the step ends/);
  assert.doesNotMatch(allows(["allow_always", "reject_once"]), /Approve for this step/, "not offered without allow-once (#478)");
});

test("a long input is cut at the limit and says its whole length; the page cuts it again behind Show all", () => {
  const long = permissionDetails({ title: "Write", kind: "edit", rawInput: { content: "x".repeat(INPUT_LIMIT * 2) } });
  assert.equal(long.input!.length, INPUT_LIMIT);
  assert.ok(long.inputLength! > INPUT_LIMIT * 2);
  assert.deepEqual(clip("abcdef", 4), { shown: "abcd", cut: true });
  assert.deepEqual(clip("abc", 4), { shown: "abc", cut: false });
});

test("a permission question carries the tool call's details beside its text", async (t) => {
  const flow: Flow = {
    format: "agentflows/v1", id: "one", name: "one", version: 1, inputs: [], project: "/tmp", start: ["look"],
    nodes: [{ id: "look", kind: "agent", name: "Look", prompt: "Look.", exits: [{ id: "done", name: "Done" }] }, { id: "end", kind: "end", name: "End" }],
    edges: [{ from: "look", exit: "done", to: "end" }],
  };
  const script: SimScript = { agents: { look: [{ exit: "done", message: "ok", delayMs: 20, permissions: [{ title: "Run tests", toolKind: "execute", input: { command: "npm test" } }] }] } };
  const runsDir = mkdtempSync(join(tmpdir(), "flows-permission-"));
  const runner = startSim("one", new Map([["one", flow]]), {}, script, runsDir, "r", "approval-required");
  runner.ref();
  // A failed assertion leaves the runner waiting on the question: stop it so the test run ends.
  t.after(() => {
    runner.kill();
    rmSync(runsDir, { recursive: true, force: true });
  });
  const ended = once(runner, "exit");
  const read = () => readRun(join(runsDir, "r")) as RunDetail | undefined;
  // The runner journals the question's step, then its request, then the run waiting on it (#548): wait for that last
  // write, not for the step, which can be read before its request lands. The deadline only catches a hang; a runner
  // that exits first fails at once, with its log.
  for (const start = Date.now(); read()?.run.detail !== "question look/permission-1"; await new Promise((r) => setTimeout(r, 50))) {
    if (runner.exitCode !== null || runner.signalCode !== null) {
      const log = join(runsDir, "r", "runner.log");
      assert.fail(`the runner exited (${runner.exitCode ?? runner.signalCode}) before the question opened:\n${existsSync(log) ? readFileSync(log, "utf8") : "(no runner.log)"}`);
    }
    if (Date.now() - start > 120_000) assert.fail("the question never opened");
  }
  assert.equal(read()!.run.status, "waiting");
  const ask = read()!.steps.find((s) => s.name === "look/permission-1");
  assert.ok(ask, "the question's step");
  assert.deepEqual(ask.request?.data?.permission, { title: "Run tests", toolKind: "execute", command: "npm test", input: '{\n  "command": "npm test"\n}', offers: ["allow_once", "allow_always", "reject_once"] });
  assert.equal(ask.request?.data?.message, '{\n  "command": "npm test"\n}', "the text stays for older readers");
  answerQuestion(runsDir, "r", "look/permission-1", "approve");
  await ended;
  assert.equal(read()!.run.status, "completed");
});
