import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome, readableByOthers, readConfig, resolveHome, writeConfig } from "../src/home.ts";

test("the data folder comes from --root, then AGENTFLOWS_HOME, then ~/.agentflows", () => {
  assert.equal(resolveHome("/x/flag", { AGENTFLOWS_HOME: "/x/env" }, "/home/me"), "/x/flag");
  assert.equal(resolveHome(undefined, { AGENTFLOWS_HOME: "/x/env" }, "/home/me"), "/x/env");
  assert.equal(resolveHome(undefined, {}, "/home/me"), "/home/me/.agentflows");
  assert.equal(resolveHome("", { AGENTFLOWS_HOME: "" }, "/home/me"), "/home/me/.agentflows");
  assert.equal(resolveHome("~/x", {}, "/home/me"), "/home/me/x");
  assert.equal(resolveHome(undefined, { AGENTFLOWS_HOME: "~/y" }, "/home/me"), "/home/me/y");
});

test("a new data folder starts with no flows of its own; an existing flows folder is left alone", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "t3f-home-")), "home");
  const home = openHome(dir);
  assert.equal(home.flowsDir, join(dir, "flows"));
  assert.equal(home.runsDir, join(dir, "runs"));
  assert.ok(existsSync(home.runsDir));
  assert.deepEqual(readdirSync(home.flowsDir), []);

  const own = join(mkdtempSync(join(tmpdir(), "t3f-home-")), "flows");
  mkdirSync(own);
  writeFileSync(join(own, "mine.flow.json"), "{}");
  openHome(join(own, ".."));
  assert.deepEqual(readdirSync(own), ["mine.flow.json"]);
});

test("config reads defaults when missing and merges writes", () => {
  const home = openHome(mkdtempSync(join(tmpdir(), "t3f-home-")));
  assert.deepEqual(readConfig(home, "/home/me").projectDirs, ["/home/me/Documents/GitHub"]);
  writeConfig(home, { project: "/p" });
  writeConfig(home, { projectDirs: ["~/code", "/abs"] });
  const config = readConfig(home, "/home/me");
  assert.equal(config.project, "/p");
  assert.deepEqual(config.projectDirs, ["/home/me/code", "/abs"]);
  assert.deepEqual(JSON.parse(readFileSync(home.configFile, "utf8")).projectDirs, ["~/code", "/abs"]);
});

test("a new data folder, its runs and flows folders are made 0700; an existing data folder keeps its mode", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "t3f-home-")), "home");
  const home = openHome(dir);
  for (const d of [home.dir, home.runsDir, home.flowsDir]) assert.equal(statSync(d).mode & 0o777, 0o700, d);

  const existing = mkdtempSync(join(tmpdir(), "t3f-home-"));
  chmodSync(existing, 0o755);
  openHome(existing);
  assert.equal(statSync(existing).mode & 0o777, 0o755);
});

test("readableByOthers flags a file its group or other users can read, and is null for a private or missing one", () => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-home-"));
  const file = join(dir, "agents.json");
  assert.equal(readableByOthers(file), null);
  writeFileSync(file, "{}", { mode: 0o600 });
  chmodSync(file, 0o600);
  assert.equal(readableByOthers(file), null);
  chmodSync(file, 0o640);
  assert.equal(readableByOthers(file), 0o640);
  chmodSync(file, 0o604);
  assert.equal(readableByOthers(file), 0o604);
});
