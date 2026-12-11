// The app header's general "Report a problem" entry (#339): reachable from every page of the served app, it opens the
// run page's pop-up with no run, so the report holds the kind, what happened, version and OS only. Nothing is submitted:
// the tests read the link and the report's text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { RunStatus } from "../src/model/run.ts";
import { buildReport, NO_SCRUB, reportText } from "../src/report.ts";
import { copyReport, draftOf, draftReport, reportPath, runEndActions } from "../web/src/report-popup.ts";

const general = () => buildReport({ version: "0.10.0", os: "macOS 26.1 (arm64)", run: null, logs: [] }, NO_SCRUB, {});

test("with no run the pop-up reads the general report route; with a run, the run's", () => {
  assert.equal(reportPath(null), "/api/report");
  assert.equal(reportPath("run-a b"), "/api/runs/run-a%20b/report");
});

test("the general report has the kind, what happened, version and OS only: no run, flow or log fields", () => {
  const r = general();
  assert.deepEqual(r.parts.map((p) => p.id), ["kind", "what", "version", "os"]);
  assert.equal(r.kind, "agentflows itself misbehaved");
  const d = { ...draftOf(r), what: "The flow list doesn't scroll" };
  const now = draftReport(r, d);
  const q = new URL(now.url).searchParams;
  assert.equal(q.get("flow"), null);
  assert.equal(q.get("logs"), null);
  assert.equal(q.get("environment"), "agentflows 0.10.0\nOS: macOS 26.1 (arm64)");
  assert.equal(q.get("title"), "[agentflows itself misbehaved] The flow list doesn't scroll");
  assert.equal(q.get("what"), "Kind: agentflows itself misbehaved\n\nThe flow list doesn't scroll");
  const text = reportText(now);
  assert.doesNotMatch(text, /## Flow|## Logs|Engine:|Agents:|Failed step/);
});

test("Copy report works for the general report too", async () => {
  const r = general();
  const copied: string[] = [];
  assert.equal(await copyReport(r, { ...draftOf(r), what: "Install failed" }, (t) => Promise.resolve(t).then((x) => void copied.push(x))), "Report copied.");
  assert.match(copied[0], /^Title: \[agentflows itself misbehaved\] Install failed/);
  assert.match(copied[0], /## Environment\nagentflows 0\.10\.0\nOS: macOS 26\.1 \(arm64\)/);
});

// The pages have no shared shell to hang the entry on, so this reads the page components' source: each must render it.
test("every page of the served app offers Report a problem: flow list, usage, editor, a missing flow and a run", () => {
  const app = readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
  const body = (fn: string) => {
    const start = app.indexOf(`\nfunction ${fn}(`);
    assert.ok(start >= 0, fn);
    const next = app.indexOf("\nfunction ", start + 1);
    return app.slice(start, next < 0 ? undefined : next);
  };
  // The routes App renders, so a new page fails here until it is listed with its entry.
  const routed = [...app.matchAll(/route\.view === "\w+"[^<]*<(\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(routed)].sort(), ["Editor", "Home", "NoFlow", "RunView", "UsageView"]);
  assert.match(body("TopBar"), /<ReportEntry \/>\s*<\/header>/);
  for (const page of ["Home", "UsageView"]) assert.match(body(page), /<TopBar /, page);
  assert.match(body("Editor"), /<ReportEntry \/>\s*<\/header>/);
  assert.match(body("NoFlow"), /<ReportEntry \/>/);
  // A run's page: the run's own entry in its header once loaded (#338), the general one while it loads.
  assert.match(body("RunView"), /Loading run…[\s\S]*<ReportEntry \/>/);
  // Once loaded, the run's own: runEndActions lists it on any run, the header draws that list, and its click opens the run's pop-up.
  for (const status of ["running", "paused", "stopped", "completed"] satisfies RunStatus[]) assert.ok(runEndActions({ status, parentRunId: null, input: {} }).includes("Report a problem"), status);
  assert.match(body("RunView"), /runEndActions\(detail\.run\)\.map\(\(a\) => \(\s*<button key=\{a\} className="ghost" onClick=\{endActionClicks\[a\]\}>/);
  assert.match(body("RunView"), /endActionClicks: Record<RunEndAction, \(\) => void> = \{[^\n]*"Report a problem": \(\) => setReporting\(true\)/);
  assert.match(body("RunView"), /\{reporting && <ReportDialog runId=\{runId\} /);
});
