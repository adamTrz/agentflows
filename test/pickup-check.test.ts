// scripts/pickup-check.sh, the orchestrator's pickup rule for outsider issues, run against a fake `gh` that serves fixed API answers.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

const script = new URL("../scripts/pickup-check.sh", import.meta.url).pathname;

// `gh api` with --jq is run by the real gh; the fake applies the filter with jq itself.
// The fake serves the timeline as `gh api --paginate` does: one JSON array per page, back to back,
// `perPage` events a page (a failing call when `perPage` is 0).
type Event = { event: string; label: string; actor: string };
const run = (association: string, events: Event[], perPage = 2) => {
  const dir = mkdtempSync(join(tmpdir(), "t3f-pickup-"));
  writeFileSync(join(dir, "issue.json"), JSON.stringify({ number: 9, user: { login: "eve" }, author_association: association }));
  const timeline = [{ event: "commented", actor: { login: "eve" } }, ...events.map((e) => ({ event: e.event, label: { name: e.label }, actor: { login: e.actor } }))];
  const size = perPage || timeline.length;
  const pages = [];
  for (let i = 0; i < timeline.length; i += size) pages.push(JSON.stringify(timeline.slice(i, i + size)));
  writeFileSync(join(dir, "timeline.json"), pages.join("\n"));
  writeFileSync(
    join(dir, "gh"),
    `#!/bin/sh
case "$1 $2 $3" in
  "api repos/o/r/issues/9 --jq") jq -r "$4" "${dir}/issue.json" ;;
  "api --paginate repos/o/r/issues/9/timeline") ${perPage === 0 ? 'echo "fake gh: HTTP 401" >&2; exit 1' : `cat "${dir}/timeline.json"`} ;;
  *) echo "fake gh: unexpected call: $*" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(join(dir, "gh"), 0o755);
  const result = spawnSync(script, ["9", "o/r"], { encoding: "utf8", env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` } });
  return result;
};
const pickup = (association: string, events: Event[], perPage = 2) => {
  const result = run(association, events, perPage);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

const added = (actor: string) => ({ event: "labeled", label: "ready-for-agent", actor });

test("a maintainer's issue is picked up without a label check", () => {
  assert.equal(pickup("COLLABORATOR", []), "pick up: #9 is a maintainer's issue (eve COLLABORATOR)");
});

test("an outsider's issue is picked up once adamTrz adds ready-for-agent", () => {
  assert.equal(pickup("NONE", [added("adamTrz")]), "pick up: #9 is an outsider's issue (eve NONE), and adamTrz added ready-for-agent");
});

test("an outsider's issue is left when someone else or a bot added the label, or no one added it", () => {
  assert.match(pickup("CONTRIBUTOR", [added("teammate")]), /^leave it: .*last ready-for-agent event: labeled by teammate\./);
  assert.match(pickup("NONE", [added("github-actions[bot]")]), /^leave it: .*labeled by github-actions\[bot\]\./);
  assert.match(pickup("NONE", [{ event: "labeled", label: "bug", actor: "adamTrz" }]), /^leave it: .*last ready-for-agent event: none\./);
});

test("only the last ready-for-agent event counts", () => {
  assert.match(pickup("NONE", [added("adamTrz"), { event: "unlabeled", label: "ready-for-agent", actor: "adamTrz" }]), /^leave it: .*unlabeled by adamTrz\./);
  assert.match(pickup("NONE", [added("adamTrz"), { event: "unlabeled", label: "ready-for-agent", actor: "x" }, added("teammate")]), /^leave it: .*labeled by teammate\./);
  assert.match(pickup("NONE", [added("github-actions[bot]"), added("adamTrz")]), /^pick up:/);
});

test("the last event is read across every page of the timeline", () => {
  const removed = { event: "unlabeled", label: "ready-for-agent", actor: "adamTrz" };
  const other = { event: "labeled", label: "bug", actor: "teammate" };
  // 1 comment + 5 events at 2 a page: the approval lands alone on the third page.
  assert.match(pickup("NONE", [added("teammate"), removed, other, other, added("adamTrz")]), /^pick up:/);
  assert.match(pickup("NONE", [added("adamTrz"), other, other, removed, other], 1), /^leave it: .*unlabeled by adamTrz\./);
  assert.match(pickup("NONE", [added("adamTrz")], 1), /^pick up:/);
});

test("a failing timeline read stops the check instead of reading as no label", () => {
  const result = run("NONE", [added("adamTrz")], 0);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
});
