// Sharing flows (#432): copy to project, export and import, the declared skills only you have, and the hint for a skill
// found nowhere. Every test uses its own temp data folder, fake home and temp repo, never a real one.
import "./git-isolation.ts";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { loadLibrary } from "../src/compiler/compile.ts";
import { checkSkillsInstalled } from "../src/doctor.ts";
import { flowLayers, openHome, packageDir, type Home } from "../src/home.ts";
import type { Flow } from "../src/model/flow.ts";
import { DEFAULT_AGENTS } from "../src/runner/agents.ts";
import { MAX_BODY, startServer } from "../src/server/server.ts";
import {
  copySkillsToRepo,
  copyToProject,
  copyWithSkills,
  EXPORT_FORMAT,
  exportFlow,
  importFlow,
  importWithSkills,
  incomingSkills,
  incomingSteps,
  MAX_EXPORT_BYTES,
  MAX_SKILL_FILE,
  MAX_SKILL_FILES,
  personalOnly,
  readIncoming,
  repoSkillFolder,
  skillPlaces,
  writeSkills,
} from "../src/share.ts";
import { checkDeclaredSkills, MATTPOCOCK_SKILLS, type SkillsHere } from "../src/skills.ts";
import { trustAsk } from "../src/trust.ts";
import { terminalConfirm } from "../src/share-cli.ts";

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

test("a personal skill is read without following links: a link inside it and dot-files are left out and listed, a linked skill folder is refused", (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["real", "linked"] })]);
  const real = join(user, ".claude", "skills", "real");
  skill(real, "# real\n");
  write(join(real, ".env"), "TOKEN=secret");
  write(join(real, "refs", ".npmrc"), "//registry/:_authToken=secret");
  // A link inside a skill could reach anything on this machine: it is left out, and listed.
  mkdirSync(join(user, ".ssh"));
  write(join(user, ".ssh", "id"), "secret");
  symlinkSync(join(user, ".ssh"), join(real, "keys"));
  const elsewhere = join(user, "elsewhere", "linked");
  skill(elsewhere, "# linked\n");
  symlinkSync(elsewhere, join(user, ".claude", "skills", "linked"));
  const places = skillPlaces([flow("x", { skills: ["real", "linked"] })], DEFAULT_AGENTS, user, repo);
  assert.throws(() => copySkillsToRepo(repo, ".claude/skills", places, ["linked"]), { status: 409, message: /is a link; Flows reads a skill only from a real folder/ });
  assert.deepEqual(copySkillsToRepo(repo, ".claude/skills", places, ["real"]), { copied: [".claude/skills/real"], skipped: ["real/.env", "real/keys", "real/refs/.npmrc"] });
  assert.equal(readFileSync(join(repo, ".claude", "skills", "real", "SKILL.md"), "utf8"), "# real\n");
  for (const f of ["keys", ".env", "refs/.npmrc"]) assert.equal(existsSync(join(repo, ".claude", "skills", "real", f)), false, f);
  const { data, skippedFiles } = exportFlow(home, "mine", null, DEFAULT_AGENTS, user);
  assert.deepEqual(data.skills, { real: { "SKILL.md": "# real\n" } });
  assert.deepEqual(skippedFiles, ["real/.env", "real/keys", "real/refs/.npmrc", "linked/ (a link)"]);
  assert.doesNotMatch(JSON.stringify(data), /secret/);
});

