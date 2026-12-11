// What a run's input says it is about: its ticket and PR, for the runs list and the refusals that name a run.
import type { Flow } from "./model/flow.ts";

// What a run is about at a glance: "ticket 4242", or "local changes" when it names no PR or ticket. The PR shows as its own badge.
export function aboutRun(flow: Flow | undefined, input: Record<string, unknown>) {
  const short = (v: string) => (v.length > 50 ? `${v.slice(0, 47)}...` : v);
  const parts: string[] = [];
  const pr = String(input.pr ?? "").trim();
  if (pr && !prNumber(pr)) parts.push(short(pr));
  for (const key of ["ticket", "workItem"]) {
    const v = String(input[key] ?? "").trim();
    if (v && !ticketId(v)) parts.push(short(v.split("\n")[0]));
  }
  if (!parts.length && !pr && !ticketOf(input) && flow?.inputs.some((i) => i.id === "pr")) parts.push("local changes");
  return parts.join(" · ");
}

const ticketId = (v: string) => /\/edit\/(\d+)/.exec(v)?.[1] ?? /\/issues\/(\d+)/.exec(v)?.[1] ?? /[?&]workitem=(\d+)/i.exec(v)?.[1] ?? /^(?:AB)?#?(\d+)$/.exec(v)?.[1] ?? null;

export type Tracker = { kind: "none" | "azure" | "github"; url: string };
export type ProjectDefaults = { tickets: Tracker; code: { url: string } };

// A bare ticket number links through the project's ticket tracker.
export function ticketOf(input: Record<string, unknown>, tracker?: Tracker) {
  const v = String(input.ticket ?? input.workItem ?? "").trim();
  const id = ticketId(v);
  if (!id) return null;
  if (/^https?:\/\//.test(v)) return { id, url: v };
  const base = tracker?.url.replace(/\/+$/, "");
  const url = !base ? null : tracker!.kind === "azure" ? `${base}/_workitems/edit/${id}` : tracker!.kind === "github" ? `${base}/issues/${id}` : null;
  return { id, url };
}

export const prNumber = (pr: string) => /\/pull(?:request)?\/(\d+)/.exec(pr)?.[1] ?? /^#?(\d+)$/.exec(pr.trim())?.[1] ?? null;
