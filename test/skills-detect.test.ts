// Declared skills (#45): plugin skills count as installed, the folder fallback when a plugin CLI is missing, and the
// warnings `check --runner` and `doctor` give with the install command. Every test uses a fake HOME and fake CLIs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkSkillsInstalled, type Finding } from "../src/doctor.ts";
import type { Flow } from "../src/model/flow.ts";
import { DEFAULT_AGENTS } from "../src/runner/agents.ts";
import { checkDeclaredSkills, declaredSkills, hasSkill, installCommand, installedSkills, pluginSkillNames, type RunCli } from "../src/skills.ts";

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
/** A fake CLI on PATH that prints a canned answer per `plugin ...` subcommand and fails on anything else. */
function fakeCli(bin: string, name: string, answers: Record<string, unknown>) {
  const cases = Object.entries(answers).map(([args, out]) => `  "${args}") /bin/cat <<'JSON'\n${JSON.stringify(out)}\nJSON\n  ;;`);
  write(join(bin, name), `#!/bin/sh\ncase "$*" in\n${cases.join("\n")}\n  *) exit 2 ;;\nesac\n`);
  chmodSync(join(bin, name), 0o755);
}
/** A plugin laid out like mattpocock-skills 1.3.1: skills nested a level down, listed in the manifest; `misc/` isn't listed. */
function nestedPlugin(root: string) {
  write(join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "mattpocock-skills", skills: ["./skills/engineering/pr", "./skills/productivity/grilling"] }));
  skill(join(root, "skills", "engineering", "pr"));
  skill(join(root, "skills", "productivity", "grilling"));
  skill(join(root, "skills", "misc", "unlisted"));
}

test("Claude's enabled plugin skills count as installed, as plugin:skill and skill, honoring the manifest's nested paths", (t) => {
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
  const skills = installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } });
  assert.deepEqual([...skills.claude.keys()].sort(), ["grilling", "mattpocock-skills:grilling", "mattpocock-skills:pr", "pr"]);
  assert.equal(skills.claude.get("pr"), "plugin mattpocock-skills");
  assert.ok(hasSkill(skills.claude, "pr") && hasSkill(skills.claude, "mattpocock-skills:pr"));
  assert.ok(!hasSkill(skills.claude, "other:pr"), "a declared plugin:skill matches only that plugin");
  assert.ok(!hasSkill(skills.claude, "unlisted") && !hasSkill(skills.claude, "secret"), "unlisted and disabled plugin skills don't count");
  assert.deepEqual([...skills.copilot.keys()], [], "the Claude plugin is not Copilot's");
});

test("Copilot's enabled plugin skills count as installed, read from installed-plugins/<marketplace>/<plugin>", (t) => {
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
  const skills = installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } });
  assert.deepEqual([...skills.copilot.keys()].sort(), ["mattpocock-skills:pr", "pr"]);
});

test("with no plugin CLI on PATH, detection falls back to the plugin folders", (t) => {
  const f = tmp(t);
  const plugins = join(f.home, ".claude", "plugins");
  const live = join(plugins, "cache", "claude-plugins-official", "mattpocock-skills", "1.3.1");
  nestedPlugin(live);
  const off = join(plugins, "cache", "mattpocock", "mattpocock-skills", "1.2.3");
  skill(join(off, "skills", "old-only"));
  write(join(plugins, "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "mattpocock-skills@claude-plugins-official": [{ installPath: live }], "mattpocock-skills@mattpocock": [{ installPath: off }] } }));
  write(join(f.home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: { "mattpocock-skills@claude-plugins-official": true, "mattpocock-skills@mattpocock": false } }));
  skill(join(f.home, ".copilot", "installed-plugins", "mattpocock", "mattpocock-skills", "skills", "tdd"));
  const skills = installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } });
  assert.deepEqual([...skills.claude.keys()].sort(), ["grilling", "mattpocock-skills:grilling", "mattpocock-skills:pr", "pr"], "settings.json disables the old install");
  assert.deepEqual([...skills.copilot.keys()].sort(), ["mattpocock-skills:tdd", "tdd"]);
  // With no installed_plugins.json either, the newest cached version of each enabled plugin counts.
  rmSync(join(plugins, "installed_plugins.json"));
  assert.ok(installedSkills(DEFAULT_AGENTS, { userHome: f.home, env: { PATH: f.bin } }).claude.has("mattpocock-skills:pr"));
});