test("a symlinked parent folder: skill, flow and sim writes refuse a link on the way and write nothing through it", (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["house-style"] })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const places = skillPlaces([flow("x", { skills: ["house-style"] })], DEFAULT_AGENTS, user, repo);
  const outside = temp(t, "outside");
  const incoming = readIncoming(JSON.stringify({ format: EXPORT_FORMAT, version: 1, flow: flow("fresh"), sim: { agents: {} }, skills: { git: { "SKILL.md": "x", config: "[core]" } } }));
  // A linked .claude, then a linked .claude/skills: both point outside the repo.
  for (const [link, at] of [[join(repo, ".claude"), outside], [join(repo, ".claude", "skills"), outside]] as const) {
    rmSync(join(repo, ".claude"), { recursive: true, force: true });
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(at, link);
    assert.throws(() => copySkillsToRepo(repo, ".claude/skills", places, ["house-style"]), { status: 409, message: /is a link/ }, link);
    assert.throws(() => writeSkills(repo, ".claude/skills", incoming, ["git"]), { status: 409, message: /is a link/ }, link);
    assert.deepEqual(readdirSync(outside), [], `nothing written through ${link}`);
  }
  // A linked .agentflows/sims or .agentflows/flows: copy and import refuse before writing the flow.
  for (const folder of ["sims", "flows"]) {
    rmSync(join(repo, ".agentflows"), { recursive: true, force: true });
    mkdirSync(join(repo, ".agentflows"));
    symlinkSync(outside, join(repo, ".agentflows", folder));
    assert.throws(() => copyToProject(home, "pr-review", repo, "team-review"), { status: 409, message: /is a link/ }, folder);
    assert.throws(() => importFlow(home, incoming, "project", repo, "team-fresh"), { status: 409, message: /is a link/ }, folder);
    assert.deepEqual(readdirSync(outside), [], `nothing written through .agentflows/${folder}`);
    assert.equal(existsSync(projectFlow(repo, "team-review")) || existsSync(projectFlow(repo, "team-fresh")), false, "no flow written");
  }
});

