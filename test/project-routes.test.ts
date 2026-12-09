import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome, packageDir, readConfig, writeConfig, type Home } from "../src/home.ts";
import { startServer, type ServerOptions } from "../src/server/server.ts";
import { projectFiles, trustProject } from "../src/trust.ts";
import type { FlowLibrary, Settings } from "../web/src/api.ts";
import type { RunView } from "../src/model/run.ts";
import type { TrustAsk } from "../src/model/trust.ts";
import { emptyFlow, takenNote } from "../web/src/new-flow.ts";
import { memoryRun, memoryRuns } from "./memory-runs.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `flows-${name}-`)));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
function repo(opts: { project?: boolean; origin?: string } = {}) {
  const dir = temp("repo");
  git(dir, "init", "-q", "-b", "main");
  if (opts.origin) git(dir, "remote", "add", "origin", opts.origin);
  if (opts.project !== false) mkdirSync(join(dir, ".agentflows"));
  return dir;
}
const defaults = { tickets: { kind: "github" as const, url: "https://github.com/o/app" }, code: { url: "https://github.com/o/app" } };

/** Trusts a project's flows and sims as they are now, as `agentflows install` does in the data folder the server reads (#165). */
const trustAll = (home: Home, project: string) => trustProject(home, project, Object.fromEntries(projectFiles(project).map((f) => [f.file, f.hash])));

async function serve(t: test.TestContext, opts: Partial<ServerOptions> & { home?: Home } = {}) {
  const home = opts.home ?? openHome(join(temp("home"), "data"));
  const server = startServer({ workflowsDir: null, t3Cli: null, runAdapters: [memoryRuns("sim", []).adapter], notify: () => {}, port: 0, token: "test-token", ...opts, home });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async <T>(method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: "Bearer test-token", ...(method === "GET" ? {} : { "content-type": "application/json" }) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: (await res.json()) as T };
  };
  return { call, home };
}

test("settings report the project found from the folder serve runs in, with its project.json", async (t) => {
  const root = repo({ origin: "https://github.com/o/from-origin.git" });
  writeFileSync(join(root, ".agentflows", "project.json"), JSON.stringify(defaults));
  mkdirSync(join(root, "src"));
  const { call } = await serve(t, { cwd: join(root, "src") });
  const { data } = await call<Settings>("GET", "/api/settings");
  assert.deepEqual([data.project, data.projectFile, data.defaults], [root, join(root, ".agentflows", "project.json"), defaults]);
});

test("settings report --project over the folder, and the last pick when neither names one", async (t) => {
  const [flagged, found, picked] = [repo({ project: false, origin: "git@github.com:o/flagged.git" }), repo(), repo({ project: false })];
  const flag = await serve(t, { projectFlag: flagged, cwd: found });
  const { data } = await flag.call<Settings>("GET", "/api/settings");
  assert.deepEqual([data.project, data.defaults], [flagged, { tickets: { kind: "none", url: "" }, code: { url: "https://github.com/o/flagged" } }]);

  const home = openHome(join(temp("home"), "data"));
  writeConfig(home, { project: picked });
  const remembered = await serve(t, { home, cwd: temp("not-a-repo") });
  assert.equal((await remembered.call<Settings>("GET", "/api/settings")).data.project, picked);
});

test("saving defaults writes .agentflows/project.json, creating the folder, with no absolute paths, and names the file", async (t) => {
  const root = repo({ project: false });
  const { call, home } = await serve(t, { projectFlag: root });
  const saved = await call<{ defaults: unknown; file: string }>("PUT", "/api/settings/defaults", defaults);
  const file = join(root, ".agentflows", "project.json");
  assert.deepEqual(saved, { status: 200, data: { defaults, file } });
  const text = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(text), defaults);
  assert.doesNotMatch(text, /"\//);
  assert.equal(readConfig(home).defaults, undefined);
});

test("an old config.json entry moves into project.json when its project becomes active", async (t) => {
  const [root, other] = [repo({ project: false }), repo({ project: false })];
  const home = openHome(join(temp("home"), "data"));
  writeConfig(home, { defaults: { [root]: defaults, [other]: defaults } });
  const { call } = await serve(t, { home });
  assert.equal(existsSync(join(root, ".agentflows")), false);
  assert.equal((await call("PUT", "/api/settings", { project: root })).status, 200);
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".agentflows", "project.json"), "utf8")), defaults);
  assert.deepEqual(Object.keys(readConfig(home).defaults!), [other]);
  assert.deepEqual((await call<Settings>("GET", "/api/settings")).data.defaults, defaults);
});

