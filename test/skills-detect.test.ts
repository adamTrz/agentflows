// Declared skills (#45): plugin skills count as installed, the folder fallback when a plugin CLI is missing, and the
// warnings `check --runner` and `doctor` give with the install command. Every test uses a fake HOME and fake CLIs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkSkillsInstalled } from "../src/doctor.ts";
import type { Flow } from "../src/model/flow.ts";
import { DEFAULT_AGENTS } from "../src/runner/agents.ts";
import { checkDeclaredSkills, declaredSkills, detectSkills, hasSkill, installedSkills, installPlan, shellLine, MATTPOCOCK_SKILLS, missingSkills, pluginSkillNames, skillNeeds, type RunCli, type SkillsHere } from "../src/skills.ts";

const CLAUDE_CMD = "claude plugin install mattpocock-skills@claude-plugins-official --scope user";
const COPILOT_CMD = "copilot plugin marketplace add mattpocock/skills && copilot plugin install mattpocock-skills@mattpocock";

function tmp(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flows-skills-detect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "home"));
  mkdirSync(join(dir, "bin"));
  return { home: join(dir, "home"), bin: join(dir, "bin"), dir };
}
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const skill = (dir: string) => write(join(dir, "SKILL.md"), "# skill\n");
/** A fake CLI on PATH that logs each call to `<bin>/<name>.log`, prints a canned answer per `plugin ...` subcommand and fails on anything else. */
function fakeCli(bin: string, name: string, answers: Record<string, unknown>) {
  const cases = Object.entries(answers).map(([args, out]) => `  "${args}") /bin/cat <<'JSON'\n${JSON.stringify(out)}\nJSON\n  ;;`);
  write(join(bin, name), `#!/bin/sh\necho "$*" >> "${join(bin, `${name}.log`)}"\ncase "$*" in\n${cases.join("\n")}\n  *) exit 2 ;;\nesac\n`);
  chmodSync(join(bin, name), 0o755);
}
const calls = (bin: string, name: string) => (existsSync(join(bin, `${name}.log`)) ? readFileSync(join(bin, `${name}.log`), "utf8").trim().split("\n") : []);
/** A plugin laid out like mattpocock-skills 1.3.1: skills nested a level down, listed in the manifest; `misc/` isn't listed. */
function nestedPlugin(root: string) {
  write(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "mattpocock-skills", skills: ["./skills/engineering/pr", "./skills/productivity/grilling"] }));
  skill(join(root, "skills", "engineering", "pr"));
  skill(join(root, "skills", "productivity", "grilling"));
  skill(join(root, "skills", "misc", "unlisted"));
}

test("Claude's enabled plugin skills count as installed, as plugin:skill and skill, honoring the manifest's nested paths", async (t) => {
  const f = tmp(t);
  const live = join(f.home, ".claude", "plugins", "cache", "claude-plugins-official", "mattpocock-skills", "1.3.1");
  nestedPlugin(live);
  const off = join(f.home, ".claude", "plugins", "cache", "other", "off", "1.0.0");
  skill(join(off, "skills", "secret"));
  fakeCli(f.bin, "claude", {
    "plugin list --json": [
      { id: "mattpocock-skills@claude-plugins-official", enabled: true, installPath: live, scope: "user" },
      { id: "off@other", enabled: false, installPath: off, scope: "user" },
    ],
  });
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } });
  assert.deepEqual([...skills.claude.keys()].sort(), ["grilling", "mattpocock-skills:grilling", "mattpocock-skills:pr", "pr"]);
  assert.equal(skills.claude.get("pr"), "plugin mattpocock-skills");
  assert.ok(hasSkill(skills.claude, "pr") && hasSkill(skills.claude, "mattpocock-skills:pr"));
  assert.ok(!hasSkill(skills.claude, "other:pr"), "a declared plugin:skill matches only that plugin");
  assert.ok(!hasSkill(skills.claude, "unlisted") && !hasSkill(skills.claude, "secret"), "unlisted and disabled plugin skills don't count");
  assert.deepEqual([...skills.copilot.keys()], [], "the Claude plugin is not Copilot's");
});