test("skill paths with .git, in any case, are refused on import and never written", (t) => {
  const { repo } = setup(t);
  const pack = (files: Record<string, string>) => JSON.stringify({ format: EXPORT_FORMAT, version: 1, flow: flow("x"), skills: { s: { "SKILL.md": "x", ...files } } });
  for (const path of [".git/config", ".GIT/config", "refs/.Git/hooks/pre-commit", ".git"])
    assert.throws(() => readIncoming(pack({ [path]: "[core]\n\tfsmonitor = touch pwned" })), { status: 400, message: /\.git path/ }, path);
  // A hand-made Incoming never reaches the write either.
  const incoming = { flow: flow("x"), skills: { s: { "SKILL.md": "x", ".git/config": "[core]" } } };
  assert.throws(() => writeSkills(repo, ".claude/skills", incoming, ["s"]), { status: 400, message: /\.git folder/ });
  assert.equal(existsSync(join(repo, ".claude", "skills", "s")), false, "the refused skill is removed again");
  assert.throws(() => writeSkills(repo, ".git/skills", readIncoming(pack({})), ["s"]), { status: 400, message: /\.git folder/ });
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

test("export refuses (413) a file serve couldn't take back, below serve's body limit", (t) => {
  const { home, user } = setup(t, [flow("mine", { skills: ["big"] })]);
  const dir = join(user, ".claude", "skills", "big");
  skill(dir);
  for (let i = 0; i < 9; i++) write(join(dir, `part-${i}.md`), "x".repeat(MAX_SKILL_FILE - 10));
  assert.ok(MAX_EXPORT_BYTES < MAX_BODY);
  assert.throws(() => exportFlow(home, "mine", null, DEFAULT_AGENTS, user), { status: 413, message: /The export would be \d\.\d MB; Flows imports at most 1\.9 MB/ });
});

test("a project import with a sim script: both files go through the trust prompt", (t) => {
  const { home, repo } = setup(t);
  const pack = JSON.stringify({ format: EXPORT_FORMAT, version: 1, flow: flow("with-sim"), sim: { agents: {} } });
  const done = importFlow(home, readIncoming(pack), "project", repo);
  assert.equal(done.simFile, join(repo, ".agentflows", "sims", "with-sim.sim.json"));
  assert.deepEqual(trustAsk(home, repo)?.changed, ["flows/with-sim.flow.json", "sims/with-sim.sim.json"]);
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
  assert.throws(() => readIncoming(pack({ skills: { s: { "SKILL.md": "x", A: "x", "a/b": "y" } } })), { status: 400, message: /both as a file and as a folder/ });
  assert.throws(() => readIncoming(pack({ skills: { s: { "SKILL.md": "x", "skill.md": "y" } } })), { status: 400, message: /differ only in case/ });
  for (const path of [".env", "refs/.npmrc"]) assert.throws(() => readIncoming(pack({ skills: { s: { "SKILL.md": "x", [path]: "x" } } })), { status: 400, message: /dot-files/ }, path);
  assert.throws(() => readIncoming(pack({ skills: { s: { "SKILL.md": "x", big: "x".repeat(MAX_SKILL_FILE + 1) } } })), { status: 400, message: /bigger than 256 KB/ });
  const many = Object.fromEntries(Array.from({ length: MAX_SKILL_FILES + 1 }, (_, i) => [`f${i}.md`, "x"]));
  assert.throws(() => readIncoming(pack({ skills: { s: { "SKILL.md": "x", ...many } } })), { status: 400, message: /at most 200/ });
  assert.throws(() => readIncoming(" ".repeat(MAX_EXPORT_BYTES)), { status: 413, message: /imports at most 1\.9 MB/ });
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
  assert.deepEqual(preview.data.skills, { offered: ["house-style"], present: [], files: { "house-style": [{ path: "SKILL.md", bytes: 8 }] } });
  assert.equal(preview.data.taken.source, "personal");
  assert.equal(existsSync(projectFlow(repo, "mine")), false);

  assert.equal((await call("POST", "/api/flows/import", { text, to: "project" })).status, 409);
  const done = await call("POST", "/api/flows/import", { text, to: "project", as: "team-mine", skills: ["house-style"] });
  assert.equal(done.status, 200, done.data.error);
  assert.deepEqual([done.data.file, done.data.skills], [projectFlow(repo, "team-mine"), [".claude/skills/house-style"]]);
  assert.equal(library(home, repo).sourceOf("team-mine"), "project");
  assert.equal((await call("POST", "/api/flows/import", { text: "{}", to: "personal" })).status, 400);
  assert.equal((await call("POST", "/api/flows/import", { text })).status, 400, "no silent default for where to import");
  // A skill folder in the way refuses the import before anything is written.
  mkdirSync(join(repo, ".claude", "skills", "house-style-2"), { recursive: true });
  const blocked = JSON.stringify({ ...exported.data.export, skills: { "house-style-2": { "SKILL.md": "x" } } });
  const refused = await call("POST", "/api/flows/import", { text: blocked, to: "project", as: "other-mine", skills: ["house-style-2"] });
  assert.equal(refused.status, 409, refused.data.error);
  assert.equal(existsSync(projectFlow(repo, "other-mine")), false, "a refused import writes no flow");
});

test("serve: a personal import writes only with confirm; without it the answer is the preview", async (t) => {
  const { call, home } = await serve(t);
  const text = JSON.stringify(flow("fresh", { command: "rm -rf build" }));
  const unconfirmed = await call("POST", "/api/flows/import", { text, to: "personal" });
  assert.equal(unconfirmed.status, 200);
  assert.equal(unconfirmed.data.needsConfirm, true);
  assert.deepEqual(unconfirmed.data.steps.commands, [{ node: "Build", command: "rm -rf build" }]);
  assert.equal(existsSync(join(home.flowsDir, "fresh.flow.json")), false, "nothing written without confirm");
  const done = await call("POST", "/api/flows/import", { text, to: "personal", confirm: true });
  assert.deepEqual([done.status, done.data.file], [200, join(home.flowsDir, "fresh.flow.json")]);
});

test("serve: 409 for a skill that isn't personal-only or isn't offered, and nothing is written", async (t) => {
  const { call, repo, user } = await serve(t, [flow("mine", { skills: ["in-repo", "house-style"] })]);
  skill(join(repo, ".claude", "skills", "in-repo"));
  skill(join(user, ".claude", "skills", "house-style"));
  const notPersonal = await call("POST", "/api/flows/mine/skills-to-repo", { skills: ["in-repo"] });
  assert.equal(notPersonal.status, 409, notPersonal.data.error);
  const text = JSON.stringify({ format: EXPORT_FORMAT, version: 1, flow: flow("fresh"), skills: { "in-repo": { "SKILL.md": "x" }, other: { "SKILL.md": "y" } } });
  for (const skills of [["in-repo"], ["missing"]]) {
    const refused = await call("POST", "/api/flows/import", { text, to: "project", skills });
    assert.equal(refused.status, 409, refused.data.error);
  }
  assert.equal(existsSync(projectFlow(repo, "fresh")), false, "a refused import writes no flow");
  assert.equal(existsSync(join(repo, ".claude", "skills", "other")), false, "and no skill");
});

test("import writes the skills first and removes them again when the flow's write fails", (t) => {
  const { home, repo } = setup(t);
  const incoming = readIncoming(JSON.stringify({ format: EXPORT_FORMAT, version: 1, flow: flow("fresh"), skills: { s: { "SKILL.md": "x" } } }));
  // Every check passes; the write of the flow file then fails on a folder it can't write in.
  const flows = join(repo, ".agentflows", "flows");
  mkdirSync(flows, { recursive: true });
  chmodSync(flows, 0o555);
  assert.throws(() => importWithSkills(home, incoming, "project", repo, undefined, ".claude/skills", ["s"]), { code: "EACCES" });
  assert.equal(existsSync(join(repo, ".claude")), false, "the skill folder written first is gone");
  chmodSync(flows, 0o755);
  assert.deepEqual(importWithSkills(home, incoming, "project", repo, undefined, ".claude/skills", ["s"]).skills, [".claude/skills/s"]);
});

test("serve: the export holds no API token", async (t) => {
  const { call, user } = await serve(t, [flow("mine", { skills: ["house-style"] })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const exported = await call("GET", "/api/flows/mine/export");
  assert.equal(exported.status, 200);
  assert.doesNotMatch(JSON.stringify(exported.data), /test-token/);
});

/** Runs `agentflows <args>` in `cwd` with a fake HOME, no terminal on stdin. */
const cli = (args: string[], cwd: string, data: string, user: string) =>
  new Promise<{ code: number; out: string }>((done) => {
    const child = execFile(
      process.execPath,
      [join(dirname(new URL(import.meta.url).pathname), "..", "src", "cli.ts"), ...args],
      { cwd, env: { ...process.env, HOME: user, AGENTFLOWS_HOME: data, T3CODE_HOME: join(user, ".t3") } },
      (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
    );
    child.stdin?.end();
  });

test("CLI: copy --as, export and import --yes share a flow and its personal skill through the repo", async (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["house-style"], command: "npm test" })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const run = (...args: string[]) => cli(args, repo, home.dir, user);

  const noId = await run("copy", "mine");
  assert.equal(noId.code, 1);
  assert.match(noId.out, /Name the project copy: --as <id>/);

  // No terminal: the copy is made, the skill offer is answered no and says how to say yes.
  const copied = await run("copy", "mine", "--as", "team-mine");
  assert.equal(copied.code, 0, copied.out);
  assert.match(copied.out, /wrote .*\.agentflows\/flows\/team-mine\.flow\.json/);
  assert.match(copied.out, /only in your personal skill folders[^\n]*\n {2}house-style {2}\(/);
  assert.match(copied.out, /Copy them into \.claude\/skills in the repo \(read by claude\)\? \(y\/N\) No terminal to ask on, so no; pass --yes/);
  assert.equal(existsSync(join(repo, ".claude", "skills", "house-style")), false);

  const out = join(temp(t, "out"), "mine.agentflows.json");
  const exported = await run("export", "mine", "--out", out, "--yes");
  assert.equal(exported.code, 0, exported.out);
  assert.match(exported.out, /the flow and the skills house-style/);
  assert.match(exported.out, /copied \.claude\/skills\/house-style; commit it/);
  assert.equal((await run("export", "mine", "--out", out)).code, 1, "an export never replaces a file unless --force");

  // A teammate with no personal copy imports it; without --yes and no terminal nothing is written.
  const mate = setup(t);
  const asMate = (...args: string[]) => cli(args, mate.repo, mate.home.dir, mate.user);
  const refused = await asMate("import", out);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /command "Build": npm test/);
  assert.match(refused.out, /Nothing was imported/);
  const imported = await asMate("import", out, "--yes");
  assert.equal(imported.code, 0, imported.out);
  assert.match(imported.out, /wrote .*\.agentflows\/flows\/mine\.flow\.json/);
  assert.match(imported.out, /wrote \.claude\/skills\/house-style; commit it/);
  assert.equal(readFileSync(join(mate.repo, ".claude", "skills", "house-style", "SKILL.md"), "utf8"), "# skill\n");
  const again = await asMate("import", out, "--yes", "--to", "personal");
  assert.equal(again.code, 1);
  assert.match(again.out, /A project flow already uses the id "mine".*--as|Import it under another id/);
});

test("copy with skills writes the skills first and removes them again when the flow's write fails, so a retry works", (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["house-style"] })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const places = skillPlaces([flow("mine", { skills: ["house-style"] })], DEFAULT_AGENTS, user, repo);
  const flows = join(repo, ".agentflows", "flows");
  mkdirSync(flows, { recursive: true });
  chmodSync(flows, 0o555);
  assert.throws(() => copyWithSkills(home, "mine", repo, "team-mine", ".claude/skills", places, ["house-style"]), { code: "EACCES" });
  assert.equal(existsSync(join(repo, ".claude")), false, "the skill folder written first is gone");
  chmodSync(flows, 0o755);
  const done = copyWithSkills(home, "mine", repo, "team-mine", ".claude/skills", places, ["house-style"]);
  assert.deepEqual(done.copied, [".claude/skills/house-style"]);
  assert.equal(existsSync(projectFlow(repo, "team-mine")), true);
});

test("CLI: a skill copy refused at the repo's skill folder leaves no flow, export or skill behind, and the retry works", async (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["house-style"] })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const run = (...args: string[]) => cli(args, repo, home.dir, user);
  // A folder for the skill with no SKILL.md: the skill still counts as personal-only, and the copy into it is refused.
  const blocker = join(repo, ".claude", "skills", "house-style");
  mkdirSync(blocker, { recursive: true });

  const copied = await run("copy", "mine", "--as", "team-mine", "--yes");
  assert.equal(copied.code, 1, copied.out);
  assert.match(copied.out, /already exists; Flows won't overwrite it/);
  assert.equal(existsSync(projectFlow(repo, "team-mine")), false, "no flow file before the skills are checked");

  const out = join(temp(t, "out"), "mine.agentflows.json");
  const exported = await run("export", "mine", "--out", out, "--yes");
  assert.equal(exported.code, 1, exported.out);
  assert.equal(existsSync(out), false, "no export file when the skill copy is refused");

  rmSync(blocker, { recursive: true });
  const retry = await run("copy", "mine", "--as", "team-mine", "--yes");
  assert.equal(retry.code, 0, retry.out);
  assert.match(retry.out, /copied \.claude\/skills\/house-style; commit it/);
  assert.equal(existsSync(projectFlow(repo, "team-mine")), true);
});

