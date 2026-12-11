// "Report a problem" (#337): the scrubber, the report's fields and link, shipped-vs-own flows, and what a runner run's
// record gives the report. Every token and path here is fake, shaped like the real thing.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newToken } from "../src/server/token.ts";
import { assembleFields, buildReport, issueTitle, issueUrl, LOGS_COPIED, LOGS_LEFT_OUT, NO_SCRUB, REPORT_KINDS, scrubNote, scrubText, URL_LIMIT, type ReportFacts, type ScrubContext } from "../src/report.ts";
import { isShipped, LINE_TOO_LONG, logEvents, ownerName, reportFacts, reportInputs, runReportInputs, scrubContext, secretEnvValues, shippedFlowIds, transcriptText } from "../src/report-facts.ts";
import type { RunDetail } from "../src/model/run.ts";
import { runnerRunFolder } from "./report-fixture.ts";

const HOME = "/Users/jane.doe";
const PROJECT = "/Users/jane.doe/code/acme-billing";
const ctx = (over: Partial<ScrubContext> = {}): ScrubContext => ({ ...NO_SCRUB, homes: [HOME], projects: [PROJECT], repos: [{ owner: "acme-corp", name: "acme-billing" }], names: ["acme-billing"], ...over });
const scrub = (text: string, over: Partial<ScrubContext> = {}) => scrubText(text, ctx(over));

test("the home folder becomes ~, in any case, with a trailing slash, JSON-escaped or URL-encoded, but not a longer name", () => {
  const r = scrub(
    [
      "read /Users/jane.doe/.agentflows/config.json",
      "cwd /users/JANE.DOE/Library/Logs",
      '{"path":"\\/Users\\/jane.doe\\/notes.md"}',
      "file=%2FUsers%2Fjane.doe%2Fx.txt",
      "C:\\\\Users\\\\jane.doe is not a mac path",
      "/Users/jane.doe2/other stays",
      "home is /Users/jane.doe.",
    ].join("\n"),
    { homes: [`${HOME}/`] },
  );
  assert.equal(
    r.text,
    ["read ~/.agentflows/config.json", "cwd ~/Library/Logs", '{"path":"~\\/notes.md"}', "file=~%2Fx.txt", "C:\\\\Users\\\\jane.doe is not a mac path", "/Users/jane.doe2/other stays", "home is ~."].join("\n"),
  );
  assert.equal(r.counts.paths, 5);
});

test("a Windows home folder is found in its JSON-escaped spelling too", () => {
  const r = scrubText('{"cwd":"C:\\\\Users\\\\jdoe\\\\proj"} and C:\\Users\\jdoe\\proj', { ...NO_SCRUB, homes: ["C:\\Users\\jdoe"] });
  assert.equal(r.text, '{"cwd":"~\\\\proj"} and ~\\proj');
});

test("the project folder becomes <project> before the home folder that holds it, and its ~ spelling too; a longer name that starts with it stays", () => {
  const r = scrub(`ran in ${PROJECT}/src and ~/code/acme-billing/web, home ${HOME}/x, sibling ${HOME}/code/acme-billing-old`);
  assert.equal(r.text, "ran in <project>/src and <project>/web, home ~/x, sibling ~/code/acme-billing-old");
  assert.equal(r.counts.paths, 4);
  assert.equal(r.counts.names, 0);
});

test("the project's real path is scrubbed too (macOS /var and /private/var)", () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-report-"));
  const c = scrubContext({ run: { run: { input: { project: dir } } } as unknown as RunDetail, home: "/nowhere-home", env: {}, origin: () => null });
  assert.ok(c.projects.includes(realpathSync(dir)));
  assert.equal(scrubText(`at ${realpathSync(dir)}/a and ${dir}/b`, c).text, "at <project>/a and <project>/b");
});

test("owner/repo, PR and issue links naming it, a git@ remote and the bare repo name become <project>", () => {
  const r = scrub(
    [
      "opened https://github.com/acme-corp/acme-billing/pull/412 for review",
      "see https://github.com/Acme-Corp/Acme-Billing/issues/7#issuecomment-1",
      "remote git@github.com:acme-corp/acme-billing.git",
      "gh pr view -R acme-corp/acme-billing",
      "JSON: \"https:\\/\\/github.com\\/acme-corp\\/acme-billing\\/pull\\/3\"",
      "cloned acme-billing into a worktree",
      "acme-corp/acme-billing-tools is another repo",
      "https://github.com/adamTrz/agentflows/issues/1 stays",
    ].join("\n"),
  );
  assert.equal(
    r.text,
    [
      "opened <project> for review",
      "see <project>",
      "remote git@github.com:<project>",
      "gh pr view -R <project>",
      'JSON: "<project>"',
      "cloned <project> into a worktree",
      "acme-corp/acme-billing-tools is another repo",
      "https://github.com/adamTrz/agentflows/issues/1 stays",
    ].join("\n"),
  );
  assert.equal(r.counts.names, 6);
});