test("Copilot's enabled plugin skills count as installed, read from installed-plugins/<marketplace>/<plugin>", async (t) => {
  const f = tmp(t);
  const base = join(f.home, ".copilot", "installed-plugins");
  skill(join(base, "mattpocock", "mattpocock-skills", "skills", "pr"));
  skill(join(base, "awesome-copilot", "disabled-one", "skills", "nope"));
  fakeCli(f.bin, "copilot", {
    "plugin list --json": [
      { name: "computer-use", enabled: false, source: "builtin", marketplace: "", version: "0.1.102" },
      { name: "mattpocock-skills", enabled: true, source: "marketplace", marketplace: "mattpocock", version: "1.3.1" },
      { name: "disabled-one", enabled: false, source: "marketplace", marketplace: "awesome-copilot", version: "1.0.0" },
    ],
  });
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } });
  assert.deepEqual([...skills.copilot.keys()].sort(), ["mattpocock-skills:pr", "pr"]);
});

test("with no plugin CLI on PATH, detection falls back to the plugin folders", async (t) => {
  const f = tmp(t);
  const plugins = join(f.home, ".claude", "plugins");
  const live = join(plugins, "cache", "claude-plugins-official", "mattpocock-skills", "1.3.1");
  nestedPlugin(live);
  const off = join(plugins, "cache", "mattpocock", "mattpocock-skills", "1.2.3");
  skill(join(off, "skills", "old-only"));
  write(join(plugins, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "mattpocock-skills@claude-plugins-official": [{ installPath: live }], "mattpocock-skills@mattpocock": [{ installPath: off }] } }));
  write(join(f.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "mattpocock-skills@claude-plugins-official": true, "mattpocock-skills@mattpocock": false } }));
  skill(join(f.home, ".copilot", "installed-plugins", "mattpocock", "mattpocock-skills", "skills", "tdd"));
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } });
  assert.deepEqual([...skills.claude.keys()].sort(), ["grilling", "mattpocock-skills:grilling", "mattpocock-skills:pr", "pr"], "settings.json disables the old install");
  assert.deepEqual([...skills.copilot.keys()].sort(), ["mattpocock-skills:tdd", "tdd"]);
  // With no installed_plugins.json either, the newest cached version of each enabled plugin counts.
  rmSync(join(plugins, "installed_plugins.json"));
  assert.ok((await installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } })).claude.has("mattpocock-skills:pr"));
});

test("a plugin's skills: the manifest's paths plus skills/<name>, and a root SKILL.md when it has no skills folder", async (t) => {
  const f = tmp(t);
  const root = join(f.dir, "p");
  write(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ skills: "./extra", name: "p" }));
  skill(join(root, "extra", "a"));
  skill(join(root, "skills", "b"));
  assert.deepEqual(pluginSkillNames(root, "claude", "p").sort(), ["a", "b"]);
  const single = join(f.dir, "single");
  skill(single);
  assert.deepEqual(pluginSkillNames(single, "copilot", "single"), ["single"]);
  const escape = join(f.dir, "escape");
  write(join(escape, ".claude-plugin", "plugin.json"), JSON.stringify({ skills: ["../p/extra"] }));
  assert.deepEqual(pluginSkillNames(escape, "claude", "escape"), [], "a path out of the plugin isn't followed");
});

const installCommand = async (...args: Parameters<typeof installPlan>) => shellLine(await installPlan(...args));

test("install commands: the marketplace add only when the CLI doesn't know it; other agents get npx, printed", async (t) => {
  const f = tmp(t);
  fakeCli(f.bin, "claude", { "plugin marketplace list --json": [{ name: "claude-plugins-official" }] });
  fakeCli(f.bin, "copilot", { "plugin marketplace list --json": [{ name: "awesome-copilot", isDefault: true }] });
  const env = { PATH: f.bin };
  assert.equal(await installCommand("claude", DEFAULT_AGENTS.claude, { env }), CLAUDE_CMD);
  assert.equal(await installCommand("copilot", DEFAULT_AGENTS.copilot, { env }), COPILOT_CMD);
  assert.equal(await installCommand("codex", DEFAULT_AGENTS.codex, { env }), "npx skills@latest add mattpocock/skills -a codex");
  assert.equal(await installCommand("claude", DEFAULT_AGENTS.claude, { env: { PATH: join(f.dir, "none") } }), `claude plugin marketplace add anthropics/claude-plugins-official && ${CLAUDE_CMD}`);
  // An agents.json entry that starts Claude's adapter under another id still uses Claude's CLI.
  assert.match(await installCommand("work", { command: ["/opt/bin/claude-agent-acp"] }, { env }), /^claude plugin install/);
  // An id a shell treats specially is quoted, so the printed line runs exactly the argv.
  assert.equal(await installCommand("x; rm -rf ~ 'q'", { command: ["other-acp"] }, { env }), `npx skills@latest add mattpocock/skills -a 'x; rm -rf ~ '\\''q'\\'''`);
});