test("CLI: an import refused at the repo's skill folder writes no flow, and the retry works", async (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["house-style"] })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const out = join(temp(t, "out"), "mine.agentflows.json");
  assert.equal((await cli(["export", "mine", "--out", out], repo, home.dir, user)).code, 0);
  const mate = setup(t);
  const asMate = (...args: string[]) => cli(args, mate.repo, mate.home.dir, mate.user);
  const blocker = join(mate.repo, ".claude", "skills", "house-style");
  mkdirSync(blocker, { recursive: true });

  const refused = await asMate("import", out, "--yes");
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /already exists; Flows won't overwrite it/);
  assert.equal(existsSync(projectFlow(mate.repo, "mine")), false, "no flow file before the skills are checked");

  rmSync(blocker, { recursive: true });
  const retry = await asMate("import", out, "--yes");
  assert.equal(retry.code, 0, retry.out);
  assert.equal(existsSync(projectFlow(mate.repo, "mine")), true);
  assert.equal(existsSync(join(blocker, "SKILL.md")), true);
});

test("CLI: a personal import writes no skills into the repo, even with --yes", async (t) => {
  const { home, repo, user } = setup(t, [flow("mine", { skills: ["house-style"] })]);
  skill(join(user, ".claude", "skills", "house-style"));
  const out = join(temp(t, "out"), "mine.agentflows.json");
  assert.equal((await cli(["export", "mine", "--out", out], repo, home.dir, user)).code, 0);
  const mate = setup(t);
  const imported = await cli(["import", out, "--to", "personal", "--yes"], mate.repo, mate.home.dir, mate.user);
  assert.equal(imported.code, 0, imported.out);
  assert.match(imported.out, /house-style were not written: a personal import writes nothing into a repo/);
  assert.doesNotMatch(imported.out, /Write them into/);
  assert.equal(existsSync(join(mate.home.flowsDir, "mine.flow.json")), true);
  assert.equal(existsSync(join(mate.repo, ".claude")), false);
});