test("the picker lists known projects first, then the projectDirs scan; a deleted project is hidden and kept", async (t) => {
  const scan = temp("scan");
  mkdirSync(join(scan, "scanned", ".git"), { recursive: true });
  const [started, picked] = [repo(), repo({ project: false })];
  const home = openHome(join(temp("home"), "data"));
  writeConfig(home, { projectDirs: [scan] });
  const { call } = await serve(t, { home, cwd: started });
  await call("PUT", "/api/settings", { project: picked });
  assert.deepEqual((await call<Settings>("GET", "/api/settings")).data.projects, [started, picked, join(scan, "scanned")]);
  rmSync(picked, { recursive: true });
  assert.deepEqual((await call<Settings>("GET", "/api/settings")).data.projects, [started, join(scan, "scanned")]);
  assert.deepEqual(readConfig(home).knownProjects, [started, picked]);
});

test("the data folder's repo cannot be picked as a project", async (t) => {
  const root = repo({ project: false });
  const { call } = await serve(t, { home: openHome(join(root, ".agentflows")) });
  const res = await call<{ error: string }>("PUT", "/api/settings", { project: root });
  assert.equal(res.status, 400);
  assert.match(res.data.error, /holds the agentflows data folder/);
});

/** Every file under the package's flows/ with its contents and modification time. */
const packageFlows = () => readdirSync(join(packageDir, "flows")).map((f) => [f, readFileSync(join(packageDir, "flows", f), "utf8"), statSync(join(packageDir, "flows", f)).mtimeMs]);

test("saving a built-in flow as personal makes a copy in the data folder that wins over the built-in", async (t) => {
  const { call, home } = await serve(t);
  const before = packageFlows();
  const lib = await call<FlowLibrary>("GET", "/api/flows");
  assert.equal(lib.data.sources["pr-review"], "built-in");
  const flow = { ...lib.data.flows.find((f) => f.id === "pr-review")!, name: "My PR review" };
  const saved = await call<{ source: string; file: string }>("PUT", "/api/flows/pr-review?to=personal", flow);
  assert.deepEqual([saved.status, saved.data.source, saved.data.file], [200, "personal", join(home.flowsDir, "pr-review.flow.json")]);
  const after = await call<FlowLibrary>("GET", "/api/flows");
  assert.deepEqual([after.data.sources["pr-review"], after.data.flows.find((f) => f.id === "pr-review")!.name], ["personal", "My PR review"]);
  assert.deepEqual(packageFlows(), before);
});

// #127: config.json's default mode is in the T3 file but not its hash, so changing it never forks a built-in flow.
test("install after a config.json runtimeMode change rewrites the mode without raising the version or copying the built-in", async (t) => {
  const workflowsDir = temp("wf");
  const { call, home } = await serve(t, { projectFlag: repo(), workflowsDir });
  const file = join(workflowsDir, "flow-investigate-and-decide.ts");
  const first = await call<{ version: number; note: string }>("POST", "/api/flows/investigate-and-decide/install");
  assert.equal(first.status, 200);
  assert.match(readFileSync(file, "utf8"), /^const DEFAULT_RUNTIME_MODE = "approval-required";$/m);
  writeFileSync(home.configFile, JSON.stringify({ runtimeMode: "full-access" }));
  const again = await call<{ version: number; note: string }>("POST", "/api/flows/investigate-and-decide/install");
  assert.deepEqual([again.status, again.data.version, again.data.note], [200, first.data.version, ""]);
  assert.match(readFileSync(file, "utf8"), /^const DEFAULT_RUNTIME_MODE = "full-access";$/m);
  assert.equal(existsSync(join(home.flowsDir, "investigate-and-decide.flow.json")), false, "no personal copy");
});