const end = { id: "end", kind: "end" as const, name: "End" };
const flowWith = (skills: string[] | undefined, nodeSkills: string[] | undefined, prompt = "Do it."): Flow => ({
  format: "agentflows/v1", id: "one", name: "One", version: 1, inputs: [], start: ["a"],
  model: { instanceId: "claudeAgent", model: "opus" },
  ...(skills ? { skills } : {}),
  nodes: [{ id: "a", kind: "agent", name: "Draft", prompt, exits: [{ id: "done", name: "Done" }], ...(nodeSkills ? { skills: nodeSkills } : {}) }, end],
  edges: [{ from: "a", exit: "done", to: "end" }],
});
const noPlugins: RunCli = async () => undefined;
/** Detection with no plugin CLIs, and fixed install commands. */
const here = (installed: SkillsHere["installed"], command: (id: string) => string | undefined = () => CLAUDE_CMD): SkillsHere => ({ installed, provided: new Set(MATTPOCOCK_SKILLS), command, plan: () => undefined });

test("check warns on each declared skill the step's agent lacks, naming the skill, the agent and the install command", async (t) => {
  const f = tmp(t);
  const lib = new Map([["one", flowWith(["grilling"], ["pr", "house-style"])]]);
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const warnings = checkDeclaredSkills("one", lib, DEFAULT_AGENTS, here(skills));
  assert.deepEqual(warnings.map((w) => [w.code, w.path]), [["skill_not_installed", "skills"], ["skill_not_installed", "nodes[0].skills"], ["skill_not_installed", "nodes[0].skills"]]);
  assert.equal(
    warnings[1].message,
    `Step "Draft" relies on the pr skill, which claude does not have installed. Install it with: ${CLAUDE_CMD} The step still runs without it and follows its built-in steps.`,
  );
  assert.match(warnings[2].message, /house-style skill, .* agentflows knows no install command for it\. Commit it to the repo.s \.claude\/skills folder so the whole team gets it\. The step still runs without it/);
  // Installed as a plugin skill, the declared bare name is met.
  skills.claude.set("mattpocock-skills:pr", "plugin mattpocock-skills").set("pr", "plugin mattpocock-skills");
  assert.deepEqual(checkDeclaredSkills("one", lib, DEFAULT_AGENTS, here(skills)).map((w) => w.message.match(/the (\S+) skill/)?.[1]), ["grilling", "house-style"]);
  // --agent moves every step onto that agent.
  assert.match(checkDeclaredSkills("one", lib, DEFAULT_AGENTS, here(skills, (id) => `install for ${id}`), { agent: "copilot" })[0].message, /which copilot does not .* install for copilot/);
});

test("a step whose prompt names a declared skill gets one warning, not the decision-9 note as well", async (t) => {
  const f = tmp(t);
  skill(join(f.home, ".copilot", "skills", "pr"));
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const undeclared = checkDeclaredSkills("one", new Map([["one", flowWith(undefined, undefined, "Write it with the pr skill.")]]), DEFAULT_AGENTS, here(skills));
  assert.deepEqual(undeclared.map((w) => w.code), ["skill_missing"], "the decision-9 note stays for an undeclared skill");
  const declared = checkDeclaredSkills("one", new Map([["one", flowWith(undefined, ["mattpocock-skills:pr"], "Write it with the pr skill.")]]), DEFAULT_AGENTS, here(skills));
  assert.deepEqual(declared.map((w) => w.code), ["skill_not_installed"]);
  const other = checkDeclaredSkills("one", new Map([["one", flowWith(undefined, ["acme:pr"], "Write it with the pr skill.")]]), DEFAULT_AGENTS, here(skills));
  assert.deepEqual(other.map((w) => w.code), ["skill_not_installed"], "the declaration names the skill the prompt means, whichever plugin it is from");
});

