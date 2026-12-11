// "Report a problem" (#338): the run page's pop-up, as plain logic so tests can drive it. Serve builds the scrubbed report
// (POST /api/runs/<id>/report); the pop-up keeps the person's choices (kind, what happened, items ticked, the logs as
// edited) as a draft and rebuilds the link from it with the same builder the CLI uses (src/report.ts, SPEC.md 7.2).
import { isActiveRun, type RunDetail } from "../../src/model/run.ts";
import { addCounts, assembleFields, CHECK_NAMES, CUT_MARK, issueUrl, PICK_KIND_AGAIN, reportText, scrubNote, TEXT_LIMIT, type Report, type ReportPart, type ScrubCounts, type ReportItem, type ReportKind } from "../../src/report.ts";

/**
 * The pop-up's state: what the person picked, typed and ticked. `logs` is the logs box as edited. `whatCut` says serve cut
 * what happened after scrubbing it (a name became <project> and pushed it past WHAT_LIMIT); an edit clears it.
 * `whatScrubbed` is what serve's latest scrub of the person's text took out.
 */
export type ReportDraft = { kind: ReportKind; what: string; included: Partial<Record<ReportItem, boolean>>; logs: string; whatCut?: boolean; whatScrubbed?: ScrubCounts };

type HeaderRun = Pick<RunDetail["run"], "status" | "parentRunId" | "input">;
/** A finished top-level run with its inputs can be started again with them. */
export const canRerun = (run: HeaderRun) => !run.parentRunId && !!run.input && !isActiveRun(run.status);
/**
 * The run page header's last buttons, in order. Report a problem is on every run, whatever its status: "it said done
 * but did the wrong thing" is a real report.
 */
export const runEndActions = (run: HeaderRun) => [...(canRerun(run) ? (["Run again"] as const) : []), "Edit flow", "Report a problem"] as const;
export type RunEndAction = ReturnType<typeof runEndActions>[number];

/** Serve's report route: a run's (#338), or with no run the general one (#339), which holds the kind, what happened, version and OS only. */
export const reportPath = (runId: string | null) => (runId ? `/api/runs/${encodeURIComponent(runId)}/report` : "/api/report");

/**
 * The what-happened box holds at most this many characters: serve keeps that many after scrubbing and cuts the rest, and
 * the scrubbed text replaces the box's, so a longer text would lose its end there.
 */
export const WHAT_LIMIT = TEXT_LIMIT;
export const WHAT_CUT_NOTE = `What happened came to more than ${WHAT_LIMIT} characters once scrubbed, so its end was cut. Shorten it if the end matters.`;

/**
 * What happened as serve scrubbed it, for the box: serve's cut mark taken off (it is serve's, not the person's words, so it
 * isn't sent as theirs) and kept to the box's maxLength (WHAT_LIMIT UTF-16 units, which a scrubbed text of WHAT_LIMIT code
 * points can pass). `cut` says its end is gone, from serve's flag or from that fit.
 */
export function settledWhat(part: Pick<ReportPart, "text" | "cut">): { what: string; cut: boolean } {
  const text = part.cut && part.text.endsWith(CUT_MARK) ? part.text.slice(0, -CUT_MARK.length) : part.text;
  let what = "";
  for (const c of text) {
    if (what.length + c.length > WHAT_LIMIT) break;
    what += c;
  }
  return { what, cut: !!part.cut || what.length < text.length };
}

/**
 * The draft once serve has scrubbed what happened: the text for the box (settledWhat), whether its end was cut, and what
 * this scrub took out, so the report's count includes the person's own text. Serve counts the whole text it was sent, so
 * its latest count replaces the last one: the same path typed again, or an undo back to it, is counted once. The logs'
 * count is separate (serve's, on the logs part).
 */
export function settleDraft(d: ReportDraft, part: Pick<ReportPart, "text" | "cut" | "scrubbed">): ReportDraft {
  const { what, cut } = settledWhat(part);
  return { ...d, what, whatCut: cut, whatScrubbed: part.scrubbed };
}

/** The own-flow note, shown instead of the shipped-flow kind for a flow agentflows didn't ship. */
export const OWN_FLOW_NOTE = "This flow is yours. Report it only if agentflows itself misbehaved (the runner, the app, a crash). Problems in the flow's prompts or your project's setup are yours to fix.";
export const SEND_WARNING = "Check what you send for private information. You are responsible for what you send.";
export const NOTHING_SENT = "Nothing is sent until you submit on GitHub.";
export { CHECK_NAMES, PICK_KIND_AGAIN };
export const LOGS_PRIVATE = "Logs may still hold private text, so they're off unless you tick them.";
export const LOGS_PARAPHRASE = "Logs can paraphrase or quote your prompts, inputs and files in words of their own, which scrubbing can't catch; read them before you include them.";