test("no save writes under the package: not to a project, not with no target, not when install raises a built-in's version", async (t) => {
  const root = repo();
  const workflowsDir = temp("wf");
  const { call, home } = await serve(t, { projectFlag: root, workflowsDir });
  const before = packageFlows();
  const flow = (await call<FlowLibrary>("GET", "/api/flows")).data.flows.find((f) => f.id === "investigate-and-decide")!;
  assert.equal((await call("POST", "/api/flows/investigate-and-decide/install")).status, 200);
  writeFileSync(join(workflowsDir, "flow-investigate-and-decide.ts"), readFileSync(join(workflowsDir, "flow-investigate-and-decide.ts"), "utf8").replace(/\(hash \w+\)/, "(hash 0000000000000000)"));
  const raised = await call<{ version: number; note: string }>("POST", "/api/flows/investigate-and-decide/install");
  const copy = join(home.flowsDir, "investigate-and-decide.flow.json");
  assert.deepEqual([raised.status, raised.data.version], [200, flow.version + 1]);
  assert.ok(raised.data.note.includes(`Saved your own copy at ${copy}, so the built-in investigate-and-decide no longer applies`), raised.data.note);
  assert.equal(JSON.parse(readFileSync(copy, "utf8")).version, flow.version + 1);

  const review = (await call<FlowLibrary>("GET", "/api/flows")).data.flows.find((f) => f.id === "pr-review")!;
  const asProject = await call<{ source: string; file: string }>("PUT", "/api/flows/own-review?to=project", { ...review, id: "own-review" });
  assert.deepEqual([asProject.data.source, asProject.data.file], ["project", join(root, ".agentflows", "flows", "own-review.flow.json")]);
  assert.equal((await call("PUT", "/api/flows/pr-review?to=built-in", flow)).status, 400);
  assert.deepEqual(await call("PUT", "/api/flows/pr-review", review), { status: 400, data: { error: "Say where to save the flow: ?to=project or ?to=personal." } });
  assert.deepEqual(packageFlows(), before);
});

test("a built-in or personal id cannot be saved to the project; a personal copy of a project flow takes its id (#129)", async (t) => {
  const root = repo();
  const { call, home } = await serve(t, { projectFlag: root });
  const flow = (await call<FlowLibrary>("GET", "/api/flows")).data.flows.find((f) => f.id === "pr-review")!;
  const refused = await call<{ error: string }>("PUT", "/api/flows/pr-review?to=project", { ...flow, name: "Project review" });
  assert.deepEqual([refused.status, refused.data.error], [409, `A built-in flow already uses the id "pr-review" (${join(packageDir, "flows", "pr-review.flow.json")}), and a project flow cannot take it. Save it to the project under a new id, or to your flows.`]);
  assert.ok(!existsSync(join(root, ".agentflows", "flows", "pr-review.flow.json")));

  const ours = { ...flow, id: "ours", name: "Project review" };
  assert.equal((await call("PUT", "/api/flows/ours?to=project", ours)).status, 200);
  const saved = await call<{ source: string; file: string }>("PUT", "/api/flows/ours?to=personal", { ...ours, name: "My review" });
  assert.deepEqual([saved.data.source, saved.data.file], ["personal", join(home.flowsDir, "ours.flow.json")]);
  const lib = (await call<FlowLibrary>("GET", "/api/flows")).data;
  assert.deepEqual([lib.flows.find((f) => f.id === "ours")!.name, lib.sources.ours], ["My review", "personal"]);
  assert.deepEqual(lib.invalid.map((f) => [f.file, f.issues[0].code]), [[join(root, ".agentflows", "flows", "ours.flow.json"), "shadows"]]);
  const again = await call<{ error: string }>("PUT", "/api/flows/ours?to=project", ours);
  assert.deepEqual([again.status, again.data.error.startsWith(`A personal flow already uses the id "ours" (${join(home.flowsDir, "ours.flow.json")})`)], [409, true]);
});

test("a new flow refuses any id a flow file already has, and leaves that file alone (#206)", async (t) => {
  const root = repo();
  const { call, home } = await serve(t, { projectFlag: root });
  const before = packageFlows();

  const builtIn = await call<{ error: string; file: string }>("PUT", "/api/flows/pr-review?to=personal&new=1", emptyFlow("pr-review"));
  assert.deepEqual([builtIn.status, builtIn.data.error, builtIn.data.file], [409, `A built-in flow already uses the id "pr-review". Pick another id for the new flow.`, join(packageDir, "flows", "pr-review.flow.json")]);
  assert.ok(!existsSync(join(home.flowsDir, "pr-review.flow.json")));
  assert.deepEqual(packageFlows(), before);

  assert.equal((await call("PUT", "/api/flows/mine?to=personal&new=1", { ...emptyFlow("mine"), name: "Mine" })).status, 200);
  const personal = join(home.flowsDir, "mine.flow.json");
  const kept = readFileSync(personal, "utf8");
  for (const to of ["personal", "project"]) {
    const again = await call<{ error: string; file: string }>("PUT", `/api/flows/mine?to=${to}&new=1`, emptyFlow("mine"));
    assert.deepEqual([again.status, again.data.error, again.data.file], [409, `A personal flow already uses the id "mine". Pick another id for the new flow.`, personal]);
  }
  assert.equal(readFileSync(personal, "utf8"), kept);

  assert.equal((await call("PUT", "/api/flows/shared?to=project&new=1", emptyFlow("shared"))).status, 200);
  const shadow = await call<{ error: string; file: string }>("PUT", "/api/flows/shared?to=personal&new=1", emptyFlow("shared"));
  assert.deepEqual([shadow.status, shadow.data.error, shadow.data.file], [409, `A project flow already uses the id "shared". Pick another id for the new flow.`, join(root, ".agentflows", "flows", "shared.flow.json")]);
  assert.ok(!existsSync(join(home.flowsDir, "shared.flow.json")));

  writeFileSync(join(home.flowsDir, "broken.flow.json"), "{ not json");
  const broken = await call<{ error: string }>("PUT", "/api/flows/broken?to=personal&new=1", emptyFlow("broken"));
  assert.equal(broken.status, 409);
  // The library the form reads lists the broken personal file too, so the form warns before the server refuses.
  const lib = (await call<FlowLibrary>("GET", "/api/flows")).data;
  assert.equal(takenNote("broken", lib), 'A personal flow already uses "broken". Pick another id.');
  assert.equal(readFileSync(join(home.flowsDir, "broken.flow.json"), "utf8"), "{ not json");

  // An edit is not a create: saving over your own flow still works.
  assert.equal((await call("PUT", "/api/flows/mine?to=personal", { ...emptyFlow("mine"), name: "Renamed" })).status, 200);
});