test("doctor warns per agent on the declared skills it lacks, with the install command as the fix", async (t) => {
  const f = tmp(t);
  skill(join(f.home, ".claude", "skills", "pr"));
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  // `mattpocock-skills:pr` and `pr` are one skill: copilot lacks it once.
  const declared = declaredSkills([flowWith(["grilling"], ["pr", "house-style", "mattpocock-skills:pr"])]);
  assert.deepEqual(declared, ["grilling", "pr", "house-style", "mattpocock-skills:pr"]);
  const findings = checkSkillsInstalled(declared, here(skills, (id) => (id === "claude" ? CLAUDE_CMD : COPILOT_CMD)), ["claude", "copilot"]);
  assert.deepEqual(findings, [
    {
      check: "skills claude",
      status: "warn",
      message: "claude lacks grilling, house-style, mattpocock-skills:pr, which the flows here declare; steps on claude that rely on them run without them and follow their built-in steps",
      fix: `${CLAUDE_CMD}; no install command is known for house-style; install them for claude yourself`,
    },
    {
      check: "skills copilot",
      status: "warn",
      message: "copilot lacks grilling, pr, house-style, which the flows here declare; steps on copilot that rely on them run without them and follow their built-in steps",
      fix: `${COPILOT_CMD}; no install command is known for house-style; install them for copilot yourself`,
    },
  ]);
  skills.claude.set("grilling", "plugin mattpocock-skills").set("house-style", "~/.claude/skills").set("mattpocock-skills:pr", "plugin mattpocock-skills");
  assert.deepEqual(checkSkillsInstalled(declared, here(skills), ["claude"]), [{ check: "skills claude", status: "ok", message: "has the 3 skills the flows here declare" }]);
});

test("plain check (no --runner) warns on a declared skill the step's agent lacks, with no session opened, and skips a step no agent answers to", async (t) => {
  const f = tmp(t);
  const data = join(f.dir, "data");
  // Claude has every mattpocock skill as a plugin; Copilot has none, and already knows the mattpocock marketplace.
  const live = join(f.home, ".claude", "plugins", "cache", "claude-plugins-official", "mattpocock-skills", "1.3.1");
  for (const name of ["pr", "grilling", "diagnosing-bugs", "to-spec", "to-tickets", "tdd", "code-review"]) skill(join(live, "skills", name));
  fakeCli(f.bin, "claude", { "plugin list --json": [{ id: "mattpocock-skills@claude-plugins-official", enabled: true, installPath: live }], "plugin marketplace list --json": [{ name: "claude-plugins-official" }] });
  fakeCli(f.bin, "copilot", { "plugin list --json": [], "plugin marketplace list --json": [{ name: "mattpocock" }] });
  const nobody: Flow = { ...flowWith(undefined, ["pr"]), id: "nobody", model: { instanceId: "no-such-provider", model: "x" } };
  write(join(data, "flows", "nobody.flow.json"), JSON.stringify(nobody));
  const run = (flow: string) =>
    new Promise<{ code: number; out: string }>((done) =>
      execFile(
        process.execPath,
        [join(new URL("..", import.meta.url).pathname, "src", "cli.ts"), "check", flow],
        { cwd: f.dir, env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, HOME: f.home, AGENTFLOWS_HOME: data, T3CODE_HOME: join(f.dir, "t3") } },
        (err, stdout, stderr) => done({ code: err ? Number(err.code ?? 1) : 0, out: stdout + stderr }),
      ),
    );
  const chain = await run("implement-chain");
  assert.match(chain.out, /^ready +implement-chain/m, chain.out);
  assert.match(
    chain.out,
    /^ {2}warning skill_not_installed at nodes\[\d+\]\.skills: Step "Draft PR text" relies on the pr skill, which copilot does not have installed\. Install it with: copilot plugin install mattpocock-skills@mattpocock The step still runs without it and follows its built-in steps\.$/m,
  );
  assert.doesNotMatch(chain.out, /which claude does not have installed/, "claude has the skills as a plugin");
  assert.doesNotMatch(chain.out, /skill_missing/, "plain check gives no decision-9 note");
  const skipped = await run("nobody");
  assert.doesNotMatch(skipped.out, /skill_not_installed/, skipped.out);
  // A flow that declares no skills runs no plugin CLI at all.
  write(join(data, "flows", "bare.flow.json"), JSON.stringify({ ...flowWith(undefined, undefined), id: "bare" }));
  const before = [calls(f.bin, "claude").length, calls(f.bin, "copilot").length];
  assert.match((await run("bare")).out, / bare v1 \(personal\)/);
  assert.deepEqual([calls(f.bin, "claude").length, calls(f.bin, "copilot").length], before);
});