test("a plugin's skills: the manifest's paths plus skills/<name>, and a root SKILL.md when it has no skills folder", (t) => {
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

test("install commands: the marketplace add only when the CLI doesn't know it; other agents get npx, printed", (t) => {
  const f = tmp(t);
  fakeCli(f.bin, "claude", { "plugin marketplace list --json": [{ name: "claude-plugins-official" }] });
  fakeCli(f.bin, "copilot", { "plugin marketplace list --json": [{ name: "awesome-copilot", isDefault: true }] });
  const env = { PATH: f.bin };
  assert.equal(installCommand("claude", DEFAULT_AGENTS.claude, { env }), CLAUDE_CMD);
  assert.equal(installCommand("copilot", DEFAULT_AGENTS.copilot, { env }), COPILOT_CMD);
  assert.equal(installCommand("codex", DEFAULT_AGENTS.codex, { env }), "npx skills@latest add mattpocock/skills -a codex");
  assert.equal(installCommand("claude", DEFAULT_AGENTS.claude, { env: { PATH: join(f.dir, "none") } }), `claude plugin marketplace add anthropics/claude-plugins-official && ${CLAUDE_CMD}`);
  // An agents.json entry that starts Claude's adapter under another id still uses Claude's CLI.
  assert.match(installCommand("work", { command: ["/opt/bin/claude-agent-acp"] }, { env }), /^claude plugin install/);
});

const end = { id: "end", kind: "end" as const, name: "End" };
const flowWith = (skills: string[] | undefined, nodeSkills: string[] | undefined, prompt = "Do it."): Flow => ({
  format: "agentflows/v1", id: "one", name: "One", version: 1, inputs: [], start: ["a"],
  model: { instanceId: "claudeAgent", model: "opus" },
  ...(skills ? { skills } : {}),
  nodes: [{ id: "a", kind: "agent", name: "Draft", prompt, exits: [{ id: "done", name: "Done" }], ...(nodeSkills ? { skills: nodeSkills } : {}) }, end],
  edges: [{ from: "a", exit: "done", to: "end" }],
});
const noPlugins: RunCli = () => undefined;

test("check warns on each declared skill the step's agent lacks, naming the skill, the agent and the install command", (t) => {
  const f = tmp(t);
  const lib = new Map([["one", flowWith(["grilling"], ["pr", "house-style"])]]);
  const skills = installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const warnings = checkDeclaredSkills("one", lib, DEFAULT_AGENTS, skills, () => CLAUDE_CMD);
  assert.deepEqual(warnings.map((w) => [w.code, w.path]), [["skill_not_installed", "skills"], ["skill_not_installed", "nodes[0].skills"], ["skill_not_installed", "nodes[0].skills"]]);
  assert.equal(
    warnings[1].message,
    `Step "Draft" relies on the pr skill, which claude does not have installed. Install it with: ${CLAUDE_CMD} The step still runs without it and follows its built-in steps.`,
  );
  assert.match(warnings[2].message, /house-style skill, .* agentflows knows no install command for it\. The step still runs without it/);
  // Installed as a plugin skill, the declared bare name is met.
  skills.claude.set("mattpocock-skills:pr", "plugin mattpocock-skills").set("pr", "plugin mattpocock-skills");
  assert.deepEqual(checkDeclaredSkills("one", lib, DEFAULT_AGENTS, skills, () => CLAUDE_CMD).map((w) => w.message.match(/the (\S+) skill/)?.[1]), ["grilling", "house-style"]);
  // --agent moves every step onto that agent.
  assert.match(checkDeclaredSkills("one", lib, DEFAULT_AGENTS, skills, (id) => `install for ${id}`, { agent: "copilot" })[0].message, /which copilot does not .* install for copilot/);
});

test("a step whose prompt names a declared skill gets one warning, not the decision-9 note as well", (t) => {
  const f = tmp(t);
  skill(join(f.home, ".copilot", "skills", "pr"));
  const skills = installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const undeclared = checkDeclaredSkills("one", new Map([["one", flowWith(undefined, undefined, "Write it with the pr skill.")]]), DEFAULT_AGENTS, skills, () => CLAUDE_CMD);
  assert.deepEqual(undeclared.map((w) => w.code), ["skill_missing"], "the decision-9 note stays for an undeclared skill");
  const declared = checkDeclaredSkills("one", new Map([["one", flowWith(undefined, ["mattpocock-skills:pr"], "Write it with the pr skill.")]]), DEFAULT_AGENTS, skills, () => CLAUDE_CMD);
  assert.deepEqual(declared.map((w) => w.code), ["skill_not_installed"]);
});

test("doctor warns per agent that can start on the declared skills it lacks, with the install command as the fix", (t) => {
  const f = tmp(t);
  skill(join(f.home, ".claude", "skills", "pr"));
  const skills = installedSkills(DEFAULT_AGENTS, { userHome: f.home, run: noPlugins });
  const agents: Finding[] = [
    { check: "agent claude", status: "ok", message: "found" },
    { check: "agent copilot", status: "ok", message: "found" },
    { check: "agent codex", status: "warn", message: "codex-acp is not on PATH" },
  ];
  const declared = declaredSkills([flowWith(["grilling"], ["pr", "house-style"])]);
  assert.deepEqual(declared, ["grilling", "pr", "house-style"]);
  const findings = checkSkillsInstalled({ declared, installed: skills, command: (id) => (id === "claude" ? CLAUDE_CMD : COPILOT_CMD) }, agents);
  assert.deepEqual(findings, [
    {
      check: "skills claude",
      status: "warn",
      message: "claude lacks grilling, house-style, which the flows here declare; steps on claude that rely on them run without them and follow their built-in steps",
      fix: `${CLAUDE_CMD}; no install command is known for house-style; install them for claude yourself`,
    },
    {
      check: "skills copilot",
      status: "warn",
      message: "copilot lacks grilling, pr, house-style, which the flows here declare; steps on copilot that rely on them run without them and follow their built-in steps",
      fix: `${COPILOT_CMD}; no install command is known for house-style; install them for copilot yourself`,
    },
  ]);
  skills.claude.set("grilling", "plugin mattpocock-skills").set("house-style", "~/.claude/skills");
  assert.deepEqual(checkSkillsInstalled({ declared, installed: skills, command: () => CLAUDE_CMD }, agents.slice(0, 1)), [{ check: "skills claude", status: "ok", message: "has the 3 skills the flows here declare" }]);
});

test("plain check (no --runner) warns on a declared skill the step's agent lacks, read from files only, and skips a step no agent answers to", async (t) => {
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
});
