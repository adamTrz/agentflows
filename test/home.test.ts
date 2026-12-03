import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome, packageDir, readConfig, resolveHome, writeConfig } from "../src/home.ts";

test("the data folder comes from --root, then AGENTFLOWS_HOME, then ~/.agentflows", () => {
  assert.equal(resolveHome("/x/flag", { AGENTFLOWS_HOME: "/x/env" }, "/home/me"), "/x/flag");
  assert.equal(resolveHome(undefined, { AGENTFLOWS_HOME: "/x/env" }, "/home/me"), "/x/env");
  assert.equal(resolveHome(undefined, {}, "/home/me"), "/home/me/.agentflows");
  assert.equal(resolveHome("", { AGENTFLOWS_HOME: "" }, "/home/me"), "/home/me/.agentflows");
  assert.equal(resolveHome("~/x", {}, "/home/me"), "/home/me/x");
  assert.equal(resolveHome(undefined, { AGENTFLOWS_HOME: "~/y" }, "/home/me"), "/home/me/y");
});

test("a new data folder gets the example flows; an existing flows folder is left alone", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "t3f-home-")), "home");
  const home = openHome(dir);
  assert.equal(home.flowsDir, join(dir, "flows"));
  assert.equal(home.runsDir, join(dir, "runs"));
  assert.ok(existsSync(home.runsDir));
  const examples = readdirSync(join(packageDir, "flows")).filter((f) => f.endsWith(".flow.json"));
  assert.deepEqual(readdirSync(home.flowsDir).sort(), examples.sort());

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