/** The draft a fresh report starts from: its kind, what happened, each item as serve ticked it (logs off), the logs as scrubbed. */
export function draftOf(r: Report): ReportDraft {
  const text = (id: ReportItem) => r.parts.find((p) => p.id === id)?.text ?? "";
  return { kind: r.kind, what: text("what"), included: Object.fromEntries(r.parts.map((p) => [p.id, p.included])), logs: text("logs") };
}

/** The report's parts as the draft has them: the kind and what happened as picked and typed, the logs as edited, each item ticked or not. */
export function draftParts(r: Report, d: ReportDraft) {
  const text = (p: Report["parts"][number]) => (p.id === "kind" ? d.kind : p.id === "what" ? d.what : p.id === "logs" ? d.logs : p.text);
  // What happened counts what serve's scrubs of the person's text took out, not the empty text the report opened with.
  const scrubbed = (p: Report["parts"][number]) => (p.id === "what" && d.whatScrubbed ? d.whatScrubbed : p.scrubbed);
  return r.parts.map((p) => ({ ...p, text: text(p), included: d.included[p.id] ?? p.included, scrubbed: scrubbed(p) }));
}

/** The report as the draft makes it, link and all, shaped like serve's so the CLI's text form prints it the same way. */
export function draftReport(r: Report, d: ReportDraft, o: { logsCopied?: boolean } = {}): Report {
  const parts = draftParts(r, d);
  const fields = assembleFields(parts, d.kind);
  const linked = issueUrl(fields, o);
  // What scrubbing took out of the items that go, as buildReport counts it. The logs' count is serve's, made once over the
  // logs it sent; it isn't recomputed after edits to the logs box, which can take text out or put text in.
  const scrubbed = addCounts(parts.filter((p) => p.included).map((p) => p.scrubbed));
  return { ...r, parts, kind: d.kind, fields: linked.fields, url: linked.url, logsLeftOut: linked.logsLeftOut, cut: linked.cut, logs: fields.logs, scrubbed, scrubNote: scrubNote(scrubbed) };
}

/** The logs' scrub count, for the line by the logs box: "3 paths, 1 token removed". */
export const logsScrubNote = (r: Report) => scrubNote(r.parts.find((p) => p.id === "logs")?.scrubbed ?? { paths: 0, names: 0, users: 0, inputs: 0, tokens: 0 });

/**
 * What the pop-up needs from the browser: the clipboard and a new tab. `copy` takes the text or a promise of it, and must
 * start its write when called: Chrome refuses a write once the page has lost focus (the new tab takes it), and Safari once
 * the click's activation is spent on an await (a promise goes to it as a ClipboardItem). A promise that rejects writes nothing.
 */
export type Browser = { copy: (text: string | Promise<string>) => Promise<void>; open: () => { go: (url: string) => void; close: () => void } | null };
type ClipboardLike = Pick<Clipboard, "writeText" | "write">;
type ClipboardItemLike = new (items: Record<string, Promise<Blob>>) => ClipboardItem;
/**
 * The browser's clipboard and tabs as the pop-up uses them. A string is written at once, in the click's own task, so it
 * starts before `open` moves focus to the new tab; a promise goes to the clipboard as a ClipboardItem when the browser has
 * one, else is written once it resolves.
 */
export function browserOf(clipboard: ClipboardLike, win: Pick<Window, "open">, Item: ClipboardItemLike | null): Browser {
  return {
    copy: (text) =>
      typeof text === "string"
        ? clipboard.writeText(text)
        : Item
          ? clipboard.write([new Item({ "text/plain": text.then((t) => new Blob([t], { type: "text/plain" })) })])
          : text.then((t) => clipboard.writeText(t)),
    open: () => {
      // A blank tab first, straight from the click, so no pop-up blocker stops it; it loads the link once the draft settles.
      const tab = win.open("about:blank", "_blank");
      if (!tab) return null;
      tab.opener = null;
      return { go: (url) => void (tab.location.href = url), close: () => tab.close() };
    },
  };
}

/** The notice for what happened that serve cut after scrubbing (the draft's whatCut, from serve's flag), or null. */
export const cutNotice = (d: Pick<ReportDraft, "whatCut">) => (d.whatCut ? WHAT_CUT_NOTE : null);
const joinNotes = (...notes: (string | null)[]) => notes.filter(Boolean).join(" ") || null;

