// Sharing flows (#432): copy to project, export and import, the declared skills only you have, and the hint for a skill
// found nowhere. Every test uses its own temp data folder, fake home and temp repo, never a real one.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { checkSkillsInstalled } from "../src/doctor.ts";
import { flowLayers, openHome, packageDir, type Home } from "../src/home.ts";
import type { Flow } from "../src/model/flow.ts";
import { DEFAULT_AGENTS } from "../src/runner/agents.ts";
import { startServer } from "../src/server/server.ts";
import {
  copySkillsToRepo,
  copyToProject,
  EXPORT_FORMAT,
  exportFlow,
  importFlow,
  incomingSkills,
  incomingSteps,
  personalOnly,
  readIncoming,
  repoSkillFolder,
  skillPlaces,
  writeSkills,
} from "../src/share.ts";
import { checkDeclaredSkills, MATTPOCOCK_SKILLS, type SkillsHere } from "../src/skills.ts";
import { trustAsk } from "../src/trust.ts";

process.env.AGENTFLOWS_WORKTREES = mkdtempSync(join(tmpdir(), "flows-wt-"));
process.env.T3CODE_HOME = mkdtempSync(join(tmpdir(), "flows-t3home-"));

const temp = (t: test.TestContext, name: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `flows-share-${name}-`)));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const skill = (dir: string, body = "# skill\n") => write(join(dir, "SKILL.md"), body);

const end = { id: "end", kind: "end" as const, name: "End" };
/** A flow with one agent step declaring `skills`, and optionally a command step and a subflow step. */
const flow = (id: string, o: { skills?: string[]; command?: string; sub?: string } = {}): Flow => ({
  format: "agentflows/v1",
  id,
  name: `The ${id} flow`,
  version: 1,
  inputs: [],
  start: ["a"],
  model: { instanceId: "claudeAgent", model: "opus" },
  nodes: [
    { id: "a", kind: "agent", name: "Draft", prompt: "Do it.", exits: [{ id: "done", name: "Done" }], ...(o.skills ? { skills: o.skills } : {}) },
    ...(o.command ? [{ id: "c", kind: "command" as const, name: "Build", command: o.command, exits: [{ id: "ok", name: "OK" }] } as Flow["nodes"][number]] : []),
    ...(o.sub ? [{ id: "s", kind: "subflow" as const, name: "Sub", flow: o.sub } as Flow["nodes"][number]] : []),
    end,
  ],
  edges: [{ from: "a", exit: "done", to: "end" }],
});

function setup(t: test.TestContext, personal: Flow[] = []) {
  const home = openHome(join(temp(t, "home"), "data"));
  for (const f of personal) write(join(home.flowsDir, `${f.id}.flow.json`), JSON.stringify(f));
  const repo = temp(t, "repo");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, stdio: "ignore" });
  mkdirSync(join(repo, ".agentflows"), { recursive: true });
  const user = temp(t, "user");
  return { home, repo, user };
}
const projectFlow = (repo: string, id: string) => join(repo, ".agentflows", "flows", `${id}.flow.json`);
const library = (home: Home, repo: string | null) => loadLibrary(flowLayers(home, repo));

