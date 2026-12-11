// What a run produced, for the run view, the handoff brief and the runs list.
import { existsSync, statSync } from "node:fs";
import type { Produced } from "../model/run.ts";
import { outputsIn, PRODUCED_LINE } from "../../web/src/outputs.ts";

const stepText = (r: any): string => (typeof r === "string" ? r : (r?.value?.message ?? r?.message ?? ""));

// What a run's agents made: items they list as "Produced: <path or URL>", files they name that changed during the run,
// and PRs T3 linked to their threads. Flows itself never makes any of these.
export function producedIn(steps: { name: string; result: unknown }[], startedAt: string, linked: { step: string; url: string }[] = []) {
  const out = new Map<string, Produced>();
  const since = Date.parse(startedAt) - 1000;
  for (const s of steps) {
    const text = stepText(s.result);
    for (const m of text.matchAll(PRODUCED_LINE)) {
      if (out.has(m[1]) || (m[1].startsWith("/") && !existsSync(m[1]))) continue;
      out.set(m[1], { target: m[1], step: s.name, how: "the agent listed it" });
    }
    for (const path of outputsIn(text)) {
      if (out.has(path)) continue;
      try {
        if (statSync(path).mtimeMs >= since) out.set(path, { target: path, step: s.name, how: "changed during the run" });
      } catch {}
    }
  }
  for (const l of linked) if (!out.has(l.url)) out.set(l.url, { target: l.url, step: l.step, how: "T3 linked it to the agent's thread" });
  return [...out.values()];
}
