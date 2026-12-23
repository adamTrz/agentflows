// Packs the package once, installs the tarball the way users do, and checks what an install needs from it:
// - the submit_output server starts from the installed acp.js's path, so a path to a file the tarball lacks fails (#174);
// - the Copilot extension's install.sh, run as docs/guide/copilot-app.md shows, copies the extension out of a global
//   install and writes its config.json (#494).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { peer } from "../../src/runner/jsonrpc.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const npm = (args: string[], cwd: string, env: NodeJS.ProcessEnv = process.env) =>
  execFileSync("npm", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

let dir = "";
let tarball = "";

before(() => {
  dir = mkdtempSync(join(tmpdir(), "t3f-pack-"));
  // `prepack` builds, so the tarball is the one `npm publish` and CI's `npm pack` make. Its build output goes to stdout
  // too, so `--json` can't be parsed; npm pack prints the tarball's name as its last line, and the fresh folder must hold
  // only that file.
  const name = npm(["pack", "--pack-destination", dir], root).trim().split("\n").at(-1) ?? "";
  assert.deepEqual(readdirSync(dir), [name], "npm pack wrote exactly the tarball it named");
  tarball = join(dir, name);
}, { timeout: 180_000 });
after(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("the installed package starts the submit_output server", { timeout: 120_000 }, async (t) => {
  const app = join(dir, "app");
  mkdirSync(app);
  npm(["init", "-y"], app);
  npm(["install", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts", tarball], app);

  // The guide copies the hand-off skill out of the installed package (#396).
  assert.ok(existsSync(join(app, "node_modules", "agentflows-studio", "skills", "hand-off-to-a-flow", "SKILL.md")), "the package ships the hand-off skill");

  const acpJs = join(app, "node_modules", "agentflows-studio", "dist", "src", "runner", "acp.js");
  const serverPath = execFileSync(process.execPath, ["--input-type=module", "-e", `console.log((await import(${JSON.stringify(acpJs)})).SUBMIT_MCP)`], {
    cwd: app,
    encoding: "utf8",
  }).trim();
  assert.match(serverPath, /node_modules\/agentflows-studio\/dist\/src\/runner\/submit-mcp\.js$/);

  writeFileSync(join(app, "schema.json"), JSON.stringify({ type: "object", properties: { exit: { type: "string", enum: ["done"] } }, required: ["exit"] }));
  const child = spawn(process.execPath, [serverPath, join(app, "schema.json"), join(app, "results.jsonl")], { cwd: app, stdio: ["pipe", "pipe", "inherit"] });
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
  assert.deepEqual(JSON.parse(readFileSync(join(app, "results.jsonl"), "utf8")), { output: { exit: "done" } });
});

test("install.sh installs the Copilot canvas extension from a global install, replacing an old link", { timeout: 120_000 }, () => {
  // A temp HOME and npm prefix, so neither the real ~/.copilot nor the real global packages are touched.
  const home = join(dir, "home");
  const prefix = join(dir, "prefix");
  mkdirSync(home);
  const env = { ...process.env, HOME: home, npm_config_prefix: prefix, PATH: `${dirname(process.execPath)}:${process.env.PATH}` };
  npm(["install", "-g", "--prefer-offline", "--no-audit", "--no-fund", "--ignore-scripts", tarball], dir, env);
  const pkg = join(npm(["root", "-g"], dir, env).trim(), "agentflows-studio");
  const ext = join(home, ".copilot", "extensions", "agentflows");

  // An older install linked the folder to a clone; the script replaces the link and leaves the clone alone.
  const clone = join(dir, "clone-extension");
  mkdirSync(clone);
  writeFileSync(join(clone, "config.json"), "{}");
  mkdirSync(dirname(ext), { recursive: true });
  symlinkSync(clone, ext);

  // The line docs/guide/copilot-app.md shows; an argument names another folder.
  const line = 'sh "$(npm root -g)/agentflows-studio/extensions/copilot/install.sh"';
  const run = (arg = "") => execFileSync("sh", ["-c", `${line}${arg && ` ${JSON.stringify(arg)}`}`], { cwd: dir, env, encoding: "utf8", stdio: "pipe" });
  const cli = [process.execPath, join(realpathSync(pkg), "dist", "src", "cli.js")];
  const readConfig = () => JSON.parse(readFileSync(join(ext, "config.json"), "utf8"));

  const printed = run();
  assert.match(printed, /replacing the link .*copy any field you set there/, "it says the link's config.json stays behind");
  assert.ok(!lstatSync(ext).isSymbolicLink(), "the extension is a copy, not a link");
  assert.equal(readFileSync(join(clone, "config.json"), "utf8"), "{}", "the old link's target is left alone");
  for (const file of ["extension.mjs", "lib.mjs", "package.json"]) assert.ok(existsSync(join(ext, file)), `the copy holds ${file}`);
  assert.equal(readFileSync(join(ext, ".gitignore"), "utf8"), "config.json\n", "config.json stays out of git in a repo");
  const config = readConfig();
  assert.deepEqual(config, { cli });
  assert.ok(printed.includes(JSON.stringify(config)), "it prints the config.json it wrote");

  // Run again, as the guide says to after an update: fields set by hand stay, cli is written afresh.
  writeFileSync(join(ext, "config.json"), JSON.stringify({ cli: ["/old/node", "/old/cli.js"], port: 4800, root: "/data/flows" }));
  run();
  assert.deepEqual(readConfig(), { port: 4800, root: "/data/flows", cli });

  // A link given with a trailing slash is replaced, not followed: its target keeps every file.
  const clone2 = join(dir, "clone2-extension");
  mkdirSync(clone2);
  writeFileSync(join(clone2, "extension.mjs"), "// a clone's");
  rmSync(ext, { recursive: true });
  symlinkSync(clone2, ext);
  run(`${ext}/`);
  assert.deepEqual(readdirSync(clone2), ["extension.mjs"]);
  assert.ok(!lstatSync(ext).isSymbolicLink());

  // A folder there that isn't the extension is left alone, and the script says so.
  rmSync(ext, { recursive: true });
  mkdirSync(ext);
  writeFileSync(join(ext, "notes.txt"), "mine");
  assert.throws(() => run(), /is not an agentflows extension folder/);
  assert.deepEqual(readdirSync(ext), ["notes.txt"]);

  // The package's own extension folder, or one inside it, is refused before anything is removed.
  const own = join(pkg, "extensions", "copilot");
  const before = readdirSync(own).toSorted();
  for (const target of [own, `${own}/`, join(own, "sub")]) {
    assert.throws(() => run(target), /is the extension's own folder in the package/, target);
    assert.deepEqual(readdirSync(own).toSorted(), before, `${target}: the source is untouched`);
  }

  // The extension reads that config, and its command runs the installed CLI.
  const help = execFileSync(config.cli[0], [...config.cli.slice(1), "--help"], { cwd: dir, env, encoding: "utf8" });
  assert.match(help, /^agentflows <command>/);
});

test("the package ships the Copilot extension but never a local config.json", { timeout: 60_000 }, (t) => {
  // A copy of the package's manifest and extension folder, with a config.json like a developer's, packed dry.
  const copy = mkdtempSync(join(tmpdir(), "t3f-files-"));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  cpSync(join(root, "package.json"), join(copy, "package.json"));
  cpSync(join(root, "extensions", "copilot"), join(copy, "extensions", "copilot"), { recursive: true });
  writeFileSync(join(copy, "extensions", "copilot", "config.json"), '{ "cli": ["/secret/path/node"] }');
  // The folder's .gitignore keeps config.json out of git and so far out of the tarball; without it, package.json's
  // `files` must still keep it out, so a later change to that .gitignore can't ship a developer's paths.
  rmSync(join(copy, "extensions", "copilot", ".gitignore"));
  const [packed] = JSON.parse(npm(["pack", "--dry-run", "--json", "--ignore-scripts"], copy));
  const files: string[] = packed.files.map((f: { path: string }) => f.path);
  for (const file of ["extension.mjs", "lib.mjs", "package.json", "install.sh"]) assert.ok(files.includes(`extensions/copilot/${file}`), `the package ships extensions/copilot/${file}`);
  assert.ok(!files.some((f) => f.endsWith("config.json")), `no config.json in ${files.join(", ")}`);
});