test("copy to project: a personal flow keeps its id only under a new one, and lands in .agentflows/flows", (t) => {
  const { home, repo } = setup(t, [flow("mine")]);
  assert.throws(() => copyToProject(home, "mine", repo), { status: 409, message: /can't take the personal id "mine": copy it under a new id/ });
  assert.equal(existsSync(projectFlow(repo, "mine")), false, "a refused copy writes nothing");
  const copied = copyToProject(home, "mine", repo, "team-mine");
  assert.deepEqual(copied, { id: "team-mine", file: projectFlow(repo, "team-mine"), simFile: null, personalSubflows: [] });
  const lib = library(home, repo);
  assert.deepEqual([lib.sourceOf("team-mine"), lib.sourceOf("mine"), lib.get("team-mine")?.name], ["project", "personal", "The mine flow"]);
  assert.throws(() => copyToProject(home, "mine", repo, "team-mine"), { status: 409, message: /A project flow already uses the id "team-mine"/ });
  assert.throws(() => copyToProject(home, "team-mine", repo, "again"), { status: 409, message: /already a project flow/ });
  assert.throws(() => copyToProject(home, "mine", null, "x"), { status: 400, message: /Choose a project first/ });
  assert.throws(() => copyToProject(home, "mine", repo, "Bad Id"), { status: 400 });
});

test("copy to project brings a built-in flow's sim script into .agentflows/sims, and asks for trust before the copy runs", (t) => {
  const { home, repo } = setup(t);
  const copied = copyToProject(home, "pr-review", repo, "team-review");
  const sim = join(repo, ".agentflows", "sims", "team-review.sim.json");
  assert.equal(copied.simFile, sim);
  assert.equal(readFileSync(sim, "utf8"), readFileSync(join(packageDir, "sims", "pr-review.sim.json"), "utf8"));
  const ask = trustAsk(home, repo);
  assert.deepEqual(ask?.changed, ["flows/team-review.flow.json", "sims/team-review.sim.json"], "the copied files go through the trust prompt");
});

test("copy to project lists the subflows only you have", (t) => {
  const { home, repo } = setup(t, [flow("helper"), flow("caller", { sub: "helper" })]);
  assert.deepEqual(copyToProject(home, "caller", repo, "team-caller").personalSubflows, ["helper"]);
});

test("declared skills: repo folders, personal folders, plugins left out; personal-only ones copy into the repo on request", (t) => {
  const { repo, user } = setup(t);
  skill(join(user, ".claude", "skills", "house-style"), "# house style\n");
  write(join(user, ".claude", "skills", "house-style", "refs", "voice.md"), "voice\n");
  skill(join(repo, ".claude", "skills", "in-repo"));
  skill(join(user, ".claude", "skills", "in-repo"));
  const f = flow("x", { skills: ["house-style", "in-repo", "nowhere", "mattpocock-skills:pr"] });
  const places = skillPlaces([f], DEFAULT_AGENTS, user, repo);
  assert.deepEqual(places, [
    { skill: "house-style", repo: [], personal: [join(user, ".claude", "skills", "house-style")] },
    { skill: "in-repo", repo: [".claude/skills/in-repo"], personal: [join(user, ".claude", "skills", "in-repo")] },
    { skill: "nowhere", repo: [], personal: [] },
  ]);
  assert.deepEqual(personalOnly(places).map((p) => p.skill), ["house-style"]);
  assert.deepEqual(repoSkillFolder(DEFAULT_AGENTS, ["claude"]), { folder: ".claude/skills", readBy: ["claude"] });
  assert.deepEqual(repoSkillFolder(DEFAULT_AGENTS, ["claude", "copilot"]), { folder: ".claude/skills", readBy: ["claude", "copilot"] });
  assert.deepEqual(repoSkillFolder(DEFAULT_AGENTS, ["copilot", "codex"])?.folder, ".agents/skills");

  assert.throws(() => copySkillsToRepo(repo, ".claude/skills", places, ["in-repo"]), { status: 409, message: /not a skill found only in your personal skill folders/ });
  assert.throws(() => copySkillsToRepo(repo, "../out", places, ["house-style"]), { status: 400 });
  assert.deepEqual(copySkillsToRepo(repo, ".claude/skills", places, ["house-style"]), { copied: [".claude/skills/house-style"], skipped: [] });
  assert.equal(readFileSync(join(repo, ".claude", "skills", "house-style", "refs", "voice.md"), "utf8"), "voice\n");
  assert.throws(() => copySkillsToRepo(repo, ".claude/skills", places, ["house-style"]), { status: 409, message: /already exists/ });
});

test("a symlinked personal skill is copied as files, never as a link to this machine", (t) => {
  const { repo, user } = setup(t);
  const real = join(user, "elsewhere", "linked");
  skill(real, "# linked\n");
  mkdirSync(join(user, ".claude", "skills"), { recursive: true });
  symlinkSync(real, join(user, ".claude", "skills", "linked"));
  const places = skillPlaces([flow("x", { skills: ["linked"] })], DEFAULT_AGENTS, user, repo);
  // A link inside a skill could reach anything on this machine: it is left out, and listed.
  mkdirSync(join(user, ".ssh"));
  write(join(user, ".ssh", "id"), "secret");
  symlinkSync(join(user, ".ssh"), join(real, "keys"));
  assert.deepEqual(copySkillsToRepo(repo, ".claude/skills", places, ["linked"]), { copied: [".claude/skills/linked"], skipped: ["linked/keys"] });
  assert.equal(readFileSync(join(repo, ".claude", "skills", "linked", "SKILL.md"), "utf8"), "# linked\n");
  assert.equal(existsSync(join(repo, ".claude", "skills", "linked", "keys")), false);
});

test("export holds the flow, its sim script and its skills' text files; import reads it back into the project", (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["house-style"], command: "npm test" })]);
  skill(join(user, ".claude", "skills", "house-style"), "# house style\n");
  write(join(user, ".claude", "skills", "house-style", "logo.png"), "\u0000\u0001binary");
  write(join(user, ".claude", "skills", "house-style", "my notes.md"), "a name import would refuse");
  const { data, skippedFiles, places } = exportFlow(home, "mine", repo, DEFAULT_AGENTS, user);
  assert.equal(data.format, EXPORT_FORMAT);
  assert.equal(data.flow.id, "mine");
  assert.deepEqual(data.skills, { "house-style": { "SKILL.md": "# house style\n" } });
  assert.deepEqual(skippedFiles, ["house-style/logo.png", "house-style/my notes.md"]);
  assert.deepEqual(personalOnly(places).map((p) => p.skill), ["house-style"]);

  const incoming = readIncoming(JSON.stringify(data));
  assert.deepEqual(incomingSteps(incoming.flow), { commands: [{ node: "Build", command: "npm test" }], agents: [] });
  // A project import can't take the personal id; under a new one it lands in the project, and asks for trust.
  assert.throws(() => importFlow(home, incoming, "project", repo), { status: 409, message: /A personal flow already uses the id "mine"/ });
  const imported = importFlow(home, incoming, "project", repo, "team-mine");
  assert.deepEqual([imported.file, imported.source, imported.simDropped], [projectFlow(repo, "team-mine"), "project", false]);
  assert.deepEqual(trustAsk(home, repo)?.changed, ["flows/team-mine.flow.json"]);

  // Its skills are offered only where nothing has them, and written into the repo only when asked.
  const other = temp(t, "teammate");
  assert.deepEqual(incomingSkills(incoming, DEFAULT_AGENTS, other, repo), { offered: ["house-style"], present: [] });
  assert.deepEqual(incomingSkills(incoming, DEFAULT_AGENTS, user, repo), { offered: [], present: ["house-style"] });
  assert.deepEqual(writeSkills(repo, ".claude/skills", incoming, ["house-style"]), [".claude/skills/house-style"]);
  assert.throws(() => writeSkills(repo, ".claude/skills", incoming, ["house-style"]), { status: 409 });
});

