// The run page's "Report a problem" pop-up (#338): which runs offer it, and the link it opens as the person ticks items,
// edits the logs and picks a kind. Nothing is submitted: the tests read the link's contents and length, and the browser's
// clipboard and new tab are stand-ins.
import assert from "node:assert/strict";
import test from "node:test";
import { buildReport, CUT_MARK, LOGS_COPIED, LOGS_LEFT_OUT, NO_SCRUB, REPORT_KINDS, reportText, URL_LIMIT, type ReportFacts } from "../src/report.ts";
import type { RunStatus } from "../src/model/run.ts";
import { browserOf, copyReport, draftOf, draftReport, logsScrubNote, openOnGitHub, runEndActions, settledWhat, settleDraft, cutNotice, openedNote, CHECK_NAMES, PICK_KIND_AGAIN, WHAT_LIMIT, WHAT_CUT_NOTE, type Browser, type ReportDraft } from "../web/src/report-popup.ts";

const facts = (o: { shipped?: boolean; logs?: string } = {}): ReportFacts => ({
  version: "0.10.0",
  os: "macOS 26.1 (arm64)",
  run: {
    engine: "runner",
    agents: [{ id: "claude", version: "0.31.0" }],
    flow: { id: "implement-chain", version: 12, shipped: o.shipped ?? true },
    failed: { step: "build", kind: "agent" },
    error: "the agent's session closed",
    skills: ["tdd"],
  },
  logs: [{ title: "build output", text: o.logs ?? "Tests fail.\nnpm test exited 1" }],
});
const report = (o: Parameters<typeof facts>[0] = {}) => buildReport(facts(o), NO_SCRUB, { what: "The build step stopped" });
const query = (url: string) => new URL(url).searchParams;

/**
 * The browser as the pop-up gets it (browserOf), over a clipboard and window that record what happens, in order: a write
 * is recorded when it starts, so a test sees whether it began before the tab opened.
 */
function browser(o: { copyFails?: boolean; blocked?: boolean; noItem?: boolean } = {}) {
  const seen: string[] = [];
  const copied: string[] = [];
  class Item {
    data: Record<string, Promise<Blob>>;
    constructor(data: Record<string, Promise<Blob>>) {
      this.data = data;
    }
  }
  const clipboard = {
    writeText: async (t: string) => {
      seen.push("writeText");
      if (o.copyFails) throw new Error("denied");
      copied.push(t);
    },
    write: async (items: ClipboardItem[]) => {
      seen.push("write");
      const text = await (await (items[0] as unknown as Item).data["text/plain"]).text(); // a rejected promise writes nothing
      if (o.copyFails) throw new Error("denied");
      copied.push(text);
    },
  };
  const win = {
    open: () => {
      seen.push("open");
      return o.blocked ? null : { opener: {}, location: { set href(url: string) { seen.push(`go:${url}`); } }, close: () => void seen.push("close") };
    },
  };
  const b: Browser = browserOf(clipboard as unknown as Clipboard, win as unknown as Window, o.noItem ? null : (Item as unknown as typeof ClipboardItem));
  return { b, seen, copied };
}
/** A settle as the dialog's: serve answers later (a fetch), with what happened scrubbed. */
const settling = (seen: string[], what: string) => async (d: ReportDraft) => {
  await new Promise((r) => setTimeout(r, 1));
  seen.push("settled");
  return { ...d, what };
};
const longLogs = () => Array.from({ length: 50 }, (_, i) => `line ${i} ${"x".repeat(300)}`).join("\n");
const withLogs = (r: ReturnType<typeof report>) => ({ ...draftOf(r), included: { ...draftOf(r).included, logs: true } });