test("an Azure origin's project and repo are found too", () => {
  assert.deepEqual(ownerName("https://dev.azure.com/contoso/Payments/_git/payments-api"), { owner: "contoso/Payments/_git", name: "payments-api" });
  assert.deepEqual(ownerName("https://github.com/acme-corp/acme-billing.git"), { owner: "acme-corp", name: "acme-billing" });
  assert.equal(ownerName("https://github.com/"), null);
});

test("each token pattern is blanked", () => {
  const cases: [string, string][] = [
    ["GH_TOKEN ghp_R3aLlyL00kingF4keT0kenAbCdEfGhIj1234 used", "GH_TOKEN <token> used"],
    ["gho_16C7e42F292c6912E7710c838347Ae178B4a and ghs_2bQfakeINSTALLATIONtoken00000000xyz", "<token> and <token>"],
    ["github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyzABCDEFGHIJ", "<token>"],
    ["key sk-ant-api03-Fak3Fak3Fak3Fak3Fak3Fak3-xyzXYZ_09 end", "key <token> end"],
    ["sk-proj-abcdefghijklmnop1234", "<token>"],
    ["Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl", "Authorization: Bearer <token>"],
    ["curl -H 'authorization: token 7a1c9e5b2d8f4a6c'", "curl -H 'authorization: <token>'"],
    ["sha 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "sha <token>"],
    ["commit 3e1f2b8a9c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f landed", "commit <token> landed"],
    ["secret Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MEFCQ0RFRkdISUpL== here", "secret <token> here"],
    ["b64url aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5z_-Q end", "b64url <token> end"],
    ["clone https://x-access-token:s3cr3tValue@github.example.com/o/r", "clone https://<token>@github.example.com/o/r"],
    ["GET /cb?code=abc123&access_token=AbC123xyz456&state=ok", "GET /cb?code=<token>&access_token=<token>&state=ok"],
    ['{"api_key": "prod-9a8b7c6d5e"}', '{"api_key": "<token>"}'],
    ["PASSWORD=hunter2isweak", "PASSWORD=<token>"],
    ["AKIAIOSFODNN7EXAMPLE in env", "<token> in env"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----", "<token>"],
  ];
  for (const [given, want] of cases) assert.equal(scrubText(given, NO_SCRUB).text, want, given);
  assert.equal(scrubText(cases[0][0], NO_SCRUB).counts.tokens, 1);
});

test("ordinary text, ids and paths are kept", () => {
  for (const text of [
    "step two-axis-review-claim-checker-step failed after 3 attempts",
    "run-implement-chain-m4x9k2a started",
    "~/Documents/GitHub/agentflows/web/src/HandoffDialog.tsx line 42",
    "max_tokens: 4096, inputTokens: 1200",
    "550e8400-e29b-41d4-a716-446655440000",
    "the token expired; sign in again",
  ])
    assert.equal(scrubText(text, NO_SCRUB).text, text, text);
});

test("serve's API token is blanked by its exact value, also URL-encoded and inside a link", () => {
  const token = newToken();
  const r = scrubText(`link http://127.0.0.1:4747/#/run/x?token=${token} and raw ${token} and ${encodeURIComponent(token)}`, { ...NO_SCRUB, secrets: [token] });
  assert.ok(!r.text.includes(token));
  assert.equal(r.text, "link http://127.0.0.1:4747/#/run/x?token=<token> and raw <token> and <token>");
  assert.equal(r.counts.tokens, 3);
});

test("secret-looking environment values are blanked by value; other variables are not collected", () => {
  const env = { OPENAI_API_KEY: "plainwordsbutsecret", GH_TOKEN: "gho_short", MY_PAT: "my-pat-value-1", PATH: "/usr/bin:/bin", HOME: "/Users/jane.doe", EDITOR: "vim" };
  const values = secretEnvValues(env);
  assert.deepEqual(values.sort(), ["gho_short", "my-pat-value-1", "plainwordsbutsecret"]);
  assert.equal(scrubText("key=plainwordsbutsecret; pat my-pat-value-1", { ...NO_SCRUB, secrets: values }).text, "key=<token>; pat <token>");
});

test("scrubNote counts what was removed", () => {
  assert.equal(scrubNote({ paths: 3, names: 0, users: 0, inputs: 0, tokens: 1 }), "3 paths, 1 token removed");
  assert.equal(scrubNote({ paths: 0, names: 2, users: 1, inputs: 1, tokens: 0 }), "2 repo or project names, 1 user name, 1 input value removed");
  assert.equal(scrubNote({ paths: 0, names: 0, users: 0, inputs: 0, tokens: 0 }), "Nothing scrubbed");
});

const facts = (over: Partial<NonNullable<ReportFacts["run"]>> = {}, logs: ReportFacts["logs"] = []): ReportFacts => ({
  version: "0.10.0",
  os: "Darwin 25.6.0 arm64, Node v26.3.0",
  run: {
    engine: "runner",
    agents: [{ id: "claude", version: "(claude-agent-acp) 0.31.0" }, { id: "codex", version: null }],
    flow: { id: "implement-chain", version: 12, shipped: true },
    failed: { step: "verify", kind: "step" },
    error: `npm test failed in ${PROJECT}`,
    skills: ["tdd", "mattpocock-skills:pr"],
    ...over,
  },
  logs,
});

test("a run's report: kind first in what, a title from the kind and first line, environment and flow fields", () => {
  const r = buildReport(facts(), ctx(), { kind: "the agent did something wrong", what: `Verify kept failing\nin ${PROJECT}` });
  assert.equal(r.fields.title, "[the agent did something wrong] Verify kept failing");
  assert.equal(r.fields.kind, "the agent did something wrong");
  assert.equal(r.fields.what, "Kind: the agent did something wrong\n\nVerify kept failing\nin <project>");
  assert.equal(r.fields.environment, "agentflows 0.10.0\nOS: Darwin 25.6.0 arm64, Node v26.3.0\nEngine: Flows runner\nAgents: claude (claude-agent-acp) 0.31.0, codex");
  assert.equal(r.fields.flow, "Flow: implement-chain v12 (ships with agentflows)\nFailed step: verify (step)\nError: npm test failed in <project>\nDeclared skills: tdd, mattpocock-skills:pr");
  assert.equal(r.fields.logs, "");
  assert.equal(r.scrubNote, "2 paths removed");
  const url = new URL(r.url);
  assert.equal(url.origin + url.pathname, "https://github.com/adamTrz/agentflows/issues/new");
  assert.equal(url.searchParams.get("template"), "bug-report.yml");
  for (const k of ["title", "kind", "what", "environment", "flow"] as const) assert.equal(url.searchParams.get(k), r.fields[k]);
  assert.equal(url.searchParams.get("logs"), null);
  assert.equal(url.searchParams.get("checked"), null);
});

test("agentflows' own words stay when the project is itself named agentflows; the values are scrubbed", () => {
  const r = buildReport(facts({ error: "agentflows: step failed in /srv/agentflows/web" }), { ...NO_SCRUB, names: ["agentflows"] });
  assert.match(r.fields.flow, /^Flow: implement-chain v12 \(ships with agentflows\)$/m);
  assert.match(r.fields.flow, /^Error: agentflows: step failed in \/srv\/<project>\/web$/m);
  assert.match(r.fields.environment, /^agentflows 0\.10\.0$/m);
});

test("the title is scrubbed and cut short, and says what it is when there is no description", () => {
  const r = buildReport(facts(), ctx(), { what: `${"A very long first line about what went wrong ".repeat(4)} at ${PROJECT}` });
  assert.ok(r.fields.title.startsWith("[agentflows itself misbehaved] A very long"));
  assert.ok(r.fields.title.endsWith("..."));
  assert.ok(!r.fields.title.includes("jane.doe"));
  assert.equal(issueTitle("agentflows itself misbehaved", ""), "[agentflows itself misbehaved] Report a problem");
  assert.equal(issueTitle("", "Only this"), "Only this");
});

test("with no run, the report holds the kind, what happened, the version and the OS only", () => {
  const r = buildReport({ version: "0.10.0", os: "Linux 6.8.0 x64, Node v26.3.0", run: null, logs: [] }, ctx(), { what: "The app header has no menu" });
  assert.deepEqual(r.parts.map((p) => p.id), ["kind", "what", "version", "os"]);
  assert.equal(r.shipped, null);
  assert.deepEqual(r.kinds, [...REPORT_KINDS]);
  assert.equal(r.fields.environment, "agentflows 0.10.0\nOS: Linux 6.8.0 x64, Node v26.3.0");
  assert.equal(r.fields.flow, "");
});

test("an item turned off leaves the link; logs are off by default and on when asked", () => {
  const logs = [{ title: "runner.log", text: "starting\nfailed" }];
  const off = buildReport(facts({}, logs), ctx(), { include: { error: false, agents: false } });
  assert.ok(!off.fields.flow.includes("Error:"));
  assert.ok(!off.fields.environment.includes("Agents:"));
  assert.ok(!new URL(off.url).searchParams.get("flow")!.includes("npm test"));
  assert.equal(off.parts.find((p) => p.id === "logs")!.included, false);
  assert.equal(new URL(off.url).searchParams.get("logs"), null);
  const on = buildReport(facts({}, logs), ctx(), { include: { logs: true } });
  assert.equal(new URL(on.url).searchParams.get("logs"), "--- runner.log ---\nstarting\nfailed");
});

test("the pop-up rebuilds the link from edited text with assembleFields and issueUrl", () => {
  const r = buildReport(facts(), ctx(), { what: "first" });
  const edited = r.parts.map((p) => (p.id === "what" ? { ...p, text: "edited by the person" } : p.id === "skills" ? { ...p, included: false } : p));
  const { url } = issueUrl(assembleFields(edited, r.kind));
  const q = new URL(url).searchParams;
  assert.equal(q.get("what"), "Kind: agentflows itself misbehaved\n\nedited by the person");
  assert.ok(!q.get("flow")!.includes("Declared skills"));
});

test("logs that don't fit leave the link: the logs field says to paste them, the structured fields stay", () => {
  const big = Array.from({ length: 400 }, (_, i) => `line ${i} of a long log ${"with some words in it ".repeat(10)}`).join("\n");
  const r = buildReport(facts({}, [{ title: "runner.log", text: big }]), ctx(), { what: "It broke", include: { logs: true } });
  assert.ok(r.url.length <= URL_LIMIT);
  assert.equal(r.logsLeftOut, true);
  assert.equal(r.cut, false);
  const q = new URL(r.url).searchParams;
  assert.equal(q.get("logs"), LOGS_LEFT_OUT);
  assert.equal(q.get("flow"), r.fields.flow);
  assert.ok(q.get("environment")!.includes("Agents: claude"));
  assert.ok(r.logs.includes("line 399 of a long log"));
});

test("a report too long even without logs is cut to fit, and says so", () => {
  const r = buildReport(facts({ error: "é".repeat(5000) }), ctx(), { what: "x ".repeat(3000) });
  assert.ok(r.url.length <= URL_LIMIT, String(r.url.length));
  assert.equal(r.cut, true);
  assert.match(new URL(r.url).searchParams.get("flow")!, /\[cut: too long for the link\]$/);
  assert.ok(new URL(r.url).searchParams.get("title"));
});

test("a flow is shipped when its id is in the package's flows/ folder and resolves to the built-in layer", () => {
  const ids = shippedFlowIds();
  assert.ok(ids.has("implement-chain") && ids.has("ci-gate"));
  assert.equal(isShipped("implement-chain", ids), true);
  assert.equal(isShipped("implement-chain", ids, "built-in"), true);
  assert.equal(isShipped("implement-chain", ids, "personal"), false, "a personal flow under a shipped id is the person's own");
  assert.equal(isShipped("my-release-train", ids), false);
});

test("an own flow's report doesn't offer the shipped-flow kind, and refuses it", () => {
  const own = facts({ flow: { id: "my-release-train", version: 3, shipped: false } });
  const r = buildReport(own, ctx());
  assert.deepEqual(r.kinds, ["agentflows itself misbehaved", "the agent did something wrong"]);
  assert.match(r.fields.flow, /my-release-train v3 \(not shipped with agentflows\)/);
  assert.throws(() => buildReport(own, ctx(), { kind: "a flow agentflows ships misbehaved" }), /didn't ship with agentflows/);
  assert.deepEqual(buildReport(facts(), ctx(), { kind: "a flow agentflows ships misbehaved" }).kinds, [...REPORT_KINDS]);
});

test("a runner run's facts: agents with versions, the failed step and its error, logs that carry no input or prompt", () => {
  const project = mkdtempSync(join(tmpdir(), "flows-report-project-"));
  const { dir, run, input, prompt } = runnerRunFolder(project);
  const f = reportFacts({ detail: run, engine: "runner", folder: dir, agents: ["claude"] }, { logs: true, version: "0.10.0", os: "test-os" });
  assert.deepEqual(f.run!.agents, [{ id: "claude", version: "(claude-agent-acp) 0.31.0" }]);
  assert.deepEqual(f.run!.failed, { step: "build", kind: "agent" });
  assert.equal(f.run!.error, `agent exited in ${project}/web with code 1`);
  assert.equal(f.run!.flow.shipped, true);
  assert.deepEqual(f.logs.map((l) => l.title), ["end of build's output", "log.jsonl (events)", "runner.log"]);
  const ctx = scrubContext({ run, token: null, env: {}, home: "/nowhere-home", origin: () => "https://github.com/acme-corp/acme-billing" });
  const r = buildReport(f, ctx, { what: "Build failed", include: { logs: true } });
  const everything = JSON.stringify(r) + decodeURIComponent(r.url);
  for (const secret of [input.ticket, prompt, "PROMPT-BODY", "cat .env", project, "ghp_R3aLlyL00king"]) assert.ok(!everything.includes(secret), `"${secret}" leaked into the report`);
  assert.match(r.fields.logs, /\[tool\] Run npm test \(failed\)/);
  assert.match(r.fields.logs, /Working in <project>\/web with <token>/);
  assert.match(r.fields.logs, /step_failed build failed agent exited in <project>\/web/);
});

test("logEvents keeps only when, what, which step and errors; transcriptText drops the prompt and tool inputs", () => {
  const events = logEvents('{"at":"a","event":"run_started","run":{"input":{"x":"IN"}}}\n{"at":"b","event":"step_updated","step":"s","set":{"detail":"PROMPT"}}\nnot json');
  assert.equal(events, "a run_started\nb step_updated s\n(a line that is not JSON)");
  const t = transcriptText('{"kind":"user_message_chunk","content":{"type":"text","text":"PROMPT"}}\n{"kind":"agent_message_chunk","content":{"type":"text","text":"hi"}}\n{"kind":"tool_call","title":"Read","rawInput":{"path":"/secret"}}');
  assert.equal(t, "hi\n[tool] Read");
});

// Fix round 1 (review of 3d4c370): one test per fix.

test("logs are scrubbed whole before lines are cut, so a token or home path at the cut doesn't leak in part", () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-report-cut-"));
  const token = "Zk3pQ9vL2mXr7TnB4wYd8HcA6sJe1UfGq0RpWx5Nb2L";
  writeFileSync(join(dir, "runner.log"), `${"x ".repeat(193)}${token} tail\n${"x ".repeat(196)}${HOME}/code/private-thing\n`);
  const detail = { run: { runId: "r", workflow: "flow-x", version: 1, status: "stopped", detail: null, input: {} }, steps: [] } as unknown as RunDetail;
  const r = buildReport(reportFacts({ detail, engine: "runner", folder: dir }, { logs: true, version: "1", os: "o" }), { ...NO_SCRUB, homes: [HOME], secrets: [token] }, { include: { logs: true } });
  for (const leak of [token.slice(0, 8), "/Users/j", "jane"]) assert.ok(!r.fields.logs.includes(leak), leak);
  assert.match(r.fields.logs, /<token>/);
});

test("a line cut next to an emoji, or edited text with a lone surrogate, still makes a link", () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-report-emoji-"));
  writeFileSync(join(dir, "runner.log"), `${"x".repeat(399)}😀 trailing\n`);
  const detail = { run: { runId: "r", workflow: "flow-x", version: 1, status: "stopped", detail: null, input: {} }, steps: [] } as unknown as RunDetail;
  const r = buildReport(reportFacts({ detail, engine: "runner", folder: dir }, { logs: true, version: "1", os: "o" }), NO_SCRUB, { include: { logs: true } });
  assert.match(r.fields.logs, /x😀 \[cut\]/);
  assert.doesNotThrow(() => buildReport(facts(), NO_SCRUB, { what: `${"x".repeat(76)}😀😀 more` }));
  const { url } = issueUrl({ title: "t", kind: "", what: "lone \uD83D here", environment: "", flow: "", logs: "" });
  assert.equal(new URL(url).searchParams.get("what"), "lone � here");
});

test("hostile 20k-character texts scrub in bounded time", () => {
  const n = 20000;
  const hostile = ["token-".repeat(n / 6), "a".repeat(n), "api_key_".repeat(n / 8), "aB3/".repeat(n / 4), `-----BEGIN PRIVATE KEY-----${"x".repeat(n)}`, `https://${"a:".repeat(n / 2)}`, "Bearer ".repeat(n / 7), "authorization:".repeat(n / 14), `?${"key=a&".repeat(n / 6)}`, `?${"token-".repeat(n / 6)}`, "cookie:".repeat(n / 7), ("my-secret-token-key-".repeat(20) + "\n").repeat(50)];
  const start = performance.now();
  for (const text of hostile) scrubText(text, ctx());
  assert.ok(performance.now() - start < 3000, `took ${Math.round(performance.now() - start)} ms`);
  // What happened and the error are kept to 4000 characters.
  const r = buildReport(facts({ error: "e".repeat(30000) }), NO_SCRUB, { what: "w".repeat(30000) });
  assert.ok(r.parts.find((p) => p.id === "what")!.text.length < 4100);
  assert.ok(r.parts.find((p) => p.id === "error")!.text.length < 4100);
});

test("the logs' titles are scrubbed too", () => {
  const r = buildReport(facts({}, [{ title: `end of ${PROJECT}/deploy's output`, text: "boom" }, { title: "end of acme-billing's output", text: "boom" }]), ctx(), { include: { logs: true } });
  assert.match(r.fields.logs, /^--- end of <project>\/deploy's output ---$/m);
  assert.match(r.fields.logs, /^--- end of <project>'s output ---$/m);
});

test("long random runs after = or : are blanked, and so are long ones with no digit", () => {
  const rnd = "kFit5geU15aBNd9JQ8olnjTpprGaJvabUB7iNe498Os";
  for (const text of [`sid=${rnd}`, `FOO=${rnd}`, `{"x":"${rnd}"}`, `--client=${rnd}`]) assert.ok(!scrubText(text, NO_SCRUB).text.includes(rnd), text);
  const noDigit = "kFitgeUaBNdJQolnjTpprGaJvabUBiNeOsXwYzQrStuV";
  assert.equal(scrubText(`v ${noDigit} w`, NO_SCRUB).text, "v <token> w");
  assert.equal(scrubText("v implementChainBuildStepAttemptsWithRetries w", NO_SCRUB).text, "v implementChainBuildStepAttemptsWithRetries w");
});

test("a nested owner (GitLab groups, Azure org/project) is scrubbed whole", () => {
  const c = (origin: string) => scrubContext({ run: { run: { runId: "r", input: { project: "/Users/jdoe/code/zzzproj" } } } as unknown as RunDetail, home: "/Users/jdoe", user: "", env: {}, origin: () => origin });
  assert.equal(scrubText("see https://gitlab.com/grp/sub/zzzr/-/merge_requests/3 and grp/sub/zzzr", c("https://gitlab.com/grp/sub/zzzr")).text, "see <project> and <project>");
  assert.equal(scrubText("org/proj/_git/zzzrepo and https://dev.azure.com/org/proj/_git/zzzrepo/pullrequest/3", c("https://dev.azure.com/org/proj/_git/zzzrepo")).text, "<project> and <project>");
});

test("a plain-word project name goes only as a path segment; agentflows' own repo name is kept", () => {
  const plain = scrubContext({ run: { run: { runId: "r", input: { project: "/Users/jdoe/code/build" } } } as unknown as RunDetail, home: "/Users/jdoe", user: "", env: {}, origin: () => null });
  assert.equal(scrubText("npm run build failed in /opt/wt/build/web", plain).text, "npm run build failed in /opt/wt/<project>/web");
  const own = scrubContext({ run: { run: { runId: "r", input: { project: "/Users/jdoe/code/agentflows" } } } as unknown as RunDetail, home: "/Users/jdoe", user: "", env: {}, origin: () => "https://github.com/adamTrz/agentflows" });
  assert.deepEqual([own.repos, own.names], [[], []]);
  assert.equal(scrubText("agentflows crashed; see adamTrz/agentflows#12 in /Users/jdoe/code/agentflows/src", own).text, "agentflows crashed; see adamTrz/agentflows#12 in <project>/src");
});

test("exact secrets match in any case; cookies, glpat- tokens, more env names and the OS user name are blanked", () => {
  const token = "Zk3pQ9vL2mXr7TnB4wYd8HcA6sJe1UfG";
  assert.equal(scrubText(`${token.toLowerCase()} ${token.toUpperCase()}`, { ...NO_SCRUB, secrets: [token] }).text, "<token> <token>");
  assert.equal(scrubText("Cookie: session=abc123; theme=dark", NO_SCRUB).text, "Cookie: <token>");
  assert.equal(scrubText("set-cookie: sid=s3cr3t; Path=/; HttpOnly", NO_SCRUB).text, "set-cookie: <token>");
  // Built at run time, so secret scanning doesn't read the fake value as a real token.
  assert.equal(scrubText(`${"glpat"}-${"a1B2c3D4e5"}${"F6g7H8i9J0"} ok`, NO_SCRUB).text, "<token> ok");
  const env = { DATABASE_URL: "postgres://u:pw@db/app", SENTRY_DSN: "https://k@o1.ingest.sentry.io/2", SLACK_WEBHOOK_URL: "https://hooks.slack.com/services/T0/B0/x", OPENAI_KEY: "plainopenaikeyvalue", NODE_ENV: "production" };
  assert.deepEqual(secretEnvValues(env).sort(), [env.DATABASE_URL, env.OPENAI_KEY, env.SENTRY_DSN, env.SLACK_WEBHOOK_URL].sort());
  const c = scrubContext({ home: "/home/jdoe", user: "jdoe", env: {} });
  assert.deepEqual(c.users, ["jdoe"]);
  const r = scrubText("owner jdoe logged in; jdoe2 and xjdoe stay", c);
  assert.equal(r.text, "owner <user> logged in; jdoe2 and xjdoe stay");
  assert.equal(r.counts.users, 1);
});

test("runReportInputs builds a runner run's facts and context from its folder, and passes a T3 run's agents on", () => {
  const project = mkdtempSync(join(tmpdir(), "flows-report-shared-"));
  const { runsDir, run } = runnerRunFolder(project);
  const lib = { get: () => undefined, sourceOf: () => "built-in" as const };
  const runner = runReportInputs({ detail: run, engine: "runner", runsDir, library: () => lib, token: "Zk3pQ9vL2mXr7TnB4wYd8HcA6sJe1UfG", env: {}, origin: () => null });
  assert.deepEqual(runner.facts.logs.map((l) => l.title), ["end of build's output", "log.jsonl (events)", "runner.log"]);
  assert.ok(runner.ctx.secrets.includes("Zk3pQ9vL2mXr7TnB4wYd8HcA6sJe1UfG"));
  const t3 = runReportInputs({ detail: { ...run, run: { ...run.run, runId: "t3-1" }, agents: ["codex"] }, engine: "t3", runsDir, library: () => lib, token: null, env: {}, origin: () => null });
  assert.deepEqual(t3.facts.run!.agents.map((a) => a.id), ["codex", "claude"]);
  assert.deepEqual(t3.facts.logs.map((l) => l.title), ["end of build's output"]);
  const odd = runReportInputs({ detail: { ...run, run: { ...run.run, runId: "../x" } }, engine: "runner", runsDir, library: () => lib, token: null, env: {}, origin: () => null });
  assert.ok(!odd.facts.logs.some((l) => l.title === "runner.log"), "no folder for an id that can't name one");
});

// Fix round 2 (local review on #346): one test per fix.

test("a home or project folder with a space is scrubbed in a file:// link, encodeURI-style, and with + or %20", () => {
  const c: ScrubContext = { ...NO_SCRUB, homes: ["/Users/jane doe"], projects: ["/Users/jane doe/code/Client Payroll"], names: ["Client Payroll"] };
  const r = scrubText(
    ["open file:///Users/jane%20doe/code/Client%20Payroll/report.pdf", "home file:///Users/jane%20doe/Downloads", "q=%2FUsers%2Fjane%20doe%2Fx", "form /Users/jane+doe/notes", `qs ${new URLSearchParams({ p: "/Users/jane doe/x" })}`, `qs2 ${new URLSearchParams({ p: "/Users/jane doe/code/Client Payroll/y" })}`, "cd /Users/jane\\ doe/code/Client\\ Payroll/src && ls /Users/jane\\ doe/Desktop", "repo Client%20Payroll and Client+Payroll and Client Payroll"].join("\n"),
    c,
  );
  assert.equal(r.text, ["open file://<project>/report.pdf", "home file://~/Downloads", "q=~%2Fx", "form ~/notes", "qs p=~%2Fx", "qs2 p=<project>%2Fy", "cd <project>/src && ls ~/Desktop", "repo <project> and <project> and <project>"].join("\n"));
  for (const leak of ["jane", "Payroll"]) assert.ok(!r.text.includes(leak), leak);
});

test("a repo link URL-encoded whole, JSON-escaped inputs and secrets, and a link with an empty user are scrubbed", () => {
  const c = ctx({ inputs: ['the "Q4" ticket\nsecond line'], secrets: ['pa"ss\nword-1234'] });
  const r = scrubText(
    [
      "next=https%3A%2F%2Fgithub.com%2Facme-corp%2Facme-billing%2Fpull%2F9&x=1",
      `{"ticket":${JSON.stringify('the "Q4" ticket\nsecond line')}}`,
      `{"pw":${JSON.stringify('pa"ss\nword-1234')}}`,
      "redis://:s3cretpass@cache.internal:6379/0",
    ].join("\n"),
    c,
  );
  assert.equal(r.text, ["next=<project>&x=1", '{"ticket":"<input>"}', '{"pw":"<token>"}', "redis://<token>@cache.internal:6379/0"].join("\n"));
});

test("the logs are cut before scrubbing only on whole lines: a long last line keeps its secret whole for the scrubber", () => {
  const dir = mkdtempSync(join(tmpdir(), "flows-report-lines-"));
  const token = "Zk3pQ9vL2mXr7TnB4wYd8HcA6sJe1UfGq0RpWx5Nb2L";
  writeFileSync(join(dir, "runner.log"), `${Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n")}\n${"y".repeat(3000)} ${token}\n`);
  const detail = { run: { runId: "r", workflow: "flow-x", version: 1, status: "stopped", detail: null, input: {} }, steps: [] } as unknown as RunDetail;
  const f = reportFacts({ detail, engine: "runner", folder: dir }, { logs: true, version: "1", os: "o" });
  const raw = f.logs.find((l) => l.title === "runner.log")!.text;
  assert.ok(raw.includes(`${"y".repeat(3000)} ${token}`), "the last line is whole");
  assert.ok(!raw.includes("line 100\n") && raw.includes("line 101\n"), "the last 200 lines");
});

test("logs that don't fit say they were copied only when they were", () => {
  const big = Array.from({ length: 60 }, () => "word ".repeat(80)).join("\n");
  const left = buildReport(facts({}, [{ title: "runner.log", text: big }]), NO_SCRUB, { include: { logs: true } });
  assert.equal(new URL(left.url).searchParams.get("logs"), LOGS_LEFT_OUT);
  const copied = buildReport(facts({}, [{ title: "runner.log", text: big }]), NO_SCRUB, { include: { logs: true }, logsCopied: true });
  assert.equal(new URL(copied.url).searchParams.get("logs"), LOGS_COPIED);
});

test("reportInputs gives the general report's facts with no run, and the token still goes", () => {
  const { facts: f, ctx: c } = reportInputs(null, "Zk3pQ9vL2mXr7TnB4wYd8HcA6sJe1UfG");
  assert.equal(f.run, null);
  assert.ok(c.secrets.includes("Zk3pQ9vL2mXr7TnB4wYd8HcA6sJe1UfG"));
});

// Fix round 4: the 256 KB log window never starts inside a line. Secrets are built at run time (push protection).

const WINDOW = 256 * 1024;
const runnerLog = (content: string) => {
  const dir = mkdtempSync(join(tmpdir(), "flows-report-window-"));
  writeFileSync(join(dir, "runner.log"), content);
  const detail = { run: { runId: "r", workflow: "flow-x", version: 1, status: "stopped", detail: null, input: {} }, steps: [] } as unknown as RunDetail;
  const f = reportFacts({ detail, engine: "runner", folder: dir }, { logs: true, version: "1", os: "o" });
  return { raw: f.logs.find((l) => l.title === "runner.log")?.text ?? "", report: buildReport(f, { ...NO_SCRUB, homes: ["/Users/jane.doe"] }, { include: { logs: true } }) };
};
/** A one-line log whose last WINDOW bytes start `inside` characters into `secret` (all ASCII, so bytes are characters). */
const straddling = (secret: string, inside: number, tail = "") => {
  const after = `${secret.slice(inside)}${"z".repeat(WINDOW - (secret.length - inside) - tail.length)}${tail}`;
  return `${"a".repeat(5000)}${secret.slice(0, inside)}${after}`;
};

test("(a) a token across the window's start, with no line break in the window, leaves no fragment", () => {
  const token = ["gh", "p_", "R3aLlyL00kingF4keT0ken", "AbCdEfGhIj1234"].join("");
  const { raw, report } = runnerLog(straddling(token, 4));
  assert.equal(raw, LINE_TOO_LONG);
  const all = JSON.stringify(report);
  for (let i = 0; i + 6 <= token.length; i++) assert.ok(!all.includes(token.slice(i, i + 6)), `fragment ${token.slice(i, i + 6)}`);
  assert.ok(report.fields.logs.includes(LINE_TOO_LONG));
});

test("(b) a home path across the window's start leaves no fragment; a cut line is dropped up to the next break", () => {
  const path = ["/Us", "ers/jane.doe/code/private-thing"].join("");
  const one = runnerLog(straddling(path, 7));
  assert.equal(one.raw, LINE_TOO_LONG);
  for (const leak of ["jane", "private-thing"]) assert.ok(!JSON.stringify(one.report).includes(leak), leak);
  const broken = runnerLog(straddling(path, 7, "\nlast whole line\n"));
  assert.equal(broken.raw, "last whole line\n");
});

test("(c) a normal multi-line log is unchanged by the window", () => {
  const log = Array.from({ length: 30 }, (_, i) => `step ${i} ok`).join("\n") + "\n";
  assert.equal(runnerLog(log).raw, log);
  const big = Array.from({ length: 150 }, (_, i) => `${i} ${"m".repeat(2000)}`).join("\n") + "\n";
  const raw = runnerLog(big).raw;
  assert.ok(raw.endsWith(`149 ${"m".repeat(2000)}\n`));
  assert.ok(raw.split("\n").filter(Boolean).every((l) => /^\d+ m{2000}$/.test(l)), "every kept line is whole");
});

// GitHub's issue forms leave a dropdown at "None" whatever the link says (checked on the live form by option text and by
// index), so the chosen kind has to survive as the first line of `what`, through the overflow cuts too.
test("the kind is the first line of what in the link, and survives logs leaving the link and what being cut", () => {
  const facts: ReportFacts = {
    version: "0.10.0",
    os: "Darwin 25.6.0 arm64, Node v26.3.0",
    run: {
      engine: "runner",
      agents: [{ id: "claude", version: "claude-agent-acp 0.31.0" }],
      flow: { id: "implement-chain", version: 12, shipped: true },
      failed: { step: "build", kind: "agent" },
      error: "agent exited with code 1 after 3 attempts",
      skills: ["tdd", "code-review"],
    },
    logs: [
      { title: "build output", text: Array.from({ length: 50 }, (_, i) => `[build] npm test: suite ${i} failed: expected 200, got 500 at handler (src/api/orders.ts:${40 + i})`).join("\n") },
      { title: "runner.log", text: Array.from({ length: 50 }, (_, i) => `2026-12-11T09:${String(i).padStart(2, "0")}:00Z step build attempt ${1 + (i % 3)} running`).join("\n") },
    ],
  };
  const kind = "a flow agentflows ships misbehaved";
  const what = "Build kept retrying after the tests failed, then the run stopped without naming the step.";
  const fits = buildReport(facts, NO_SCRUB, { kind, what });
  const q = new URL(fits.url).searchParams;
  assert.equal(q.get("what")!.split("\n")[0], `Kind: ${kind}`);
  assert.equal(q.get("what"), `Kind: ${kind}\n\n${what}`);
  assert.equal(q.get("kind"), kind, "the parameter is still sent, though GitHub ignores it");
  assert.ok(q.get("title")!.startsWith(`[${kind}] Build kept retrying`));

  // With the logs ticked the link overflows: the logs leave it, the kind line stays first, and the link stays in bounds.
  const over = buildReport(facts, NO_SCRUB, { kind, what, include: { logs: true } });
  assert.equal(over.logsLeftOut, true);
  assert.ok(over.url.length <= URL_LIMIT, `${over.url.length}`);
  const oq = new URL(over.url).searchParams;
  assert.equal(oq.get("logs"), LOGS_LEFT_OUT);
  assert.ok(oq.get("what")!.startsWith(`Kind: ${kind}\n\n`));

  // A what-happened long enough to be cut keeps its start, so the kind line is never what goes. A Japanese description
  // (about 9 encoded characters a letter) passes the link limit within the 4000 characters serve keeps.
  const long = buildReport(facts, NO_SCRUB, { kind, what: `${what}\n${"注文APIはテストスイートのすべてのリクエストに対して500エラーを返しました。".repeat(60)}` });
  assert.equal(long.cut, true);
  assert.ok(long.url.length <= URL_LIMIT, `${long.url.length}`);
  const lq = new URL(long.url).searchParams;
  assert.ok(lq.get("what")!.startsWith(`Kind: ${kind}\n\n${what}`));
  assert.match(lq.get("what")!, /\[cut: too long for the link\]$/);
});
