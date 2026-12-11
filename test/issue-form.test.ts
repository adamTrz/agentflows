// .github/ISSUE_TEMPLATE/bug-report.yml: the "Report a problem" form. Its field ids are the contract the report
// builder pre-fills by (SPEC.md 7.2), so these checks pin them, the labels and the kinds.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const form = readFileSync(new URL("../.github/ISSUE_TEMPLATE/bug-report.yml", import.meta.url), "utf8");
const spec = readFileSync(new URL("../SPEC.md", import.meta.url), "utf8");

const ids = [...form.matchAll(/^ {4}id: (\S+)$/gm)].map((m) => m[1]);

test("the form's field ids are these, in this order, and SPEC.md 7.2 names each", () => {
  assert.deepEqual(ids, ["kind", "what", "environment", "flow", "logs", "checked"]);
  const section = spec.split("### 7.2 ")[1]?.split(/\n##/)[0] ?? "";
  for (const id of ids) assert.match(section, new RegExp("`" + id + "`"), `SPEC.md 7.2 names ${id}`);
});

test("the form adds bug and from-app, and offers the three kinds", () => {
  assert.match(form, /^labels: \[bug, from-app\]$/m);
  const kinds = form.split("id: kind")[1].split("validations:")[0];
  assert.deepEqual(
    [...kinds.matchAll(/^ {8}- (.+)$/gm)].map((m) => m[1]),
    ["agentflows itself misbehaved", "a flow agentflows ships misbehaved", "the agent did something wrong"],
  );
});

test("what happened and the privacy checkbox are required; blank issues stay on", () => {
  assert.match(form.split("id: what")[1].split("- type:")[0], /required: true/);
  assert.match(form.split("id: checked")[1], /I checked this report for private information \(paths, repo names, tokens\)\.\n {10}required: true/);
  const config = new URL("../.github/ISSUE_TEMPLATE/config.yml", import.meta.url);
  if (existsSync(config)) assert.doesNotMatch(readFileSync(config, "utf8"), /blank_issues_enabled:\s*false/);
});
