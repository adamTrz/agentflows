import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Flow } from "../src/model/flow.ts";
import { checkSkills, DEFAULT_AGENTS, skillsHere } from "../src/runner/agents.ts";

const repo = new URL("..", import.meta.url).pathname;
const shipped = new Map<string, Flow>(
  readdirSync(join(repo, "flows"))
    .filter((f) => f.endsWith(".flow.json"))
    .map((f) => JSON.parse(readFileSync(join(repo, "flows", f), "utf8")) as Flow)
    .map((f) => [f.id, f]),
);

/** A fixture home and project with skill folders: `{ "<folder relative to home or project>": [skill names] }`. */
function fixture(t: test.TestContext, home: Record<string, string[]>, project: Record<string, string[]> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "flows-skills-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const make = (root: string, folders: Record<string, string[]>) => {
    for (const [folder, names] of Object.entries(folders))
      for (const name of names) {
        mkdirSync(join(root, folder, name), { recursive: true });
        writeFileSync(join(root, folder, name, "SKILL.md"), `# ${name}\n`);
      }
  };
  make(join(dir, "home"), home);
  make(join(dir, "project"), project);
  return { home: join(dir, "home"), project: join(dir, "project") };
}

test("the skill note fires on the implement chain's Copilot PR draft step when only Claude has pr-body", (t) => {
  const f = fixture(t, { ".claude/skills": ["pr-body", "grilling"], ".agents/skills": ["grilling", "code-review"] });
  const skills = skillsHere(DEFAULT_AGENTS, f.home, f.project);
  assert.deepEqual([...skills.claude.keys()].sort(), ["grilling", "pr-body"]);
  assert.deepEqual([...skills.copilot.keys()].sort(), ["code-review", "grilling"]);
  const chain = shipped.get("implement-chain")!;
  const draft = chain.nodes.findIndex((n) => n.id === "pr-draft");
  const notes = checkSkills("implement-chain", shipped, DEFAULT_AGENTS, skills);
  assert.deepEqual(
    notes.map((n) => [n.code, n.path]),
    [["skill_missing", `nodes[${draft}].prompt`]],
  );
  assert.match(notes[0].message, /^Step "[^"]+" names the pr-body skill, which claude \(~\/\.claude\/skills\) has but copilot does not \(it reads ~\/\.copilot\/skills, ~\/\.agents\/skills, \.github\/skills, \.agents\/skills, \.claude\/skills\)\. The step still runs\.$/);
});

test("the skill note stays quiet when the step's agent has the skill, when no agent has it, and for a step on another agent", (t) => {
  const both = fixture(t, { ".claude/skills": ["pr-body"], ".copilot/skills": ["pr-body"] });
  assert.deepEqual(checkSkills("implement-chain", shipped, DEFAULT_AGENTS, skillsHere(DEFAULT_AGENTS, both.home, both.project)), []);
  const none = fixture(t, { ".claude/skills": ["review"] });
  assert.deepEqual(checkSkills("implement-chain", shipped, DEFAULT_AGENTS, skillsHere(DEFAULT_AGENTS, none.home, none.project)), [], "\"review\" is an ordinary word in prompts, not a skill they name");
  // Copilot reads a project's .claude/skills, so a project skill counts for it.
  const project = fixture(t, { ".claude/skills": ["pr-body"] }, { ".claude/skills": ["pr-body"] });
  assert.deepEqual(checkSkills("implement-chain", shipped, DEFAULT_AGENTS, skillsHere(DEFAULT_AGENTS, project.home, project.project)), []);
  // Every step on claude: claude has it, so nothing to note.
  const f = fixture(t, { ".claude/skills": ["pr-body"] });
  assert.deepEqual(checkSkills("implement-chain", shipped, DEFAULT_AGENTS, skillsHere(DEFAULT_AGENTS, f.home, f.project), { agent: "claude" }), []);
});

test("the skill note follows a substitution to the agent the step runs on, and names a subflow step by its flow", (t) => {
  const f = fixture(t, { ".agents/skills": ["code-review"] });
  const skills = skillsHere(DEFAULT_AGENTS, f.home, f.project);
  const prompt = "Review it with the code-review skill.";
  const sub: Flow = {
    format: "agentflows/v1", id: "sub", name: "Sub", version: 1, inputs: [], start: ["r"],
    model: { instanceId: "acpRegistry_github_copilot", model: "gpt" },
    nodes: [{ id: "r", kind: "agent", name: "Review", prompt, exits: [{ id: "done", name: "Done" }] }, { id: "end", kind: "end", name: "End" }],
    edges: [{ from: "r", exit: "done", to: "end" }],
  };
  const top: Flow = { ...sub, id: "top", name: "Top", start: ["s"], nodes: [{ id: "s", kind: "subflow", name: "Sub", flow: "sub" }, { id: "end", kind: "end", name: "End" }], edges: [{ from: "s", exit: "end", to: "end" }] };
  const lib = new Map([[top.id, top], [sub.id, sub]]);
  assert.deepEqual(checkSkills("top", lib, DEFAULT_AGENTS, skills), [], "copilot has code-review");
  const mapped = checkSkills("top", lib, DEFAULT_AGENTS, skills, {}, { "acpRegistry_github_copilot/gpt": { agent: "claude" } });
  assert.deepEqual(mapped.map((n) => n.path), ["sub: nodes[0].prompt"]);
  assert.match(mapped[0].message, /names the code-review skill, which copilot \(~\/\.agents\/skills\) has but claude does not/);
});

test("the skill note ignores a template path segment, and a skill folder that is a file counts as empty", (t) => {
  const f = fixture(t, { ".claude/skills": ["build", "pr-body"] });
  mkdirSync(join(f.home, ".copilot"), { recursive: true });
  writeFileSync(join(f.home, ".copilot", "skills"), "not a folder");
  const skills = skillsHere(DEFAULT_AGENTS, f.home, f.project);
  assert.deepEqual([...skills.copilot.keys()], []);
  const step = (prompt: string): Flow => ({
    format: "agentflows/v1", id: "one", name: "One", version: 1, inputs: [], start: ["a"],
    model: { instanceId: "acpRegistry_github_copilot", model: "gpt" },
    nodes: [{ id: "a", kind: "agent", name: "A", prompt, exits: [{ id: "done", name: "Done" }] }, { id: "end", kind: "end", name: "End" }],
    edges: [{ from: "a", exit: "done", to: "end" }],
  });
  const notes = (prompt: string) => checkSkills("one", new Map([["one", step(prompt)]]), DEFAULT_AGENTS, skills).map((n) => n.message.match(/the (\S+) skill/)?.[1]);
  assert.deepEqual(notes("cd {{input.project}}/build && ls, see https://example.com/build and/or ./build"), []);
  assert.deepEqual(notes("Run /build, then follow ~/.claude/skills/pr-body/SKILL.md."), ["build", "pr-body"]);
});