test("the run header shows Report a problem on running, paused, failed and finished runs, after Edit flow", () => {
  const run = (status: RunStatus) => ({ status, parentRunId: null, input: { project: "/p" } });
  for (const status of ["running", "waiting"] satisfies RunStatus[]) assert.deepEqual(runEndActions(run(status)), ["Edit flow", "Report a problem"], status);
  for (const status of ["paused", "stopped", "completed", "cancelled"] satisfies RunStatus[]) assert.deepEqual(runEndActions(run(status)), ["Run again", "Edit flow", "Report a problem"], status);
  // A subflow's run can't be run again on its own, but can still be reported.
  assert.deepEqual(runEndActions({ ...run("stopped"), parentRunId: "run-parent" }), ["Edit flow", "Report a problem"]);
});

test("unticking an item takes it out of the link, and ticking it again puts it back", () => {
  const r = report();
  const d = draftOf(r);
  assert.match(query(draftReport(r, d).url).get("flow")!, /Failed step: build \(agent\)/);
  const off = { ...d, included: { ...d.included, step: false, agents: false } };
  const flow = query(draftReport(r, off).url).get("flow")!;
  const environment = query(draftReport(r, off).url).get("environment")!;
  assert.doesNotMatch(flow, /Failed step/);
  assert.match(flow, /Error: the agent's session closed/);
  assert.doesNotMatch(environment, /Agents:/);
  assert.match(query(draftReport(r, { ...off, included: { ...off.included, step: true } }).url).get("flow")!, /Failed step: build/);
});

test("the logs are off by default, and once ticked the logs box as edited is what the link carries", () => {
  const r = report({ logs: "Tests fail.\nsecret line the person deletes" });
  // Serve's report (buildReport with logs not asked for, as serve calls it without logs=1) has the logs unticked, with
  // their scrubbed text, so the box can show it once ticked; the pop-up takes serve's tick as it is.
  const served = r.parts.find((p) => p.id === "logs")!;
  assert.equal(served.included, false);
  assert.match(served.text, /secret line the person deletes/);
  assert.equal(buildReport(facts(), NO_SCRUB, { what: "x", include: { logs: false } }).parts.find((p) => p.id === "logs")!.included, false);
  const d = draftOf(r);
  assert.equal(d.included.logs, false);
  assert.equal(query(draftReport(r, d).url).get("logs"), null);
  const on = { ...d, included: { ...d.included, logs: true } };
  assert.match(query(draftReport(r, on).url).get("logs")!, /secret line the person deletes/);
  const edited = { ...on, logs: "--- build output ---\nTests fail." };
  const logs = query(draftReport(r, edited).url).get("logs")!;
  assert.equal(logs, "--- build output ---\nTests fail.");
  assert.ok(!draftReport(r, edited).url.includes("secret"));
  assert.ok(!reportText(draftReport(r, edited)).includes("secret line"));
});

test("the logs box shows serve's scrub count, and the report counts every ticked item's scrub, the logs only while ticked", () => {
  const scrub = { ...NO_SCRUB, homes: ["/Users/jane"], projects: ["/Users/jane/acme-app"] };
  const r = buildReport(facts({ logs: "in /Users/jane/acme-app/web\nghp_R3aLlyL00kingF4keT0kenAbCdEfGhIj1234" }), scrub, { what: "x" });
  assert.equal(logsScrubNote(r), "1 path, 1 token removed");
  const d = draftOf(r);
  assert.equal(draftReport(r, d).scrubNote, "Nothing scrubbed");
  assert.equal(draftReport(r, { ...d, included: { ...d.included, logs: true } }).scrubNote, "1 path, 1 token removed");
  // With the logs unticked, what happened still counts: Copy report never says "Nothing scrubbed" over a scrubbed path.
  const typed = buildReport(facts(), scrub, { what: "It broke in /Users/jane/acme-app/web" });
  assert.equal(draftReport(typed, draftOf(typed)).scrubNote, "1 path removed");
  assert.match(reportText(draftReport(typed, draftOf(typed))), /1 path removed/);
});

test("the kind and what happened go in the link as picked and typed", () => {
  const r = report();
  const d = { ...draftOf(r), kind: REPORT_KINDS[2], what: "It said done but changed the wrong file" };
  const q = query(draftReport(r, d).url);
  assert.equal(q.get("title"), "[the agent did something wrong] It said done but changed the wrong file");
  assert.equal(q.get("what"), "Kind: the agent did something wrong\n\nIt said done but changed the wrong file");
  assert.equal(q.get("template"), "bug-report.yml");
  assert.ok(draftReport(r, d).url.startsWith("https://github.com/adamTrz/agentflows/issues/new?"));
});

test("a flow agentflows didn't ship hides the shipped-flow kind (the pop-up shows the own-flow note); a shipped flow offers all three", () => {
  const own = report({ shipped: false });
  assert.equal(own.shipped, false);
  assert.deepEqual(own.kinds, ["agentflows itself misbehaved", "the agent did something wrong"]);
  const shipped = report({ shipped: true });
  assert.equal(shipped.shipped, true);
  assert.deepEqual(shipped.kinds, [...REPORT_KINDS]);
});

test("Open on GitHub opens the tab first, then loads the link; logs that fit stay in it and nothing is copied", async () => {
  const r = report();
  const { b, seen } = browser();
  const done = await openOnGitHub(r, withLogs(r), b);
  assert.deepEqual(seen, ["open", `go:${done.url}`]);
  assert.equal(done.note, null);
  assert.match(query(done.url).get("logs")!, /Tests fail\./);
});

test("when the logs overflow the link, Open on GitHub copies them (as edited) before the tab opens, says so, and the link's logs field says they were copied", async () => {
  const r = report({ logs: longLogs() });
  const edited = { ...withLogs(r), logs: `${withLogs(r).logs}\nmy note` };
  const { b, seen, copied } = browser();
  const done = await openOnGitHub(r, edited, b);
  // The write starts in the click, before the new tab takes focus (Chrome refuses a write after that).
  assert.deepEqual(seen.slice(0, 2), ["writeText", "open"]);
  assert.deepEqual(copied, [edited.logs.trim()]);
  assert.equal(query(done.url).get("logs"), LOGS_COPIED);
  assert.ok(done.url.length <= URL_LIMIT);
  assert.match(done.note!, /didn't fit in the link, so they're on your clipboard/);
  assert.match(query(done.url).get("flow")!, /Failed step: build/);
  // Copy report always carries the whole logs.
  assert.ok(reportText(draftReport(r, edited)).includes("my note"));
});

test("when the copy fails, the link keeps the left-out wording and the pop-up points at Copy report", async () => {
  const r = report({ logs: longLogs() });
  const done = await openOnGitHub(r, withLogs(r), browser({ copyFails: true }).b);
  assert.equal(query(done.url).get("logs"), LOGS_LEFT_OUT);
  assert.match(done.note!, /couldn't be copied: use Copy report/);
});

test("a blocked tab is reported, and a draft still settling is awaited after the tab opens", async () => {
  const r = report();
  const blocked = await openOnGitHub(r, draftOf(r), browser({ blocked: true }).b);
  assert.equal(blocked.opened, false);
  assert.match(blocked.note!, /blocked the new tab/);
  const { b, seen } = browser();
  const done = await openOnGitHub(r, draftOf(r), b, settling(seen, "Scrubbed words"));
  assert.deepEqual(seen.slice(0, 2), ["open", "settled"]);
  assert.equal(query(done.url).get("title"), "[agentflows itself misbehaved] Scrubbed words");
});

test("while the draft settles, overflowing logs still go to the clipboard before the tab opens, as a promise the settled draft fills", async () => {
  const r = report({ logs: longLogs() });
  for (const noItem of [false, true]) {
    const { b, seen, copied } = browser({ noItem });
    const done = await openOnGitHub(r, withLogs(r), b, settling(seen, "Scrubbed words"));
    // With a ClipboardItem the write starts in the click; without one (no browser that has the clipboard lacks it) it waits.
    if (!noItem) assert.deepEqual(seen.slice(0, 2), ["write", "open"]);
    assert.deepEqual(copied, [draftReport(r, withLogs(r)).logs]);
    assert.equal(query(done.url).get("logs"), LOGS_COPIED);
    assert.equal(query(done.url).get("title"), "[agentflows itself misbehaved] Scrubbed words");
  }
  // Logs that fit once settled are never written: the promise the clipboard got refuses.
  const fits = report();
  const { b, copied } = browser();
  const done = await openOnGitHub(fits, withLogs(fits), b, async (d) => d);
  assert.deepEqual(copied, []);
  assert.equal(done.note, null);
});

test("when the draft can't be made (serve didn't answer), the blank tab is closed, the clipboard is left alone, and the error goes to the pop-up", async () => {
  const r = report({ logs: longLogs() });
  const { b, seen, copied } = browser();
  await assert.rejects(openOnGitHub(r, withLogs(r), b, async () => Promise.reject(new Error("serve is gone"))), /serve is gone/);
  assert.deepEqual(seen.filter((s) => s === "open" || s === "close"), ["open", "close"]);
  assert.deepEqual(copied, []);
});

test("Copy report hands the clipboard a promise of the scrubbed text at once, so it never copies the text the last render drew", async () => {
  const r = report();
  const typed = { ...draftOf(r), what: "Broke in /Users/jane/acme-app" };
  const { b, seen, copied } = browser();
  const note = await copyReport(r, typed, b.copy, settling(seen, "Broke in <project>"));
  assert.equal(note, "Report copied.");
  assert.deepEqual(seen, ["write", "settled"]);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /Broke in <project>/);
  assert.ok(!copied[0].includes("/Users/jane"));
  const refused = await copyReport(r, typed, browser({ copyFails: true }).b.copy);
  assert.equal(refused, "The browser didn't let the page copy the report.");
  await assert.rejects(copyReport(r, typed, b.copy, async () => Promise.reject(new Error("serve is gone"))), /serve is gone/);
});

test("logs that fit before the scrub but not after are still copied, from the promise the clipboard got in the click", async () => {
  const r = report();
  const { b, seen, copied } = browser();
  const done = await openOnGitHub(r, withLogs(r), b, async (x) => ({ ...x, what: "w ".repeat(3000) }));
  assert.deepEqual(seen.slice(0, 2), ["write", "open"]);
  assert.equal(copied.length, 1);
  assert.equal(query(done.url).get("logs"), LOGS_COPIED);
});

test("logs that overflow before the scrub but fit after it stay in the link, and nothing is copied", async () => {
  const r = report();
  const d = { ...withLogs(r), what: "w ".repeat(3000) };
  const { b, copied } = browser();
  const done = await openOnGitHub(r, d, b, async (x) => ({ ...x, what: "short" }));
  assert.deepEqual(copied, []);
  assert.match(query(done.url).get("logs")!, /Tests fail\./);
  assert.equal(done.note, null);
});

test("what happened that serve cut after scrubbing goes back in the box without serve's mark, within maxLength, flagged as cut", () => {
  // Real-looking: the project folder's name, written many times, becomes <project> and pushes the text past the limit.
  const scrub = { ...NO_SCRUB, homes: ["/Users/jane"], projects: ["/Users/jane/acme-app"], names: ["acme-app"] };
  const typed = `${"Broke in acme-app again. ".repeat(160)}`.slice(0, WHAT_LIMIT);
  const r = buildReport(facts(), scrub, { what: typed });
  const part = r.parts.find((p) => p.id === "what")!;
  assert.equal(part.cut, true);
  assert.ok(part.text.endsWith(CUT_MARK));
  const { what, cut } = settledWhat(part);
  assert.equal(cut, true);
  assert.ok(!what.endsWith(CUT_MARK.trim()) && !what.includes("[cut]"));
  assert.ok(what.length <= WHAT_LIMIT);
  assert.ok(!what.includes("acme-app"));
  // Sent as the box holds it: no mark the person didn't write.
  assert.ok(!query(draftReport(r, { ...draftOf(r), what }).url).get("what")!.includes("[cut]"));
  // Text the person wrote ending in " [cut]" is theirs, kept, and not flagged.
  assert.deepEqual(settledWhat(buildReport(facts(), NO_SCRUB, { what: "See the log [cut]" }).parts.find((p) => p.id === "what")!), { what: "See the log [cut]", cut: false });
  // WHAT_LIMIT code points of astral characters pass maxLength's UTF-16 count: kept to it, whole characters, flagged.
  const wide = settledWhat({ text: "😀".repeat(WHAT_LIMIT) });
  assert.equal(wide.what, "😀".repeat(WHAT_LIMIT / 2));
  assert.equal(wide.cut, true);
});

test("the cut notice comes from serve's flag and survives the buttons: Open on GitHub and Copy report keep it, even when the blur scrub already ran", async () => {
  const r = report();
  assert.equal(cutNotice(draftOf(r)), null);
  // Text the person wrote ending in " [cut]", at any length, is no cut: only serve's flag says so.
  assert.equal(cutNotice(settleDraft(draftOf(r), { text: `${"w".repeat(WHAT_LIMIT - 6)} [cut]`, scrubbed: draftOf(r).whatScrubbed ?? r.scrubbed })), null);
  const already = settleDraft(draftOf(r), { text: `${"w".repeat(WHAT_LIMIT)}${CUT_MARK}`, cut: true, scrubbed: r.scrubbed });
  assert.match(cutNotice(already)!, /more than 4000 characters once scrubbed, so its end was cut/);
  // The blur already scrubbed: the settled draft carries the flag, with no scrub request of its own.
  const done = await openOnGitHub(r, already, browser().b);
  assert.equal(openedNote(done), `Opened on GitHub: add any attachments there, then submit. ${cutNotice(already)}`);
  const copied = await copyReport(r, already, browser().b.copy);
  assert.equal(copied, `Report copied. ${cutNotice(already)}`);
  assert.equal(openedNote({ note: null, notice: null }), "Opened on GitHub: add any attachments there, then submit.");
});

test("the pop-up's names line is the one agentflows report prints", () => {
  assert.equal(CHECK_NAMES, "Check for your project or repo name before you submit.");
  assert.equal(PICK_KIND_AGAIN, "Pick the kind again on GitHub; it can't be pre-filled.");
});

test("the pop-up's report counts what scrubbing took out of every item that goes, not only the logs", () => {
  const f = facts();
  const r = buildReport({ ...f, run: { ...f.run!, error: "failed in /Users/jane/acme-app/src/x.ts" } }, { ...NO_SCRUB, homes: ["/Users/jane"], projects: ["/Users/jane/acme-app"] }, { what: "x" });
  const d = draftOf(r);
  assert.equal(draftReport(r, d).scrubNote, "1 path removed");
  assert.match(reportText(draftReport(r, d)), /Scrubbed: 1 path removed\./);
  assert.equal(draftReport(r, { ...d, included: { ...d.included, error: false } }).scrubNote, "Nothing scrubbed");
});

test("the count includes what serve's scrub took out of the text the person typed, counted once, and only while it goes", () => {
  const scrub = { ...NO_SCRUB, homes: ["/Users/jane"], projects: ["/Users/jane/acme-app"] };
  // The pop-up opens on a report with no text of the person's, so its what-happened count is zero.
  const r = buildReport(facts(), scrub, {});
  assert.equal(draftReport(r, draftOf(r)).scrubNote, "Nothing scrubbed");
  // The blur sends the typed text; serve's answer (a POST) carries its count.
  const typed = "Broke in /Users/jane/acme-app/web with ghp_R3aLlyL00kingF4keT0kenAbCdEfGhIj1234";
  const answer = (what: string) => buildReport(facts(), scrub, { what }).parts.find((p) => p.id === "what")!;
  const once = settleDraft({ ...draftOf(r), what: typed }, answer(typed));
  assert.equal(once.what, "Broke in <project>/web with <token>");
  assert.equal(draftReport(r, once).scrubNote, "1 path, 1 token removed");
  assert.match(reportText(draftReport(r, once)), /1 path, 1 token removed/);
  // Undo back to the raw text, or type the same path again, and leave the box: serve counts the whole text, once.
  const undone = settleDraft({ ...once, what: typed }, answer(typed));
  assert.equal(draftReport(r, undone).scrubNote, "1 path, 1 token removed");
  const path = "It broke in /Users/jane/acme-app/web";
  const first = settleDraft({ ...draftOf(r), what: path }, answer(path));
  assert.equal(draftReport(r, first).scrubNote, "1 path removed");
  assert.equal(draftReport(r, settleDraft({ ...first, what: path }, answer(path))).scrubNote, "1 path removed");
  // The logs keep their own count, from serve's logs part, beside it.
  const withLogs = buildReport(facts({ logs: "in /Users/jane/acme-app/x" }), scrub, {});
  const both = settleDraft({ ...draftOf(withLogs), included: { ...draftOf(withLogs).included, logs: true }, what: path }, answer(path));
  assert.equal(draftReport(withLogs, both).scrubNote, "2 paths removed");
  assert.equal(draftReport(r, { ...once, included: { ...once.included, what: false } }).scrubNote, "Nothing scrubbed");
});

test("Copy report tells a draft serve couldn't make from a clipboard that refused the write", async () => {
  const r = report();
  const typed = { ...draftOf(r), what: "Broke in /Users/jane/acme-app" };
  // Serve unreachable: the settle rejects, the write fails with it, and the request's error is what the pop-up shows.
  for (const noItem of [false, true]) {
    const { b, copied } = browser({ noItem });
    await assert.rejects(copyReport(r, typed, b.copy, async () => Promise.reject(new Error("Can't reach serve"))), /Can't reach serve/);
    assert.deepEqual(copied, []);
  }
  // The scrub answers but the clipboard refuses: that is the clipboard's message.
  const refused = await copyReport(r, typed, browser({ copyFails: true }).b.copy, settling([], "Broke in <project>"));
  assert.equal(refused, "The browser didn't let the page copy the report.");
});

test("the cut warning stays with Open on GitHub's and Copy report's own lines, from the draft's whatCut", async () => {
  const r = report();
  const cut = { ...draftOf(r), what: "w".repeat(WHAT_LIMIT), whatCut: true };
  assert.equal(cutNotice(draftOf(r)), null);
  assert.equal(cutNotice(cut), WHAT_CUT_NOTE);
  // The blur already scrubbed and cut: the buttons' lines keep the warning instead of replacing it.
  const done = await openOnGitHub(r, cut, browser().b);
  assert.equal(done.notice, WHAT_CUT_NOTE);
  assert.equal(openedNote(done), `Opened on GitHub: add any attachments there, then submit. ${WHAT_CUT_NOTE}`);
  assert.equal(await copyReport(r, cut, browser().b.copy), `Report copied. ${WHAT_CUT_NOTE}`);
  // Cut by the click's own scrub: the settled draft carries the flag.
  const settled = await openOnGitHub(r, draftOf(r), browser().b, async (d) => ({ ...d, what: "w", whatCut: true }));
  assert.equal(openedNote(settled), `Opened on GitHub: add any attachments there, then submit. ${WHAT_CUT_NOTE}`);
  assert.equal(await copyReport(r, draftOf(r), browser().b.copy, async (d) => ({ ...d, whatCut: true })), `Report copied. ${WHAT_CUT_NOTE}`);
  // An edit clears the flag, and with it the warning; a blocked tab keeps both lines.
  assert.equal(openedNote(await openOnGitHub(r, { ...cut, whatCut: false }, browser().b)), "Opened on GitHub: add any attachments there, then submit.");
  const blocked = await openOnGitHub(r, cut, browser({ blocked: true }).b);
  assert.match(openedNote(blocked), new RegExp(`blocked the new tab.*${WHAT_CUT_NOTE.slice(0, 30)}`));
});
