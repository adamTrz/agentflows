// Packs the package, installs the tarball into a temp folder and starts the submit_output server from there, the way an
// agent step does from an install: the path comes from the installed acp.js, so a path to a file the tarball lacks fails (#174).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  const tarball = npm(["pack", "--silent", "--pack-destination", dir], root).trim().split("\n").at(-1)!;
  const app = join(dir, "app");
  mkdirSync(app);
  npm(["init", "-y"], app);
  npm(["install", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts", join(dir, tarball)], app);

  const acp = join(app, "node_modules", "agentflows-studio", "dist", "src", "runner", "acp.js");
  const server = execFileSync(process.execPath, ["--input-type=module", "-e", `console.log((await import(${JSON.stringify(acp)})).SUBMIT_MCP)`], {
    cwd: app,
    encoding: "utf8",
  }).trim();
  assert.match(server, /node_modules\/agentflows-studio\/dist\/src\/runner\/submit-mcp\.js$/);

  writeFileSync(join(dir, "schema.json"), JSON.stringify({ type: "object", properties: { exit: { type: "string", enum: ["done"] } }, required: ["exit"] }));
  const child = spawn(process.execPath, [server, join(dir, "schema.json"), join(dir, "results.jsonl")], { cwd: app, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => child.kill());
  const exited = new Promise<never>((_, reject) => child.once("exit", (code) => reject(new Error(`the submit server exited with ${code}`))));
  const mcp = peer(child.stdout, child.stdin);
  await Promise.race([mcp.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } }), exited]);
  const { tools } = await Promise.race([mcp.request("tools/list"), exited]);
  assert.deepEqual(tools.map((tool: { name: string }) => tool.name), ["submit_output"]);
});
