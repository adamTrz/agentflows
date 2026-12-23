// The "Set up agentflows" skill (#495): every `agentflows <command> --flag` it tells an agent to run exists in the CLI,
// with that flag in the command's own help entry; the files it copies out of the package exist; it keeps the safety
// rules; and the README's paste prompt points at it, with the site's setup block showing the same prompt.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const repo = join(import.meta.dirname, "..");
const skill = readFileSync(join(repo, "skills", "set-up-agentflows", "SKILL.md"), "utf8");
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

/** `agentflows --help`'s entries, by command (`sim save` under `sim save`), each with its usage and description. */
function helpEntries() {
  const help = execFileSync(process.execPath, [join(repo, "src", "cli.ts"), "--help"], { encoding: "utf8" });
  const entries = new Map<string, string>();
  let current = "";
  for (const line of help.split("\n")) {
    const start = line.match(/^ {2}([a-z]+(?: save)?)\b/);
    if (start) {
      current = start[1];
      entries.set(current, "");
    }
    if (current && line.trim()) entries.set(current, `${entries.get(current)}\n${line}`);
    if (!line.trim()) current = "";
  }
  return entries;
}

/** Every `agentflows ...` command line in the skill, from inline code and code blocks, cut at a pipe or comment. */
function skillCommands() {
  const spans = [...skill.matchAll(/```sh\n([\s\S]*?)```/g)].flatMap((m) => m[1].split("\n")).concat([...skill.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]));
  return [...new Set(spans.map((s) => s.split(/\s#|\s\|/)[0].trim()).filter((s) => /^agentflows\s/.test(s)))];
}

test("every agentflows command the skill names exists, with each of its flags in that command's help entry", () => {
  const entries = helpEntries();
  const commands = skillCommands();
  // The steps the skill walks through, so a rename that drops one from the skill fails here too.
  for (const want of ["agentflows --help", "agentflows agents", "agentflows doctor --yes", "agentflows check --runner", "agentflows serve"])
    assert.ok(commands.includes(want), `the skill runs ${want}`);
  assert.ok(commands.some((c) => c.startsWith("agentflows init --yes --tickets ")), "the skill runs init with --yes and --tickets");
  assert.ok(commands.some((c) => c.startsWith("agentflows sim two-axis-review ")), "the skill offers a sim run");
  for (const command of commands) {
    const words = command.split(/\s+/).slice(1);
    if (words[0] === "--help") continue;
    const name = words[0] === "sim" && words[1] === "save" ? "sim save" : words[0];
    const entry = entries.get(name);
    assert.ok(entry, `\`${command}\`: agentflows has no command ${name}`);
    for (const flag of words.filter((w) => w.startsWith("--")).map((w) => w.split("=")[0]))
      assert.ok(entry.includes(`[${flag}`) || entry.includes(` ${flag} `), `\`${command}\`: ${name}'s help entry has no ${flag}`);
  }
});

test("init's tracker kinds in the skill are the ones init takes", () => {
  const kinds = readFileSync(join(repo, "src", "init.ts"), "utf8").match(/const KINDS = \[([^\]]+)\]/)?.[1].match(/"([a-z]+)"/g)?.map((k) => k.slice(1, -1));
  assert.deepEqual(kinds?.toSorted(), ["azure", "github", "none"]);
  for (const kind of kinds ?? []) assert.ok(skill.includes(`\`${kind}\``), `the skill names the ${kind} tracker`);
  assert.ok(skill.includes("`--tickets none`"));
});

test("the files the skill copies out of the package exist and ship", () => {
  for (const path of skill.matchAll(/\$\(npm root -g\)\/agentflows-studio\/([^"`\s]+)/g)) {
    assert.ok(existsSync(join(repo, path[1])), `${path[1]} exists`);
    assert.ok(pkg.files.some((f: string) => path[1] === f || path[1].startsWith(`${f}/`)), `${path[1]} is in package.json's files`);
  }
  assert.match(skill, /npm i -g agentflows-studio@latest/);
  assert.equal(pkg.name, "agentflows-studio");
});

test("the skill keeps the setup's safety rules", () => {
  const rules = skill.match(/## Rules for the whole session\n([\s\S]*?)\n## Steps/)?.[1] ?? "";
  assert.match(rules, /wait for the person's yes/);
  assert.match(rules, /Never push/);
  assert.match(rules, /Never ask for, read, print or export a token/);
  assert.match(rules, /Don't open `\.env` files/);
  assert.match(rules, /Never print the API token/);
  assert.match(rules, /Use only the versions agentflows prints/);
  assert.match(rules, /Don't start a flow run on real agents/);
  assert.match(rules, /Nothing leaves the machine/);
});

test("the README's paste prompt installs the package after a yes, then follows the shipped skill", () => {
  const readme = readFileSync(join(repo, "README.md"), "utf8");
  const prompt = readme.match(/```text\n(Help me set up agentflows[\s\S]*?)```/)?.[1] ?? "";
  assert.ok(prompt, "the README has the paste prompt");
  assert.ok(prompt.trim().split("\n").length <= 4, "it fits in 4 lines");
  assert.match(prompt, /Ask before you install anything/);
  assert.match(prompt, /npm i -g agentflows-studio@latest/);
  const path = prompt.match(/\$\(npm root -g\)\/agentflows-studio\/(\S+?SKILL\.md)/)?.[1];
  assert.equal(path, "skills/set-up-agentflows/SKILL.md");
  assert.match(prompt, /never ask for or read a token/);
});

test("the site's setup block shows the README's paste prompt word for word, and a Copilot one-liner that ships", () => {
  const readme = readFileSync(join(repo, "README.md"), "utf8");
  const prompt = readme.match(/```text\n(Help me set up agentflows[\s\S]*?)\n```/)?.[1];
  const block = readFileSync(join(repo, "docs/.vitepress/theme/SetupBlock.vue"), "utf8");
  const shown = block.match(/const PROMPT = `([\s\S]*?)`;/)?.[1].replaceAll("\\`", "`");
  assert.ok(prompt && shown, "both have the prompt");
  assert.equal(shown, prompt);
  const script = block.match(/\$\(npm root -g\)\/agentflows-studio\/(extensions\/copilot\/install\.sh)/)?.[1];
  assert.ok(script && existsSync(join(repo, script)), "the block's Copilot one-liner runs a script the repo has");
  assert.ok(pkg.files.some((f: string) => script.startsWith(`${f}/`) || script === f), `${script} ships in the package`);
});
