// Packs the package, installs the tarball into a temp folder and starts the submit_output server from there, the way an
// agent step does from an install: the path comes from the installed acp.js, so a path to a file the tarball lacks fails (#174).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { peer } from "../../src/runner/jsonrpc.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("the installed package starts the submit_output server", { timeout: 180_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-pack-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const npm = (args: string[], cwd: string) => execFileSync("npm", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  // `prepack` builds, so the tarball is the one `npm publish` and CI's `npm pack` make. Its build output goes to stdout
  // too, so `--json` can't be parsed; npm pack prints the tarball's name as its last line, and the fresh folder must hold
  // only that file.
  const tarball = npm(["pack", "--pack-destination", dir], root).trim().split("\n").at(-1) ?? "";
  assert.deepEqual(readdirSync(dir), [tarball], "npm pack wrote exactly the tarball it named");
  const app = join(dir, "app");
  mkdirSync(app);
  npm(["init", "-y"], app);
  npm(["install", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts", join(dir, tarball)], app);

  // The guide copies the hand-off skill out of the installed package (#396).
  assert.ok(existsSync(join(app, "node_modules", "agentflows-studio", "skills", "hand-off-to-a-flow", "SKILL.md")), "the package ships the hand-off skill");

  const acpJs = join(app, "node_modules", "agentflows-studio", "dist", "src", "runner", "acp.js");
  const serverPath = execFileSync(process.execPath, ["--input-type=module", "-e", `console.log((await import(${JSON.stringify(acpJs)})).SUBMIT_MCP)`], {
    cwd: app,
    encoding: "utf8",
  }).trim();
  assert.match(serverPath, /node_modules\/agentflows-studio\/dist\/src\/runner\/submit-mcp\.js$/);

  writeFileSync(join(dir, "schema.json"), JSON.stringify({ type: "object", properties: { exit: { type: "string", enum: ["done"] } }, required: ["exit"] }));
  const child = spawn(process.execPath, [serverPath, join(dir, "schema.json"), join(dir, "results.jsonl")], { cwd: app, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  // A server that fails to start or exits fails every pending and later request at once, not at the timeout. acp.ts waits
  // for stdout to end after `exit`, so the last lines are read, and skips `close` because an agent's tool can hold stderr
  // open. Here stderr is inherited and the server starts no tools, so `close` gives the same order without the wait.
  const mcp = peer(child.stdout, child.stdin);
  child.on("error", (e) => mcp.fail(e));
  child.on("close", (code, sig) => mcp.fail(new Error(`the submit server exited (${sig ?? `code ${code}`})`)));
  child.stdin.on("error", () => {});
  await mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const { tools } = await mcp.request("tools/list");
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ["submit_output"]);
  const called = await mcp.request("tools/call", { name: "submit_output", arguments: { exit: "done" } });
  assert.equal(called.isError, false);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "results.jsonl"), "utf8")), { output: { exit: "done" } });
});
