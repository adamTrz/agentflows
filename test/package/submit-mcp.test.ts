// Packs the package, installs the tarball into a temp folder and starts the submit_output server from there, the way an
// agent step does from an install: the path comes from the installed acp.js, so a path to a file the tarball lacks fails (#174).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  execFileSync("npm", ["run", "build"], { cwd: root, stdio: ["ignore", process.stderr, "inherit"] });
  const [{ filename: tarball }] = JSON.parse(npm(["pack", "--json", "--ignore-scripts", "--pack-destination", dir], root));
  const app = join(dir, "app");
  mkdirSync(app);
  npm(["init", "-y"], app);
  npm(["install", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts", join(dir, tarball)], app);

  const acpJs = join(app, "node_modules", "agentflows-studio", "dist", "src", "runner", "acp.js");
  const serverPath = execFileSync(process.execPath, ["--input-type=module", "-e", `console.log((await import(${JSON.stringify(acpJs)})).SUBMIT_MCP)`], {
    cwd: app,
    encoding: "utf8",
  }).trim();
  assert.match(serverPath, /node_modules\/agentflows-studio\/dist\/src\/runner\/submit-mcp\.js$/);

  writeFileSync(join(dir, "schema.json"), JSON.stringify({ type: "object", properties: { exit: { type: "string", enum: ["done"] } }, required: ["exit"] }));
  const child = spawn(process.execPath, [serverPath, join(dir, "schema.json"), join(dir, "results.jsonl")], { cwd: app, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const exited = new Promise<never>((_, reject) => child.once("exit", (code) => reject(new Error(`the submit server exited with ${code}`))));
  const mcp = peer(child.stdout, child.stdin);
  await Promise.race([mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }), exited]);
  const { tools } = await Promise.race([mcp.request("tools/list"), exited]);
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ["submit_output"]);
  const called = await Promise.race([mcp.request("tools/call", { name: "submit_output", arguments: { exit: "done" } }), exited]);
  assert.equal(called.isError, false);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "results.jsonl"), "utf8")), { output: { exit: "done" } });
});