test("import takes a plain flow JSON into personal, with the id checks of a new flow", (t) => {
  const { home, repo } = setup(t, [flow("mine")]);
  const text = JSON.stringify(flow("fresh"));
  const res = importFlow(home, readIncoming(text), "personal", repo);
  assert.deepEqual([res.source, res.file, res.simFile], ["personal", join(home.flowsDir, "fresh.flow.json"), null]);
  assert.throws(() => importFlow(home, readIncoming(text), "personal", repo), { status: 409, message: /A personal flow already uses the id "fresh"/ });
  assert.throws(() => importFlow(home, readIncoming(JSON.stringify(flow("pr-review"))), "personal", repo), { status: 409, message: /A built-in flow already uses/ });
  // A personal flow has no sims folder, so a sim script in the export is dropped and said so.
  const pack = JSON.stringify({ format: EXPORT_FORMAT, version: 1, flow: flow("with-sim"), sim: { agents: {} } });
  assert.equal(importFlow(home, readIncoming(pack), "personal", null).simDropped, true);
  const toProject = importFlow(home, readIncoming(pack.replace('"with-sim"', '"with-sim-2"')), "project", repo);
  assert.equal(readFileSync(toProject.simFile!, "utf8"), JSON.stringify({ agents: {} }, null, 2) + "\n");
});