test("detection reads only the agents that need skills, and lists marketplaces only for an agent that needs an install command", async (t) => {
  const f = tmp(t);
  const live = join(f.home, ".claude", "plugins", "cache", "claude-plugins-official", "mattpocock-skills", "1.3.1");
  nestedPlugin(live);
  fakeCli(f.bin, "claude", { "plugin list --json": [{ id: "mattpocock-skills@claude-plugins-official", enabled: true, installPath: live }], "plugin marketplace list --json": [] });
  fakeCli(f.bin, "copilot", { "plugin list --json": [], "plugin marketplace list --json": [{ name: "mattpocock" }] });
  const flow = { ...flowWith(undefined, ["pr"]), id: "two", nodes: [...flowWith(undefined, ["pr"]).nodes.slice(0, 1), { ...flowWith(undefined, ["pr"]).nodes[0], id: "b", name: "Other", model: { instanceId: "acpRegistry_github_copilot", model: "gpt" } }, end] } as Flow;
  const lib = new Map([["two", flow]]);
  const needs = skillNeeds(["two"], lib, DEFAULT_AGENTS);
  assert.deepEqual([...needs], [["claude", ["pr"]], ["copilot", ["pr"]]]);
  const skills = await detectSkills(DEFAULT_AGENTS, needs, { userHome: f.home, env: { PATH: f.bin } });
  assert.deepEqual(calls(f.bin, "claude"), ["plugin list --json"], "claude has pr, so no install command and no marketplace list");
  assert.deepEqual(calls(f.bin, "copilot"), ["plugin list --json", "plugin marketplace list --json"]);
  assert.equal(skills.command("copilot"), "copilot plugin install mattpocock-skills@mattpocock");
  assert.deepEqual(Object.keys(skills.installed), ["claude", "copilot"], "codex isn't read");
  // The installed copy's manifest is the source list: it lists pr and grilling, so a skill the 1.3.1 table has isn't known.
  assert.deepEqual([...skills.provided].sort(), ["grilling", "pr"]);
  assert.deepEqual(skillNeeds(["one"], new Map([["one", flowWith(undefined, undefined)]]), DEFAULT_AGENTS), new Map());
});

test("the skills mattpocock-skills provides come from Claude's marketplace clone when no copy is installed, else the table", async (t) => {
  const f = tmp(t);
  const none = await detectSkills(DEFAULT_AGENTS, new Map([["codex", ["brand-new"]]]), { userHome: f.home, run: noPlugins });
  assert.equal(none.provided.size, MATTPOCOCK_SKILLS.length);
  assert.equal(none.command("codex"), undefined, "brand-new is not in the table, so no command is built");
  const clone = join(f.home, ".claude", "plugins", "marketplaces", "mattpocock");
  write(join(clone, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "mattpocock-skills", skills: ["./skills/engineering/brand-new"] }));
  skill(join(clone, "skills", "engineering", "brand-new"));
  const cloned = await detectSkills(DEFAULT_AGENTS, new Map([["codex", ["brand-new"]]]), { userHome: f.home, run: noPlugins });
  assert.deepEqual([...cloned.provided], ["brand-new"]);
  assert.equal(cloned.command("codex"), "npx skills@latest add mattpocock/skills -a codex");
  const lib = new Map([["one", { ...flowWith(undefined, ["brand-new"]), model: { instanceId: "codex", model: "m" } }]]);
  assert.match(checkDeclaredSkills("one", lib, DEFAULT_AGENTS, cloned)[0].message, /Install it with: npx skills@latest add mattpocock\/skills -a codex/);
});

