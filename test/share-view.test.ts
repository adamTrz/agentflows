// The editor's Share dialog and the home page's Import dialog (#432): the id they start with and check, and what they
// say about the skills and subflows teammates won't have.
import assert from "node:assert/strict";
import test from "node:test";
import { shareIdHint, shareNotes, sizeOf, skillOffer, suggestCopyId, type SkillShare } from "../web/src/share.ts";

const lib = { sources: { mine: "personal" as const, "mine-team": "project" as const }, invalid: [{ id: "mine-team-2", file: "/x/mine-team-2.flow.json", source: "personal" as const, issues: [] }] };
const share = (over: Partial<SkillShare> = {}): SkillShare => ({ personalOnly: [], nowhere: [], skillFolder: { folder: ".claude/skills", readBy: ["claude", "copilot"] }, ...over });

test("a project copy starts with a free <id>-team id, and the id field says when an id is taken or not an id", () => {
  assert.equal(suggestCopyId("other", lib), "other-team");
  assert.equal(suggestCopyId("mine", lib), "mine-team-3", "loaded and broken files both hold an id");
  assert.equal(shareIdHint("mine", lib), 'A personal flow already uses "mine". Pick another id.');
  assert.match(shareIdHint("", lib)!, /lowercase letters/);
  assert.match(shareIdHint("9lives", lib)!, /starting with a letter/);
  assert.equal(shareIdHint("Fresh One", lib), null, "a typed name is cleaned to an id, as the new-flow form does");
});

test("the skills offer names the personal-only skills and the repo folder; skills found nowhere get the commit hint", () => {
  assert.equal(skillOffer(share()), null);
  const one = skillOffer(share({ personalOnly: [{ skill: "house-style", from: "~/.claude/skills/house-style" }] }));
  assert.deepEqual(one, {
    text: "house-style: only in your personal skill folders, so teammates won't have it. Copy into .claude/skills in the repo (read by claude, copilot), then commit.",
    button: "Copy skill into .claude/skills",
  });
  const two = skillOffer(share({ personalOnly: [{ skill: "a", from: "x" }, { skill: "b", from: "y" }], skillFolder: null }));
  assert.equal(two?.button, "", "no project, no copy button");
  assert.match(two!.text, /Pick a project to copy them into its repo/);
  assert.deepEqual(shareNotes(share({ nowhere: ["gone"] }), ["helper"]), [
    "Subflows only you have, which teammates won't: helper. Copy them to the project too.",
    "gone is declared but in no skill folder here. Flows knows no install source; commit it to the repo's skill folder so the whole team gets it.",
  ]);
});

test("the import's skill files show their sizes", () => {
  assert.deepEqual([sizeOf(8), sizeOf(1023), sizeOf(1536), sizeOf(256 * 1024)], ["8 B", "1023 B", "1.5 KB", "256.0 KB"]);
});