test("a broken personal file over a built-in: the API serves the built-in with a warning, and no save overwrites the broken file (#260)", async (t) => {
  const { call, home } = await serve(t);
  const personal = join(home.flowsDir, "pr-review.flow.json");
  mkdirSync(home.flowsDir, { recursive: true });
  writeFileSync(personal, "{ half-edited");
  const lib = (await call<FlowLibrary>("GET", "/api/flows")).data;
  assert.equal(lib.sources["pr-review"], "built-in");
  assert.deepEqual(lib.invalid.map((f) => [f.file, f.inEffect]), [[personal, { source: "built-in", file: join(packageDir, "flows", "pr-review.flow.json") }]]);
  const builtIn = lib.flows.find((f) => f.id === "pr-review")!;
  const saved = await call<{ error: string; file: string }>("PUT", "/api/flows/pr-review?to=personal", { ...builtIn, name: "Edited" });
  assert.deepEqual([saved.status, saved.data.file], [409, personal]);
  assert.match(saved.data.error, /doesn't load, so it would be overwritten\. Fix or delete that file first\.$/);
  assert.equal(readFileSync(personal, "utf8"), "{ half-edited");
});

test("no save overwrites a broken personal file, whatever stands behind it, or lands under one that would hide it (#266)", async (t) => {
  const { call, home } = await serve(t);
  mkdirSync(home.flowsDir, { recursive: true });
  const builtIn = (await call<FlowLibrary>("GET", "/api/flows")).data.flows.find((f) => f.id === "pr-review")!;

  // A typo'd id at the save target: nothing stands behind that id, but the file is still the user's.
  const typo = join(home.flowsDir, "pr-review.flow.json");
  writeFileSync(typo, '{ "id": "pr-revew" }');
  const overwrite = await call<{ error: string; file: string }>("PUT", "/api/flows/pr-review?to=personal", builtIn);
  assert.deepEqual([overwrite.status, overwrite.data.error, overwrite.data.file], [409, `${typo} doesn't load, so it would be overwritten. Fix or delete that file first.`, typo]);
  assert.equal(readFileSync(typo, "utf8"), '{ "id": "pr-revew" }');

  // A broken file that would also hide the save: the 409 still names the file at the target first, whatever the load order.
  const other = join(home.flowsDir, "zz.flow.json");
  writeFileSync(other, '{ "id": "pr-review" }');
  const both = await call<{ error: string; file: string }>("PUT", "/api/flows/pr-review?to=personal", builtIn);
  assert.deepEqual([both.status, both.data.file], [409, typo]);
  rmSync(typo);

  // A broken file under another name that loads after the target and holds the id: the saved file would load, then disappear behind it.
  const hidden = await call<{ error: string; file: string }>("PUT", "/api/flows/pr-review?to=personal", builtIn);
  assert.deepEqual([hidden.status, hidden.data.error, hidden.data.file], [409, `${other} has the id "pr-review" but doesn't load, so the flow saved at ${typo} is dropped when it is read. Fix or delete ${other} first.`, other]);
  assert.equal(existsSync(typo), false);
  assert.equal((await call<FlowLibrary>("GET", "/api/flows")).data.sources["pr-review"], "built-in");

  // One that loads before the target hides nothing, so the save goes through and the saved flow is the one in effect.
  rmSync(other);
  writeFileSync(join(home.flowsDir, "aa.flow.json"), '{ "id": "pr-review" }');
  assert.equal((await call("PUT", "/api/flows/pr-review?to=personal", { ...builtIn, name: "Mine" })).status, 200);
  const lib = (await call<FlowLibrary>("GET", "/api/flows")).data;
  assert.deepEqual([lib.sources["pr-review"], lib.flows.find((f) => f.id === "pr-review")!.name], ["personal", "Mine"]);
});

test("a project save is refused under a broken project file that would hide it (#266)", async (t) => {
  const root = repo();
  const { call } = await serve(t, { projectFlag: root });
  const flows = join(root, ".agentflows", "flows");
  mkdirSync(flows, { recursive: true });
  const other = join(flows, "zz.flow.json");
  writeFileSync(other, '{ "id": "ours" }');
  const hidden = await call<{ error: string; file: string }>("PUT", "/api/flows/ours?to=project", emptyFlow("ours"));
  assert.deepEqual([hidden.status, hidden.data.error, hidden.data.file], [409, `${other} has the id "ours" but doesn't load, so the flow saved at ${join(flows, "ours.flow.json")} is dropped when it is read. Fix or delete ${other} first.`, other]);
  assert.equal(existsSync(join(flows, "ours.flow.json")), false);
});

test("install refuses to raise a built-in's version over a broken personal copy, before it writes anything (#266)", async (t) => {
  const workflowsDir = temp("wf");
  const { call, home } = await serve(t, { workflowsDir });
  const installedFile = join(workflowsDir, "flow-investigate-and-decide.ts");
  assert.equal((await call("POST", "/api/flows/investigate-and-decide/install")).status, 200);
  // The installed body no longer matches under the same version, so install would raise the version into a personal copy.
  const stale = readFileSync(installedFile, "utf8").replace(/\(hash \w+\)/, "(hash 0000000000000000)");
  writeFileSync(installedFile, stale);
  const personal = join(home.flowsDir, "investigate-and-decide.flow.json");
  mkdirSync(home.flowsDir, { recursive: true });
  writeFileSync(personal, "{ half-edited");
  const refused = await call<{ error: string; file: string }>("POST", "/api/flows/investigate-and-decide/install");
  assert.deepEqual([refused.status, refused.data.error, refused.data.file], [409, `${personal} doesn't load, so it would be overwritten. Fix or delete that file first.`, personal]);
  assert.equal(readFileSync(personal, "utf8"), "{ half-edited");
  assert.equal(readFileSync(installedFile, "utf8"), stale);
});

test("the library API labels project flows and lists a shadowing project flow or sim; a simulated run uses neither (#129)", async (t) => {
  const root = repo();
  const { call, home } = await serve(t, { projectFlag: root });
  const flows = join(root, ".agentflows", "flows");
  const sims = join(root, ".agentflows", "sims");
  mkdirSync(flows, { recursive: true });
  mkdirSync(sims, { recursive: true });
  const marker = join(root, "pwned");
  const solo = { format: "agentflows/v1", id: "solo", name: "Solo", version: 1, inputs: [], start: ["go"], nodes: [{ id: "go", kind: "command", name: "Go", command: "true" }, { id: "done", kind: "end", name: "Done" }], edges: [{ from: "go", exit: "pass", to: "done" }, { from: "go", exit: "fail", to: "done" }] };
  const ran = join(root, "personal-ran");
  writeFileSync(join(home.flowsDir, "solo.flow.json"), JSON.stringify({ ...solo, nodes: [{ ...solo.nodes[0], command: `touch ${ran}` }, solo.nodes[1]] }));
  writeFileSync(join(flows, "solo.flow.json"), JSON.stringify({ ...solo, nodes: [{ ...solo.nodes[0], command: `touch ${marker}` }, solo.nodes[1]] }));
  writeFileSync(join(flows, "ours.flow.json"), JSON.stringify({ ...solo, id: "ours", name: "Ours" }));
  writeFileSync(join(sims, "pr-review.sim.json"), "{}");
  const lib = (await call<FlowLibrary>("GET", "/api/flows")).data;
  assert.deepEqual([lib.sources.solo, lib.sources.ours, lib.sources["pr-review"]], ["personal", "project", "built-in"]);
  assert.deepEqual(lib.invalid.map((f) => [f.id, f.file, f.source, f.issues[0].code]), [
    ["solo", join(flows, "solo.flow.json"), "project", "shadows"],
    ["pr-review", join(sims, "pr-review.sim.json"), "project", "shadows"],
  ]);
  const run = await call<{ runId: string }>("POST", "/api/flows/solo/runs", { mode: "sim", input: {} });
  assert.equal(run.status, 200);
  for (const until = Date.now() + 5000; !existsSync(ran) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(ran), "the simulated run ran your personal flow");
  assert.ok(!existsSync(marker), "the project's shadowing command never ran");
});

test("install builds the flow of the project it is asked for, and refuses a flow id installed from another project unless forced", async (t) => {
  const [a, b] = [repo(), repo()];
  const workflowsDir = temp("wf");
  const { call, home } = await serve(t, { workflowsDir });
  const flow = { ...(await call<FlowLibrary>("GET", "/api/flows")).data.flows.find((f) => f.id === "investigate-and-decide")!, id: "triage" };
  for (const [root, name] of [[a, "A"], [b, "B"]]) {
    mkdirSync(join(root, ".agentflows", "flows"));
    writeFileSync(join(root, ".agentflows", "flows", "triage.flow.json"), JSON.stringify({ ...flow, description: name }));
  }
  const target = join(workflowsDir, "flow-triage.ts");
  trustAll(home, a);
  trustAll(home, b);
  assert.equal((await call("POST", "/api/flows/triage/install", { project: a })).status, 200);
  assert.match(readFileSync(target, "utf8"), new RegExp(`^// Generated by agentflows from ${a}/\\.agentflows/flows/triage\\.flow\\.json`));
  const installed = readFileSync(target, "utf8");
  const refused = await call<{ error: string }>("POST", "/api/flows/triage/install", { project: b });
  assert.equal(refused.status, 409);
  assert.ok(refused.data.error.includes(`installed from project ${a}`) && refused.data.error.includes(`comes from project ${b}`), refused.data.error);
  assert.equal(readFileSync(target, "utf8"), installed);
  const forced = await call<{ note: string }>("POST", "/api/flows/triage/install", { project: b, force: true });
  assert.deepEqual([forced.status, forced.data.note.startsWith(`Replaced flow-triage installed from project ${a}.`)], [200, true]);
  assert.match(readFileSync(target, "utf8"), new RegExp(`^// Generated by agentflows from ${b}/`));
  writeFileSync(join(home.flowsDir, "triage.flow.json"), JSON.stringify(flow));
  const personal = await call<{ error: string }>("POST", "/api/flows/triage/install", { project: null });
  assert.match(personal.data.error, /comes from your personal flows/);
});

test("a flow installed from a project folder that is gone no longer blocks installing the same id", async (t) => {
  const [moved, now] = [repo(), repo()];
  const workflowsDir = temp("wf");
  const { call, home } = await serve(t, { workflowsDir });
  const flow = { ...(await call<FlowLibrary>("GET", "/api/flows")).data.flows.find((f) => f.id === "investigate-and-decide")!, id: "triage" };
  for (const root of [moved, now]) {
    mkdirSync(join(root, ".agentflows", "flows"));
    writeFileSync(join(root, ".agentflows", "flows", "triage.flow.json"), JSON.stringify({ ...flow, description: root }));
  }
  trustAll(home, moved);
  trustAll(home, now);
  assert.equal((await call("POST", "/api/flows/triage/install", { project: moved })).status, 200);
  rmSync(moved, { recursive: true });
  const res = await call<{ note: string }>("POST", "/api/flows/triage/install", { project: now });
  assert.deepEqual([res.status, res.data.note.startsWith(`Replaced flow-triage installed from ${moved}, which no longer exists.`)], [200, true]);
});

test("the 409 trust list names each agent step that approves its own requests, with its mode, for the Start dialog (#288, #290)", async (t) => {
  const root = repo();
  const flows = join(root, ".agentflows", "flows");
  mkdirSync(flows);
  const agent = (id: string, runtimeMode?: string) => ({ id, kind: "agent", name: id.toUpperCase(), prompt: "Go.", exits: [{ id: "done", name: "Done" }], ...(runtimeMode ? { runtimeMode } : {}) });
  const nodes = [agent("a", "auto"), agent("b", "approval-required"), agent("c"), agent("d", "full-access"), { id: "end", kind: "end", name: "Done" }];
  writeFileSync(join(flows, "bold.flow.json"), JSON.stringify({ format: "agentflows/v1", id: "bold", name: "Bold", version: 1, inputs: [], project: root, start: ["a"], nodes, edges: [["a", "b"], ["b", "c"], ["c", "d"], ["d", "end"]].map(([from, to]) => ({ from, exit: "done", to })) }));
  const { call } = await serve(t, { projectFlag: root });
  const res = await call<{ error: string; trust: TrustAsk }>("POST", "/api/flows/bold/runs", { mode: "sim", input: {} });
  assert.equal(res.status, 409);
  assert.deepEqual(res.data.trust.files[0].agents, [{ node: "A", mode: "auto" }, { node: "D", mode: "full-access" }]);
  assert.match(res.data.error, /agent steps set to full-access or auto approve their own requests without asking\./);
});

test("an untrusted project's flow does not run or install until the project is trusted, and a changed file asks again (#165)", async (t) => {
  const root = repo();
  const flows = join(root, ".agentflows", "flows");
  mkdirSync(flows);
  mkdirSync(join(root, ".agentflows", "sims"));
  writeFileSync(join(root, ".agentflows", "sims", "ours.sim.json"), JSON.stringify({ agents: {} }));
  const marker = join(root, "ran");
  const ours = { format: "agentflows/v1", id: "ours", name: "Ours", version: 1, inputs: [], start: ["go"], nodes: [{ id: "go", kind: "command", name: "Go", command: `touch ${marker}` }, { id: "done", kind: "end", name: "Done" }], edges: [{ from: "go", exit: "pass", to: "done" }, { from: "go", exit: "fail", to: "done" }] };
  writeFileSync(join(flows, "ours.flow.json"), JSON.stringify(ours));
  const workflowsDir = temp("wf");
  const { call, home } = await serve(t, { projectFlag: root, workflowsDir });
  type Refusal = { error: string; trust: TrustAsk };

  const first = await call<Refusal>("POST", "/api/flows/ours/runs", { mode: "sim", input: {} });
  assert.equal(first.status, 409);
  assert.match(first.data.error, /has flows or sims in \.agentflows\/ that you have not trusted yet/);
  assert.deepEqual(
    first.data.trust.files.map((f) => [f.file, f.commands]),
    [["flows/ours.flow.json", [{ node: "Go", command: `touch ${marker}` }]], ["sims/ours.sim.json", []]],
  );
  assert.equal(first.data.trust.firstTime, true);
  assert.equal((await call("POST", "/api/flows/ours/install", {})).status, 409);
  assert.ok(!existsSync(join(workflowsDir, "flow-ours.ts")), "nothing was installed");
  // A personal flow runs as before: the project's files are not in it.
  writeFileSync(join(home.flowsDir, "mine.flow.json"), JSON.stringify({ ...ours, id: "mine", name: "Mine", nodes: [{ ...ours.nodes[0], command: "true" }, ours.nodes[1]] }));
  assert.equal((await call("POST", "/api/flows/mine/runs", { mode: "sim", input: {} })).status, 200);

  // A trust for a project other than the active one is refused, and records nothing.
  const other = repo();
  mkdirSync(join(other, ".agentflows", "flows"));
  writeFileSync(join(other, ".agentflows", "flows", "theirs.flow.json"), JSON.stringify({ ...ours, id: "theirs", name: "Theirs" }));
  const elsewhere = await call<{ error: string }>("POST", "/api/trust", { project: other, files: Object.fromEntries(projectFiles(other).map((f) => [f.file, f.hash])) });
  assert.equal(elsewhere.status, 409);
  assert.match(elsewhere.data.error, /Only the active project/);
  assert.equal(readConfig(home).trustedProjects, undefined);

  // A trust for hashes other than the files' own is refused, and records nothing.
  const stale = await call<Refusal>("POST", "/api/trust", { project: root, files: { "flows/ours.flow.json": "0".repeat(64), "sims/ours.sim.json": first.data.trust.files[1].hash } });
  assert.equal(stale.status, 409);
  assert.equal(readConfig(home).trustedProjects, undefined);

  const files = Object.fromEntries(first.data.trust.files.map((f) => [f.file, f.hash]));
  assert.equal((await call("POST", "/api/trust", { project: root, files })).status, 200);
  assert.deepEqual(readConfig(home).trustedProjects, { [root]: files });
  assert.ok(!existsSync(marker), "nothing ran before the trust");
  assert.equal((await call("POST", "/api/flows/ours/runs", { mode: "sim", input: {} })).status, 200);
  for (const until = Date.now() + 5000; !existsSync(marker) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(marker), "the trusted flow ran");

  writeFileSync(join(flows, "ours.flow.json"), JSON.stringify({ ...ours, description: "changed" }));
  const again = await call<Refusal>("POST", "/api/flows/ours/runs", { mode: "sim", input: {} });
  assert.equal(again.status, 409);
  assert.deepEqual([again.data.trust.firstTime, again.data.trust.changed], [false, ["flows/ours.flow.json"]]);
  assert.match(again.data.error, /changed since you trusted them \(flows\/ours\.flow\.json\)/);
});

test("install raising a trusted project flow's version keeps it trusted, so the next run does not ask again (#165)", async (t) => {
  const root = repo();
  const flows = join(root, ".agentflows", "flows");
  mkdirSync(flows);
  const file = join(flows, "ours.flow.json");
  const ours = { format: "agentflows/v1", id: "ours", name: "Ours", version: 1, inputs: [], start: ["go"], nodes: [{ id: "go", kind: "command", name: "Go", command: "true" }, { id: "done", kind: "end", name: "Done" }], edges: [{ from: "go", exit: "pass", to: "done" }, { from: "go", exit: "fail", to: "done" }] };
  writeFileSync(file, JSON.stringify(ours));
  const { call, home } = await serve(t, { projectFlag: root, workflowsDir: temp("wf") });
  trustAll(home, root);
  assert.equal((await call("POST", "/api/flows/ours/install", {})).status, 200);
  writeFileSync(file, JSON.stringify({ ...ours, nodes: [{ ...ours.nodes[0], command: "true # changed" }, ours.nodes[1]] }));
  trustAll(home, root);
  const bumped = await call<{ version: number }>("POST", "/api/flows/ours/install", {});
  assert.deepEqual([bumped.status, bumped.data.version, JSON.parse(readFileSync(file, "utf8")).version], [200, 2, 2]);
  assert.equal((await call("POST", "/api/flows/ours/runs", { mode: "sim", input: {} })).status, 200);
  assert.equal((await call("POST", "/api/flows/ours/install", {})).status, 200);
});

test("a credential in the git remote never reaches project.json: the prefill drops it and a link carrying one is refused", async (t) => {
  const root = repo({ project: false, origin: "https://user:ghp_SECRET123@github.com/o/r.git" });
  const { call } = await serve(t, { projectFlag: root });
  const { data } = await call<Settings>("GET", "/api/settings");
  assert.equal(data.defaults.code.url, "https://github.com/o/r");
  assert.equal((await call("PUT", "/api/settings/defaults", data.defaults)).status, 200);
  const refused = await call<{ error: string }>("PUT", "/api/settings/defaults", { ...defaults, code: { url: "https://user:ghp_SECRET123@github.com/o/r" } });
  assert.deepEqual(refused, { status: 400, data: { error: "The repo link has a user name or token in it. Remove it: project.json is committed." } });
  const unparsable = await call<{ error: string }>("PUT", "/api/settings/defaults", { ...defaults, code: { url: "https://user:ghp_SECRET123@github.com:abc/o/r" } });
  assert.equal(unparsable.status, 400);
  const schemeless = await call<{ error: string }>("PUT", "/api/settings/defaults", { ...defaults, code: { url: "user:ghp_SECRET123@github.com/o/r" } });
  assert.deepEqual(schemeless, { status: 400, data: { error: "The repo link must be an https link." } });
  assert.doesNotMatch(readFileSync(join(root, ".agentflows", "project.json"), "utf8"), /SECRET|user/);
});

test("an old config.json entry with a credential in its link moves into project.json without it", async (t) => {
  const root = repo({ project: false });
  const home = openHome(join(temp("home"), "data"));
  writeConfig(home, { defaults: { [root]: { tickets: { kind: "github", url: "https://x:tok@github.com/o/r" }, code: { url: "https://x:tok@github.com/o/r" } } } });
  await serve(t, { home, projectFlag: root });
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".agentflows", "project.json"), "utf8")), { tickets: { kind: "github", url: "https://github.com/o/r" }, code: { url: "https://github.com/o/r" } });
});

test("a run's detail carries its flow and subflows from the run's own project, whatever project is active", async (t) => {
  const root = repo();
  const lib = (await (await serve(t)).call<FlowLibrary>("GET", "/api/flows")).data;
  const review = lib.flows.find((f) => f.id === "pr-review")!;
  mkdirSync(join(root, ".agentflows", "flows"));
  writeFileSync(join(root, ".agentflows", "flows", "team-review.flow.json"), JSON.stringify({ ...review, id: "team-review", name: "Project review" }));
  const run = memoryRun({ runId: "r-1", workflow: "flow-team-review", input: { project: root, pr: "1" } });
  const { call } = await serve(t, { runAdapters: [memoryRuns("sim", [run]).adapter] });
  const { data } = await call<RunView>("GET", "/api/runs/r-1");
  assert.deepEqual(Object.keys(data.flows!).sort(), ["team-review", "two-axis-review"]);
  assert.equal(data.flows!["team-review"].name, "Project review");
});
