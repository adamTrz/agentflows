// The install module (#366) on its own, without serve: the refusals and the version raise that install and compile --out share.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openHome, packageDir, type Home } from "../src/home.ts";
import type { TrustAsk } from "../src/model/trust.ts";
import { installFlow, type InstallTarget, type OpenRunsCheck } from "../src/t3-install.ts";
import { projectFiles, trustProject } from "../src/trust.ts";
import { memoryRun } from "./memory-runs.ts";

// Some tests aim at ~/.t3 to see it refused: a shell that allows writing there must not let them.
delete process.env.AGENTFLOWS_ALLOW_LIVE_T3;

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `flows-${name}-`)));
const builtIn = JSON.parse(readFileSync(join(packageDir, "flows", "investigate-and-decide.flow.json"), "utf8"));
const noRuns: OpenRunsCheck = { list: async () => [] };
const openRun = (runId: string, workflow = "flow-investigate-and-decide") => ({ run: memoryRun({ runId, workflow, status: "waiting" }).run, input: undefined, source: "t3" as const });
const refuseTrust = async (ask: TrustAsk): Promise<void> => Promise.reject(Object.assign(new Error(`untrusted ${ask.project}`), { status: 409 }));
const deps = (home: Home, openRuns: OpenRunsCheck = noRuns, askTrust = refuseTrust) => ({ home, openRuns, askTrust });
const install = (home: Home, target: InstallTarget, o: { flowId?: string; project?: string | null; force?: boolean; openRuns?: OpenRunsCheck; askTrust?: typeof refuseTrust } = {}) =>
  installFlow({ flowId: o.flowId ?? "investigate-and-decide", project: o.project ?? null, target, force: o.force ?? false }, deps(home, o.openRuns, o.askTrust));
/** Makes the installed file's hash stale, as an edit to the flow after it was installed does. */
const staleHash = (file: string) => writeFileSync(file, readFileSync(file, "utf8").replace(/\(hash \w+\)/, "(hash 0000000000000000)"));
/** A git repo whose `.agentflows/flows` holds a "triage" flow. */
function project(description: string) {
  const dir = temp("repo");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, stdio: "ignore" });
  mkdirSync(join(dir, ".agentflows", "flows"), { recursive: true });
  writeFileSync(join(dir, ".agentflows", "flows", "triage.flow.json"), JSON.stringify({ ...builtIn, id: "triage", description }));
  return dir;
}
const trustAll = (home: Home, dir: string) => trustProject(home, dir, Object.fromEntries(projectFiles(dir).map((f) => [f.file, f.hash])));

test("a changed flow is not installed while T3 has open runs of it, and force installs it, raising the version", async () => {
  const home = openHome(temp("home"));
  const dir = temp("wf");
  const first = await install(home, { workflowsDir: dir });
  const file = join(dir, "flow-investigate-and-decide.ts");
  assert.deepEqual([first.path, first.version], [file, builtIn.version]);
  let asked = 0;
  const open: OpenRunsCheck = { list: async () => (asked++, [openRun("ask-1"), openRun("other-1", "flow-other")]) };
  assert.equal((await install(home, { workflowsDir: dir }, { openRuns: open })).note, "", "an unchanged flow installs");
  assert.equal(asked, 0, "an unchanged flow does not ask T3");
  staleHash(file);
  const stale = readFileSync(file, "utf8");
  await assert.rejects(install(home, { workflowsDir: dir }, { openRuns: open }), {
    status: 409,
    message: "Investigate and decide has an open run on T3 (\"Investigate and decide\"). Installing the changed flow would retire it. Wait for it to end, or pass --force to agentflows install or compile --out.",
  });
  assert.equal(readFileSync(file, "utf8"), stale, "a refusal writes nothing");
  assert.equal(existsSync(join(home.flowsDir, "investigate-and-decide.flow.json")), false);
  const forced = await install(home, { workflowsDir: dir }, { openRuns: open, force: true });
  assert.equal(forced.version, builtIn.version + 1);
  assert.match(readFileSync(file, "utf8"), new RegExp(`"version": ${builtIn.version + 1},`));
});

test("a changed flow is not installed while T3 does not answer, since its open runs cannot be checked", async () => {
  const home = openHome(temp("home"));
  const dir = temp("wf");
  await install(home, { workflowsDir: dir });
  staleHash(join(dir, "flow-investigate-and-decide.ts"));
  const down: OpenRunsCheck = { reachable: async () => false, list: async () => assert.fail("not listed while T3 is down") };
  await assert.rejects(install(home, { workflowsDir: dir }, { openRuns: down }), { status: 409, message: /^T3 is not answering, so Flows cannot check Investigate and decide for open runs/ });
  assert.equal((await install(home, { workflowsDir: dir }, { openRuns: down, force: true })).version, builtIn.version + 1);
});

test("one file (compile --out) raises the version over a changed body as the workflows folder does, saving a built-in as a personal copy", async () => {
  const home = openHome(temp("home"));
  const file = join(temp("out"), "flow-investigate-and-decide.ts");
  assert.equal((await install(home, { file })).version, builtIn.version);
  staleHash(file);
  const raised = await install(home, { file });
  const copy = join(home.flowsDir, "investigate-and-decide.flow.json");
  assert.deepEqual([raised.path, raised.version], [file, builtIn.version + 1]);
  assert.equal(raised.note, `Raised the version because the flow changed; runs of the old version will show as retired. Saved your own copy at ${copy}, so the built-in investigate-and-decide no longer applies; delete that file to go back to it.`);
  assert.equal(JSON.parse(readFileSync(copy, "utf8")).version, builtIn.version + 1);
  assert.match(readFileSync(file, "utf8"), new RegExp(`"version": ${builtIn.version + 1},`));
});