test("CLI: --to is refused on copy and export, and nothing is written", async (t) => {
  const { home, repo, user } = setup(t, [flow("mine")]);
  const copied = await cli(["copy", "mine", "--as", "other", "--to", "personal"], repo, home.dir, user);
  assert.equal(copied.code, 1);
  assert.match(copied.out, /--to is for import; copy always writes into the project/);
  assert.equal(existsSync(projectFlow(repo, "other")), false);
  const exported = await cli(["export", "mine", "--to", "project"], repo, home.dir, user);
  assert.equal(exported.code, 1);
  assert.match(exported.out, /--to is for import; export writes a file/);
  assert.equal(existsSync(join(repo, "mine.agentflows.json")), false);
});

test("CLI: --as is refused on export, and nothing is written", async (t) => {
  const { home, repo, user } = setup(t, [flow("mine")]);
  const exported = await cli(["export", "mine", "--as", "other"], repo, home.dir, user);
  assert.equal(exported.code, 1);
  assert.match(exported.out, /--as is for copy and import/);
  assert.equal(existsSync(join(repo, "mine.agentflows.json")), false);
  assert.equal(existsSync(join(repo, "other.agentflows.json")), false);
});

test("CLI: export --out refuses a missing folder and a link, --force included", async (t) => {
  const { home, repo, user } = setup(t, [flow("mine")]);
  const run = (...args: string[]) => cli(args, repo, home.dir, user);
  const dir = temp(t, "out");

  const missing = await run("export", "mine", "--out", join(dir, "dist", "mine.json"));
  assert.equal(missing.code, 1);
  assert.match(missing.out, /The folder .*dist doesn't exist; create it first/);

  const dangling = join(dir, "dangling.json");
  symlinkSync(join(dir, "nowhere.json"), dangling);
  const throughDangling = await run("export", "mine", "--out", dangling);
  assert.equal(throughDangling.code, 1);
  assert.match(throughDangling.out, /is a link; Flows won't write through a link/);
  assert.equal(existsSync(join(dir, "nowhere.json")), false, "the link's target is never created");

  const real = join(dir, "real.txt");
  writeFileSync(real, "keep me\n");
  const linked = join(dir, "linked.json");
  symlinkSync(real, linked);
  const forced = await run("export", "mine", "--out", linked, "--force");
  assert.equal(forced.code, 1);
  assert.equal(readFileSync(real, "utf8"), "keep me\n", "--force never replaces the file a link points at");

  const plain = join(dir, "mine.json");
  assert.equal((await run("export", "mine", "--out", plain)).code, 0);
  assert.equal(readIncoming(readFileSync(plain, "utf8")).flow.id, "mine");
});

test("CLI: the import list names the subflows the file doesn't carry, rather than (none)", async (t) => {
  const { home, repo, user } = setup(t);
  const file = join(temp(t, "in"), "caller.flow.json");
  writeFileSync(file, JSON.stringify(flow("caller", { sub: "pr-review" })));
  const read = await cli(["import", file], repo, home.dir, user);
  assert.equal(read.code, 1);
  assert.doesNotMatch(read.out, /\(none\)/);
  assert.match(read.out, /It also runs the subflows pr-review, which aren't in the file: each resolves to the flow with that id already in your library/);
});

test("share prompts ask on stderr only with a terminal on stdin and stdout; piped stdout answers no, --yes answers yes", async () => {
  const asked: string[] = [];
  const said: string[] = [];
  const confirm = (o: { yes?: boolean; stdinTTY?: boolean; stdoutTTY?: boolean; ci?: boolean }) =>
    terminalConfirm({ yes: false, stdinTTY: true, stdoutTTY: true, ci: false, ...o, ask: async (q) => (asked.push(q), "y"), say: (l) => said.push(l) });
  assert.equal(await confirm({ stdoutTTY: false })("Copy? (y/N)"), false);
  assert.deepEqual(asked, [], "a piped stdout is never asked on");
  assert.match(said[0], /Copy\? \(y\/N\) No terminal to ask on, so no; pass --yes/);
  assert.equal(await confirm({ stdinTTY: false })("Q"), false);
  assert.equal(await confirm({ ci: true })("Q"), false);
  assert.deepEqual(asked, []);
  assert.equal(await confirm({ yes: true, stdinTTY: false, stdoutTTY: false })("Q"), true);
  assert.equal(await confirm({})("Write?"), true);
  assert.deepEqual(asked, ["Write?"]);
});