test("import refuses what it can't read safely: not a flow, a newer export, a skill path that leaves its folder", () => {
  const pack = (extra: object) => JSON.stringify({ format: EXPORT_FORMAT, version: 1, flow: flow("x"), ...extra });
  assert.throws(() => readIncoming("nope"), { status: 400, message: /Not JSON/ });
  assert.throws(() => readIncoming(JSON.stringify({ id: "x" })), { status: 400, message: /Not a flow Flows can read/ });
  assert.throws(() => readIncoming(pack({ version: 2 })), { status: 400, message: /version 2/ });
  for (const path of ["../evil.md", "a/../../b", "/abs", "./SKILL.md", "a//b"])
    assert.throws(() => readIncoming(pack({ skills: { s: { "SKILL.md": "x", [path]: "x" } } })), { status: 400 }, path);
  assert.throws(() => readIncoming(pack({ skills: { "../s": { "SKILL.md": "x" } } })), { status: 400 });
  assert.throws(() => readIncoming(pack({ skills: { s: { "notes.md": "x" } } })), { status: 400, message: /no SKILL.md/ });
  assert.throws(() => readIncoming(pack({ skills: { s: { "SKILL.md": "x", a: "x", "a/b": "y" } } })), { status: 400, message: /both as a file and as a folder/ });
  assert.deepEqual(readIncoming(pack({ skills: { s: { "SKILL.md": "x", "refs/a.md": "y" } } })).skills, { s: { "SKILL.md": "x", "refs/a.md": "y" } });
});

const here = (installed: SkillsHere["installed"]): SkillsHere => ({ installed, provided: new Set(MATTPOCOCK_SKILLS), command: () => undefined, plan: () => undefined });