test("install and compile --out refuse with the same words: live T3 home, open runs, another project", async () => {
  const home = openHome(temp("home"));
  const refusal = async (target: (name: string) => InstallTarget, setup: (path: string) => Promise<void> | void, o: Parameters<typeof install>[2]) => {
    const t = target("flow-triage.ts");
    const path = "file" in t ? t.file : join(t.workflowsDir, "flow-triage.ts");
    await setup(path);
    return install(home, t, o).then(() => assert.fail("installed"), (e) => [e.status, e.message]);
  };
  const folder = () => ({ workflowsDir: join(temp("wf"), "nested") });
  const file = (name: string) => ({ file: join(temp("out"), name) });
  const live = (t: () => InstallTarget) => install(home, t()).then(() => assert.fail("installed"), (e) => [e.status, e.message]);
  const refusedLive = [403, "Refusing to write into ~/.t3. Set AGENTFLOWS_ALLOW_LIVE_T3=1 to install into the live T3 home."];
  assert.deepEqual(await live(() => ({ workflowsDir: join(homedir(), ".t3", "workflows") })), refusedLive);
  assert.deepEqual(await live(() => ({ file: join(homedir(), ".t3", "workflows", "x.ts") })), refusedLive);

  const [a, b] = [project("A"), project("B")];
  trustAll(home, a);
  trustAll(home, b);
  const fromA = async (path: string) => {
    const done = await install(home, { file: path }, { flowId: "triage", project: a });
    assert.equal(done.path, path);
  };
  const other = { flowId: "triage", project: b };
  const [viaFolder, viaFile] = [await refusal(folder, fromA, other), await refusal(file, fromA, other)];
  assert.deepEqual(viaFolder, viaFile);
  assert.deepEqual(viaFile, [409, `flow-triage is installed from project ${a}, and this "triage" comes from project ${b}. Installing would replace the other project's flow; rename one of them, or pass --force to agentflows install or compile --out.`]);

  const stale = async (path: string) => (await fromA(path), staleHash(path));
  const open = { flowId: "triage", project: a, openRuns: { list: async () => [openRun("t-1", "flow-triage"), openRun("t-2", "flow-triage")] } };
  assert.deepEqual(await refusal(folder, stale, open), await refusal(file, stale, open));
});

test("a flow from another project replaces it only when forced, or when that project's folder is gone, and says so", async () => {
  const home = openHome(temp("home"));
  const dir = temp("wf");
  const [a, b] = [project("A"), project("B")];
  trustAll(home, a);
  trustAll(home, b);
  const target = join(dir, "flow-triage.ts");
  await install(home, { workflowsDir: dir }, { flowId: "triage", project: a });
  assert.match(readFileSync(target, "utf8"), new RegExp(`^// Generated by agentflows from ${a}/\\.agentflows/flows/triage\\.flow\\.json`));
  const forced = await install(home, { workflowsDir: dir }, { flowId: "triage", project: b, force: true });
  assert.ok(forced.note.startsWith(`Replaced flow-triage installed from project ${a}.`), forced.note);
  rmSync(b, { recursive: true });
  const gone = await install(home, { workflowsDir: dir }, { flowId: "triage", project: a });
  assert.ok(gone.note.startsWith(`Replaced flow-triage installed from ${b}, which no longer exists.`), gone.note);
  writeFileSync(join(home.flowsDir, "triage.flow.json"), JSON.stringify({ ...builtIn, id: "triage" }));
  await assert.rejects(install(home, { workflowsDir: dir }, { flowId: "triage" }), { status: 409, message: /comes from your personal flows/ });
});

test("trust is asked once, before anything is written; a refusal writes nothing, and the live T3 home is refused before it", async () => {
  const home = openHome(temp("home"));
  const dir = temp("wf");
  const root = project("A");
  const asks: TrustAsk[] = [];
  await assert.rejects(install(home, { workflowsDir: join(homedir(), ".t3", "wf") }, { flowId: "triage", project: root, askTrust: async (ask) => void asks.push(ask) }), { status: 403 });
  assert.equal(asks.length, 0, "the live T3 home is refused before trust is asked");
  await assert.rejects(install(home, { workflowsDir: dir }, { flowId: "triage", project: root }), { status: 409, message: `untrusted ${root}` });
  assert.equal(existsSync(join(dir, "flow-triage.ts")), false);
  const trust = async (ask: TrustAsk) => void (asks.push(ask), trustAll(home, ask.project));
  assert.equal((await install(home, { workflowsDir: dir }, { flowId: "triage", project: root, askTrust: trust })).version, builtIn.version);
  assert.deepEqual(asks.map((a) => a.project), [root]);
  await install(home, { workflowsDir: dir }, { flowId: "triage", project: root, askTrust: trust });
  assert.equal(asks.length, 1, "a trusted project is not asked again");
});

test("raising a trusted project flow's version keeps the project trusted (#165)", async () => {
  const home = openHome(temp("home"));
  const dir = temp("wf");
  const root = project("A");
  trustAll(home, root);
  await install(home, { workflowsDir: dir }, { flowId: "triage", project: root });
  staleHash(join(dir, "flow-triage.ts"));
  const raised = await install(home, { workflowsDir: dir }, { flowId: "triage", project: root });
  assert.equal(raised.version, builtIn.version + 1);
  assert.equal(JSON.parse(readFileSync(join(root, ".agentflows", "flows", "triage.flow.json"), "utf8")).version, builtIn.version + 1);
  await install(home, { workflowsDir: dir }, { flowId: "triage", project: root, askTrust: async () => assert.fail("asked again") });
});