test("a step declaring both pr and mattpocock-skills:pr gets one warning for the skill", async (t) => {
  const f = tmp(t);
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const lib = new Map([["one", flowWith(["pr"], ["mattpocock-skills:pr"])]]);
  assert.deepEqual(checkDeclaredSkills("one", lib, DEFAULT_AGENTS, here(skills)).map((w) => [w.path, w.message.match(/the (\S+) skill/)?.[1]]), [["skills", "pr"]]);
});

test("two plugins' skills of the same name are two skills: both warn, while a bare name merges with one of them", async (t) => {
  const f = tmp(t);
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const lib = new Map([["one", flowWith(undefined, ["mattpocock-skills:pr", "acme:pr", "pr"])]]);
  assert.deepEqual(checkDeclaredSkills("one", lib, DEFAULT_AGENTS, here(skills)).map((w) => w.message.match(/the (\S+) skill/)?.[1]), ["mattpocock-skills:pr", "acme:pr"]);
  assert.deepEqual(missingSkills(undefined, ["pr", "mattpocock-skills:pr", "acme:pr"]), ["pr", "acme:pr"]);
  assert.deepEqual(missingSkills(undefined, ["acme:pr", "mattpocock-skills:pr"]), ["acme:pr", "mattpocock-skills:pr"]);
  assert.deepEqual(missingSkills(new Map([["mattpocock-skills:pr", "plugin mattpocock-skills"], ["pr", "plugin mattpocock-skills"]]), ["pr", "acme:pr"]), ["acme:pr"]);
});

test("a declared warning drops only that step's note for that skill: the prompt's other skills and other steps keep theirs", async (t) => {
  const f = tmp(t);
  for (const name of ["pr", "grilling"]) skill(join(f.home, ".copilot", "skills", name));
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const base = flowWith(undefined, ["pr"], "Use the pr skill, then the grilling skill.");
  // The second step's name is the decision-9 note's own wording; nothing reads names back out of messages.
  const other = { ...base.nodes[0], id: "b", name: 'Step names the pr skill', skills: undefined };
  const flow = { ...base, nodes: [base.nodes[0], other, end] } as Flow;
  const issues = checkDeclaredSkills("one", new Map([["one", flow]]), DEFAULT_AGENTS, here(skills));
  assert.deepEqual(issues.map((w) => [w.code, w.path, w.message.match(/" (?:relies on|names) the (\S+) skill/)?.[1]]).sort(), [
    ["skill_missing", "nodes[0].prompt", "grilling"],
    ["skill_missing", "nodes[1].prompt", "grilling"],
    ["skill_missing", "nodes[1].prompt", "pr"],
    ["skill_not_installed", "nodes[0].skills", "pr"],
  ]);
});

test("a subflow reached from two nodes, or shared by two root flows, still warns on each of its steps, once per root", async (t) => {
  const f = tmp(t);
  const skills = await installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const sub = { ...flowWith(undefined, ["pr"]), id: "sub" } as Flow;
  const call = (id: string) => ({ id, kind: "subflow" as const, name: id, flow: "sub", exits: [{ id: "done", name: "Done" }] });
  const root = (id: string) => ({ ...flowWith(undefined, undefined), id, start: ["x"], nodes: [call("x"), call("y"), end], edges: [{ from: "x", exit: "done", to: "y" }, { from: "y", exit: "done", to: "end" }] }) as Flow;
  const lib = new Map([["sub", sub], ["r1", root("r1")], ["r2", root("r2")]]);
  for (const id of ["r1", "r2"])
    assert.deepEqual(checkDeclaredSkills(id, lib, DEFAULT_AGENTS, here(skills)).map((w) => [w.code, w.path]), [["skill_not_installed", "sub: nodes[0].skills"]], id);
  assert.deepEqual([...skillNeeds(["r1", "r2"], lib, DEFAULT_AGENTS)], [["claude", ["pr"]]]);
  assert.deepEqual(declaredSkills(lib.values()), ["pr"], "doctor reads declarations off every flow, not by walking");
});