test("a declared skill found nowhere gets the hint to commit it to the repo; Flows still names no install source", () => {
  const lib = new Map([["x", flow("x", { skills: ["house-style"] })]]);
  const [nowhere] = checkDeclaredSkills("x", lib, DEFAULT_AGENTS, here({ claude: new Map(), copilot: new Map() }));
  assert.match(nowhere.message, /agentflows knows no install command for it\. Commit it to the repo's \.claude\/skills folder so the whole team gets it\. The step still runs/);
  // Another agent has it: no hint, since it isn't missing everywhere.
  const [elsewhere] = checkDeclaredSkills("x", lib, DEFAULT_AGENTS, here({ claude: new Map(), copilot: new Map([["house-style", "~/.copilot/skills"]]) }));
  assert.doesNotMatch(elsewhere.message, /commit it/);
  const [finding] = checkSkillsInstalled(["house-style"], here({ claude: new Map() }), ["claude"], undefined, DEFAULT_AGENTS);
  assert.equal(finding.fix, "no install command is known for house-style; install them for claude yourself; house-style is in no skill folder here; commit it to the repo's .claude/skills folder so the whole team gets it");
});

async function serve(t: test.TestContext, personal: Flow[] = []) {
  const { home, repo, user } = setup(t, personal);
  const server = startServer({ home, workflowsDir: null, t3Cli: null, runAdapters: [], notify: () => {}, port: 0, token: "test-token", projectFlag: repo, userHome: user });
  await once(server, "listening");
  t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(base + path, { method, headers: { authorization: "Bearer test-token", ...(method === "GET" ? {} : { "content-type": "application/json" }) }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
    return { status: res.status, data: (await res.json()) as any };
  };
  return { call, home, repo, user };
}

test("serve: copy to project, then copy its personal-only skills into the repo on a second call", async (t) => {
  const { call, repo, user } = await serve(t, [flow("mine", { skills: ["house-style", "gone"] })]);
  skill(join(user, ".claude", "skills", "house-style"));
  assert.equal((await call("POST", "/api/flows/mine/copy-to-project", {})).status, 409);
  const copied = await call("POST", "/api/flows/mine/copy-to-project", { as: "team-mine" });
  assert.equal(copied.status, 200);
  assert.deepEqual([copied.data.id, copied.data.file], ["team-mine", projectFlow(repo, "team-mine")]);
  assert.deepEqual(copied.data.personalOnly, [{ skill: "house-style", from: join(user, ".claude", "skills", "house-style") }]);
  assert.deepEqual(copied.data.nowhere, ["gone"]);
  assert.deepEqual(copied.data.skillFolder, { folder: ".claude/skills", readBy: ["claude"] });
  assert.equal(existsSync(join(repo, ".claude", "skills", "house-style")), false, "skills wait for a yes");
  const skills = await call("POST", "/api/flows/team-mine/skills-to-repo", { skills: ["house-style"] });
  assert.deepEqual(skills.data, { folder: ".claude/skills", readBy: ["claude"], copied: [".claude/skills/house-style"], skipped: [] });
  assert.ok(existsSync(join(repo, ".claude", "skills", "house-style", "SKILL.md")));
});

test("serve: export, then import with a preview that writes nothing", async (t) => {
  const { call, home, repo, user } = await serve(t, [flow("mine", { skills: ["house-style"], command: "npm test" })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const exported = await call("GET", "/api/flows/mine/export");
  assert.equal(exported.status, 200);
  assert.equal(exported.data.fileName, "mine.agentflows.json");
  const text = JSON.stringify(exported.data.export);
  rmSync(join(user, ".claude"), { recursive: true });

  const preview = await call("POST", "/api/flows/import", { text, to: "project", preview: true });
  assert.deepEqual(preview.data.steps.commands, [{ node: "Build", command: "npm test" }]);
  assert.deepEqual(preview.data.skills, { offered: ["house-style"], present: [] });
  assert.equal(preview.data.taken.source, "personal");
  assert.equal(existsSync(projectFlow(repo, "mine")), false);

  assert.equal((await call("POST", "/api/flows/import", { text, to: "project" })).status, 409);
  const done = await call("POST", "/api/flows/import", { text, to: "project", as: "team-mine", skills: ["house-style"] });
  assert.equal(done.status, 200, done.data.error);
  assert.deepEqual([done.data.file, done.data.skills], [projectFlow(repo, "team-mine"), [".claude/skills/house-style"]]);
  assert.equal(library(home, repo).sourceOf("team-mine"), "project");
  assert.equal((await call("POST", "/api/flows/import", { text: "{}", to: "personal" })).status, 400);
  // A skill folder in the way refuses the import before anything is written.
  mkdirSync(join(repo, ".claude", "skills", "house-style-2"), { recursive: true });
  const blocked = JSON.stringify({ ...exported.data.export, skills: { "house-style-2": { "SKILL.md": "x" } } });
  const refused = await call("POST", "/api/flows/import", { text: blocked, to: "project", as: "other-mine", skills: ["house-style-2"] });
  assert.equal(refused.status, 409, refused.data.error);
  assert.equal(existsSync(projectFlow(repo, "other-mine")), false, "a refused import writes no flow");
});