/** Settles a draft: what happened is scrubbed by serve when the box loses focus, which the button's click also does. */
export type Settle = (d: ReportDraft) => Promise<ReportDraft>;

const LOGS_ON_CLIPBOARD = "The logs didn't fit in the link, so they're on your clipboard: paste them into the Logs field on GitHub.";
const LOGS_NOT_COPIED = "The logs didn't fit in the link and couldn't be copied: use Copy report and paste them into the Logs field on GitHub.";
/** The logs to copy when they don't fit in the link, else a refusal, so the clipboard is written only for a report that exists and needs it. */
const overflowLogs = (r: Report, d: ReportDraft) => {
  const report = draftReport(r, d);
  return report.logsLeftOut ? Promise.resolve(report.logs) : Promise.reject(new Error("The logs fit in the link."));
};

/**
 * Open on GitHub. When the logs don't fit in the link they go to the clipboard, and the link's logs field says so; a
 * failed copy keeps the "left out" wording and points at Copy report. The copy starts before the new tab opens, while the
 * page still has focus and the click's activation: as text when the draft is settled, else as a promise of the logs that
 * rejects (writing nothing) when the draft can't be made or the logs fit after all. Then the tab opens, still straight from
 * the click (a pop-up blocker allows nothing later), the draft settles, and the tab loads the link. Pass `settle` only when
 * the draft needs it. Returns the link and the line the pop-up shows.
 */
export async function openOnGitHub(r: Report, d: ReportDraft, b: Browser, settle?: Settle): Promise<{ url: string; note: string | null; opened: boolean; notice: string | null }> {
  const settled = settle ? settle(d) : Promise.resolve(d);
  // Settling changes only what happened, so logs left unticked never need the clipboard.
  const logsGo = !!draftParts(r, d).find((p) => p.id === "logs")?.included;
  const now = settle ? null : draftReport(r, d);
  const logs = !logsGo ? null : settle ? settled.then((x) => overflowLogs(r, x)) : now!.logsLeftOut ? now!.logs : null;
  const copying = logs === null ? null : b.copy(logs).then(() => true, () => false);
  const tab = b.open();
  let ready: ReportDraft;
  try {
    ready = await settled;
  } catch (e) {
    tab?.close(); // no blank tab left behind when the draft can't be made
    throw e;
  }
  let report = draftReport(r, ready);
  let note: string | null = null;
  if (report.logsLeftOut) {
    const copied = !!copying && (await copying);
    if (copied) report = draftReport(r, ready, { logsCopied: true });
    note = copied ? LOGS_ON_CLIPBOARD : LOGS_NOT_COPIED;
  }
  if (report.cut) note = `${note ? `${note} ` : ""}Some text was cut to fit the link; Copy report has all of it.`;
  // The cut notice goes with the result, so the button's own line doesn't hide it.
  const notice = cutNotice(ready);
  if (!tab) return { url: report.url, note: `${note ? `${note} ` : ""}The browser blocked the new tab: allow pop-ups for this page, or use Copy report.`, opened: false, notice };
  tab.go(report.url);
  return { url: report.url, note, opened: true, notice };
}

/**
 * Copy report: the whole report as text, logs and all, from the settled draft. The clipboard gets a promise of the text at
 * once, so the write starts inside the click and the text is the scrubbed one.
 */
export async function copyReport(r: Report, d: ReportDraft, copy: Browser["copy"], settle?: Settle): Promise<string> {
  const settled = settle ? settle(d) : Promise.resolve(d);
  // Whether the draft could be made, kept apart from the write: the write gets the same promise, so it fails too when
  // serve can't be reached, and that is the request's error to show, not the clipboard's.
  const unsettled = settled.then(
    () => null,
    (e: unknown) => ({ error: e }),
  );
  try {
    await copy(settle ? settled.then((x) => reportText(draftReport(r, x))) : reportText(draftReport(r, d)));
  } catch {
    const failed = await unsettled;
    if (failed) throw failed.error;
    return "The browser didn't let the page copy the report.";
  }
  return joinNotes("Report copied.", cutNotice(await settled))!;
}

/** The line the pop-up shows after Open on GitHub: what happened to the logs or the tab, else that it opened, then any cut notice. */
export const openedNote = (done: { note: string | null; notice: string | null }) => joinNotes(done.note ?? "Opened on GitHub: add any attachments there, then submit.", done.notice)!;
