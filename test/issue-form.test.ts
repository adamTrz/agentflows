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

// #379: a link can pre-fill an issue form's text fields but not a dropdown, so `kind` is a required text input the app's
// link fills; its description names the three kinds for people filing by hand.
test("the form adds bug and from-app, and kind is a required text field that names the three kinds", () => {
  assert.match(form, /^labels: \[bug, from-app\]$/m);
  const kind = form.split("- type:").find((f) => /^ {4}id: kind$/m.test(f)) ?? "";
  assert.match(kind, /^ input\n/, "a text input, which a link can pre-fill");
  assert.match(kind, /required: true/);
  for (const k of ["agentflows itself misbehaved", "a flow agentflows ships misbehaved", "the agent did something wrong"]) assert.ok(kind.includes(k), k);
});

test("what happened and the privacy checkbox are required; blank issues stay on", () => {
  assert.match(form.split("id: what")[1].split("- type:")[0], /required: true/);
  assert.match(form.split("id: checked")[1], /I checked this report for private information \(paths, repo names, tokens\)\.\n {10}required: true/);
  const config = new URL("../.github/ISSUE_TEMPLATE/config.yml", import.meta.url);
  if (existsSync(config)) assert.doesNotMatch(readFileSync(config, "utf8"), /blank_issues_enabled:\s*false/);
});
