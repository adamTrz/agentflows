// Offering to install declared skills (#45): a no runs nothing and is recorded, a yes runs exactly the shown commands,
// unattended runs and records nothing, a declined agent isn't asked again, and the Copilot auto-update edit happens only
// on a yes and keeps the other keys. Fake `claude`/`copilot` on PATH log their argv; HOME and the data folder are temp dirs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { checkSkillsInstalled } from "../src/doctor.ts";
import { openHome } from "../src/home.ts";
import { DEFAULT_AGENTS } from "../src/runner/agents.ts";
import { copilotSettingsFile, offerCopilotAutoUpdate, offerSkillInstalls, recordDecline, type OfferInput } from "../src/skills-install.ts";
import { installPlan, MATTPOCOCK_SKILLS, shellLine, type InstallPlan, type SkillsHere } from "../src/skills.ts";

const repo = new URL("..", import.meta.url).pathname;

async function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "flows-skills-install-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  const log = join(dir, "argv.log");
  mkdirSync(bin);
  mkdirSync(join(dir, "home"));
  // Each fake CLI logs its argv, knows no marketplace, has no plugins, and succeeds.
  for (const name of ["claude", "copilot"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\ncase "$*" in\n  *"list --json") echo "[]" ;;\nesac\nexit 0\n`);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(bin, "claude-agent-acp"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(bin, "claude-agent-acp"), 0o755);
  const env = { PATH: `${bin}:/usr/bin:/bin` };
  const home = openHome(join(dir, "data"));
  const lines: string[] = [];
  const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
  /** The calls that change something: everything but the plugin and marketplace lists detection reads. */
  const installs = () => calls().filter((c) => !c.endsWith("list --json"));
  // The plans detectSkills would build: the fake CLIs know no marketplace, so each Claude and Copilot plan adds one first.
  const plans: Record<string, InstallPlan> = {};
  for (const id of ["claude", "copilot", "codex"]) plans[id] = await installPlan(id, DEFAULT_AGENTS[id], { env });
  const here = (installed: SkillsHere["installed"] = { claude: new Map(), copilot: new Map(), codex: new Map() }): SkillsHere => ({
    installed,
    provided: new Set(MATTPOCOCK_SKILLS),
    command: (id) => plans[id] && shellLine(plans[id]),
    plan: (id) => plans[id],
  });
  const base = (agents: string[], ask?: OfferInput["ask"]): OfferInput => ({
    home,
    config: DEFAULT_AGENTS,
    agents,
    declared: ["grilling", "pr"],
    here: here(),
    ask,
    log: (line) => lines.push(line),
    userHome: join(dir, "home"),
    env,
  });
  return { dir, bin, env, home, lines, calls, installs, base, here, plans, userHome: join(dir, "home") };
}

const config = (file: string) => JSON.parse(readFileSync(file, "utf8"));

test("a no runs nothing and records the agent in config.json, keeping its other keys", async (t) => {
  const f = await setup(t);
  writeFileSync(f.home.configFile, JSON.stringify({ knownProjects: ["/x"] }));
  const asked: string[] = [];
  const out = await offerSkillInstalls(f.base(["claude"], async (q) => (asked.push(q), "n")));
  assert.deepEqual(out, { claude: "declined" });
  assert.equal(asked.length, 1);
  assert.deepEqual(f.installs(), []);
  assert.deepEqual(config(f.home.configFile), { knownProjects: ["/x"], skills: { declined: ["claude"] } });
  assert.match(f.lines.join("\n"), /won't ask again; remove "claude" from skills\.declined in \S+config\.json to be asked again/);
});

test("a blank answer is the default no", async (t) => {
  const f = await setup(t);
  assert.deepEqual(await offerSkillInstalls(f.base(["claude"], async () => "")), { claude: "declined" });
  assert.deepEqual(f.installs(), []);
});

test("a yes runs exactly the commands shown, in order", async (t) => {
  const f = await setup(t);
  const plan = f.plans.claude;
  const out = await offerSkillInstalls(f.base(["claude"], async () => "y"));
  assert.deepEqual(out, { claude: "installed" });
  assert.deepEqual(f.installs(), plan.steps.map((s) => s.join(" ")));
  assert.deepEqual(plan.steps.map((s) => s.join(" ")), ["claude plugin marketplace add anthropics/claude-plugins-official", "claude plugin install mattpocock-skills@claude-plugins-official --scope user"]);
  for (const step of plan.steps) assert.ok(f.lines.includes(`  ${step.join(" ")}`), `shown: ${step.join(" ")}`);
  assert.equal(existsSync(f.home.configFile), false, "a yes records nothing");
});

test("a failing command stops the rest and says so", async (t) => {
  const f = await setup(t);
  const out = await offerSkillInstalls({ ...f.base(["claude"], async () => "yes"), exec: () => 3 });
  assert.deepEqual(out, { claude: "failed" });
  assert.match(f.lines.join("\n"), /exited with 3, so the commands after it did not run/);
});

test("a command killed by a signal names the signal", async (t) => {
  const f = await setup(t);
  writeFileSync(join(f.bin, "claude"), "#!/bin/sh\nkill -TERM $$\n");
  const out = await offerSkillInstalls(f.base(["claude"], async () => "yes"));
  assert.deepEqual(out, { claude: "failed" });
  assert.match(f.lines.join("\n"), /^claude plugin marketplace add \S+ was killed by SIGTERM, so the commands after it did not run/m);
});

test("a no replaces a skills value in config.json that isn't an object", async (t) => {
  const f = await setup(t);
  writeFileSync(f.home.configFile, JSON.stringify({ skills: "later", other: 1 }));
  recordDecline(f.home, "claude");
  assert.deepEqual(config(f.home.configFile), { skills: { declined: ["claude"] }, other: 1 });
});

test("a command that can't start says so, not that it exited", async (t) => {
  const f = await setup(t);
  rmSync(join(f.bin, "claude"));
  const out = await offerSkillInstalls(f.base(["claude"], async () => "yes"));
  assert.deepEqual(out, { claude: "failed" });
  assert.match(f.lines.join("\n"), /^claude plugin marketplace add \S+ could not be started \(.*ENOENT.*\), so the commands after it did not run/m);
  assert.doesNotMatch(f.lines.join("\n"), /exited with/);
});

test("unattended prints the commands, runs nothing and records nothing", async (t) => {
  const f = await setup(t);
  const out = await offerSkillInstalls(f.base(["claude", "copilot"]));
  assert.deepEqual(out, { claude: "printed", copilot: "printed" });
  assert.deepEqual(f.installs(), []);
  assert.equal(existsSync(f.home.configFile), false);
  const text = f.lines.join("\n");
  assert.match(text, /^ {2}claude plugin install mattpocock-skills@claude-plugins-official --scope user$/m);
  assert.match(text, /^ {2}copilot plugin marketplace add mattpocock\/skills$/m);
  assert.match(text, /^ {2}copilot plugin install mattpocock-skills@mattpocock$/m);
  assert.match(text, /Not asked \(--yes, CI or no terminal\), so nothing was installed/);
});

test("a declined agent isn't asked again, and says how to be asked again", async (t) => {
  const f = await setup(t);
  recordDecline(f.home, "copilot");
  const out = await offerSkillInstalls(f.base(["copilot", "claude"], async (q) => (assert.doesNotMatch(q, /copilot/), "n")));
  assert.deepEqual(out, { copilot: "declined-before", claude: "declined" });
  assert.deepEqual(f.installs(), []);
  assert.match(f.lines.join("\n"), /you declined installing skills for copilot, so init and doctor don't offer it; remove "copilot" from skills.declined/);
  assert.deepEqual(config(f.home.configFile).skills, { declined: ["copilot", "claude"] });
});

test("an agent with no marketplace gets the npx command printed, never run or asked", async (t) => {
  const f = await setup(t);
  const out = await offerSkillInstalls(f.base(["codex"], async () => assert.fail("asked")));
  assert.deepEqual(out, { codex: "printed" });
  assert.ok(f.lines.includes("  npx skills@latest add mattpocock/skills -a codex"));
  assert.equal(existsSync(f.home.configFile), false);
});

test("an agent that has every declared skill, or only skills with no known source, gets no offer", async (t) => {
  const f = await setup(t);
  const input = { ...f.base(["claude"], async () => assert.fail("asked")), here: f.here({ claude: new Map([["grilling", "x"], ["pr", "x"]]) }) };
  assert.deepEqual(await offerSkillInstalls(input), {});
  assert.deepEqual(await offerSkillInstalls({ ...f.base(["claude"], async () => assert.fail("asked")), declared: ["isolated-device"] }), {});
});

test("after a Copilot install, the auto-update edit happens only on a yes and keeps every other key", async (t) => {
  const f = await setup(t);
  const file = copilotSettingsFile(f.userHome, f.env);
  mkdirSync(dirname(file), { recursive: true });
  // What `copilot plugin marketplace add mattpocock/skills` leaves (checked by hand on Copilot 1.0.124), plus a key of the user's.
  const before = { theme: "dark", extraKnownMarketplaces: { other: { source: { source: "github", repo: "a/b" } }, mattpocock: { source: { source: "github", repo: "mattpocock/skills" } } } };
  writeFileSync(file, JSON.stringify(before));

  const answers = ["y", "n"];
  assert.deepEqual(await offerSkillInstalls(f.base(["copilot"], async () => answers.shift()!)), { copilot: "installed" });
  assert.deepEqual(config(file), before, "a no leaves settings.json alone");
  assert.match(f.lines.join("\n"), /sets extraKnownMarketplaces.mattpocock in .*settings\.json to:\n {2}\{"source":\{"source":"github","repo":"mattpocock\/skills"\},"autoUpdate":true\}/);

  const asked: string[] = [];
  assert.equal(await offerCopilotAutoUpdate(file, async (q) => (asked.push(q), "y"), () => {}), true);
  assert.deepEqual(config(file), { ...before, extraKnownMarketplaces: { ...before.extraKnownMarketplaces, mattpocock: { ...before.extraKnownMarketplaces.mattpocock, autoUpdate: true } } });
  assert.equal(await offerCopilotAutoUpdate(file, async () => assert.fail("asked again"), () => {}), false, "already on: not offered");
});

test("a Copilot settings file whose extraKnownMarketplaces isn't an object is left alone", async (t) => {
  const f = await setup(t);
  for (const [i, value] of [["a list"], { mattpocock: "on" }].entries()) {
    const file = join(f.dir, `odd-${i}.json`);
    const text = JSON.stringify({ extraKnownMarketplaces: value, keep: 1 });
    writeFileSync(file, text);
    const lines: string[] = [];
    assert.equal(await offerCopilotAutoUpdate(file, async () => assert.fail("asked"), (l) => lines.push(l)), false);
    assert.equal(readFileSync(file, "utf8"), text);
    assert.match(lines.join("\n"), /can't extend, so it leaves the file alone/);
  }
});

test("a no to the Copilot edit isn't asked again for the next Copilot agent in the same run", async (t) => {
  const f = await setup(t);
  const asked: string[] = [];
  const agents = { ...DEFAULT_AGENTS, copilot2: DEFAULT_AGENTS.copilot };
  const here = { ...f.here({ copilot: new Map(), copilot2: new Map() }), plan: () => f.plans.copilot };
  const out = await offerSkillInstalls({ ...f.base(["copilot", "copilot2"], async (q) => (asked.push(q), q.startsWith("Make this change") ? "n" : "y")), config: agents, here });
  assert.deepEqual(out, { copilot: "installed", copilot2: "installed" });
  assert.equal(asked.filter((q) => q.startsWith("Make this change")).length, 1);
  assert.equal(asked.filter((q) => q.startsWith("Install")).length, 2);
});

test("the Copilot edit creates settings.json when there is none, in COPILOT_HOME when set, and leaves a broken one alone", async (t) => {
  const f = await setup(t);
  const elsewhere = join(f.dir, "copilot-home");
  assert.equal(copilotSettingsFile(f.userHome, { COPILOT_HOME: elsewhere }), join(elsewhere, "settings.json"));
  const file = copilotSettingsFile(f.userHome, {});
  assert.equal(file, join(f.userHome, ".copilot", "settings.json"));
  await offerCopilotAutoUpdate(file, async () => "y", () => {});
  assert.deepEqual(config(file), { extraKnownMarketplaces: { mattpocock: { source: { source: "github", repo: "mattpocock/skills" }, autoUpdate: true } } });
  writeFileSync(file, "{ not json");
  assert.equal(await offerCopilotAutoUpdate(file, async () => assert.fail("asked"), () => {}), false);
  assert.equal(readFileSync(file, "utf8"), "{ not json");
});

test("doctor's warning for a declined agent stays and says how to be asked again", async (t) => {
  const f = await setup(t);
  const [finding] = checkSkillsInstalled(["pr"], f.here({ copilot: new Map() }), ["copilot"], { agents: ["copilot"], configFile: "/data/config.json" });
  assert.equal(finding.status, "warn");
  assert.match(finding.fix!, /copilot plugin install mattpocock-skills@mattpocock; you declined installing skills for copilot, so init and doctor don't offer it; remove "copilot" from skills.declined in \/data\/config.json to be asked again/);
});

const doctorCli = (f: Awaited<ReturnType<typeof setup>>) =>
  new Promise<string>((done) =>
    execFile(
      process.execPath,
      [join(repo, "src", "cli.ts"), "doctor", "--agents", "claude", "--root", f.home.dir],
      { env: { ...f.env, HOME: f.userHome, AGENTFLOWS_WORKTREES: join(f.dir, "worktrees"), CI: "" }, cwd: f.dir },
      (_err, stdout, stderr) => done(stdout + stderr),
    ),
  );

test("doctor says a declined agent was declined once, in its warning, and offers nothing", async (t) => {
  const f = await setup(t);
  recordDecline(f.home, "claude");
  const out = await doctorCli(f);
  assert.equal(out.match(/you declined installing skills for claude/g)?.length, 1);
  assert.doesNotMatch(out, /Not asked/);
  assert.deepEqual(f.installs(), []);
});

test("doctor with no terminal prints the install command and changes nothing", async (t) => {
  const f = await setup(t);
  const out = await doctorCli(f);
  assert.match(out, /skills claude/);
  assert.match(out, /^ {2}claude plugin install mattpocock-skills@claude-plugins-official --scope user$/m);
  assert.match(out, /Not asked \(--yes, CI or no terminal\), so nothing was installed/);
  assert.deepEqual(f.installs(), []);
  assert.equal(existsSync(f.home.configFile) && "skills" in config(f.home.configFile), false);
});

test("install commands get no stdin, so nothing typed ahead reaches them or is lost to the next prompt", async (t) => {
  const f = await setup(t);
  const read = join(f.dir, "stdin.log");
  // This fake claude records whatever it can read from stdin; inherited stdin would hand it the piped text.
  writeFileSync(join(f.bin, "claude"), `#!/bin/sh\necho "claude $*" >> "${join(f.dir, "argv.log")}"\ncat >> "${read}"\nexit 0\n`);
  const script = `import { offerSkillInstalls } from ${JSON.stringify(join(repo, "src", "skills-install.ts"))};
import { openHome } from ${JSON.stringify(join(repo, "src", "home.ts"))};
import { DEFAULT_AGENTS } from ${JSON.stringify(join(repo, "src", "runner", "agents.ts"))};
const plan = ${JSON.stringify(f.plans.claude)};
const out = await offerSkillInstalls({ home: openHome(${JSON.stringify(f.home.dir)}), config: DEFAULT_AGENTS, agents: ["claude"], declared: ["pr"],
  here: { installed: { claude: new Map() }, provided: new Set(["pr"]), command: () => "", plan: () => plan },
  ask: async () => "y", log: () => {}, userHome: ${JSON.stringify(f.userHome)} });
let rest = ""; for await (const c of process.stdin) rest += c;
console.log(JSON.stringify({ out, rest }));`;
  const stdout = await new Promise<string>((done, fail) => {
    const child = execFile(process.execPath, ["--input-type=module", "-e", script], { env: { ...f.env, HOME: f.userHome } }, (err, out) => (err ? fail(err) : done(out)));
    child.stdin!.end("typed ahead\n");
  });
  assert.deepEqual(JSON.parse(stdout), { out: { claude: "installed" }, rest: "typed ahead\n" });
  assert.equal(f.installs().length, f.plans.claude.steps.length);
  assert.equal(existsSync(read) ? readFileSync(read, "utf8") : "", "");
});
