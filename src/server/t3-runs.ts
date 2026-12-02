// Run-source adapter for runs on T3's Workflows engine, read and driven through the `t3` CLI.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { RunDetail } from "../model/run.ts";
import type { RunAdapter } from "./run-source.ts";

export type T3Deps = {
  /** Runs `t3 <args>` and resolves with its stdout. */
  cli: (args: string[]) => Promise<string>;
  /** Whether the CLI answered at start; the run list skips T3 when it did not. */
  connected: () => boolean;
  /** Each T3 run's input, which the CLI does not report. */
  runInputs: () => Map<string, Record<string, unknown>>;
  /** PRs T3 linked to the steps' agent threads. */
  linkedPrs: (steps: { name: string; threadId?: string | null }[]) => { step: string; url: string }[];
  /** Where the local log of what a canvas saw goes: `<logDir>/<runId>/log.jsonl`. */
  logDir: string;
};

export function t3Runs(t3: T3Deps): RunAdapter {
  const json = async (args: string[]) => JSON.parse(await t3.cli(args));
  const lastSeen = new Map<string, string>();
  return {
    source: "t3",
    poll: { watch: 5000, canvas: 1500 },
    // T3 is asked about any run no other adapter has.
    has: () => true,
    async list() {
      const listed = t3.connected() ? JSON.parse(await t3.cli(["workflow", "list", "--json"]).catch(() => "[]")) : [];
      const all: any[] = Array.isArray(listed) ? listed : (listed.runs ?? []);
      const inputs = t3.runInputs();
      return {
        runs: all.filter((r) => String(r.workflow).startsWith("flow-") && !r.parentRunId).map((run) => ({ run, input: inputs.get(run.runId ?? run.id) })),
        // A parent can miss its child's end and wait forever.
        childEnded: new Set(all.filter((c) => c.parentRunId && c.endedAt).map((c) => `${c.parentRunId}/${c.parentStep}`)),
      };
    },
    // Normalizes `t3 workflow show --json` into the canvas shape; questions carry their request.
    async detail(runId) {
      const raw = await json(["workflow", "show", runId, "--json"]);
      const run = raw.run ?? raw;
      const steps = (raw.steps ?? []).map((s: any) => ({ ...s, request: s.request ?? s.question?.request }));
      // `show` leaves out what an open ask asked; `questions` has it.
      const questions = steps.some((s: any) => s.kind === "ask" && s.status === "running" && !s.request)
        ? (await json(["workflow", "questions", "--json"])).filter((q: any) => q.runId === runId)
        : [];
      for (const q of [...(raw.questions ?? []), ...questions]) {
        const step = steps.find((s: any) => s.name === q.name);
        if (step && !step.request) step.request = q.request;
      }
      // T3 sends choices as plain values plus `choiceDetails` for the described ones; the canvas wants one list.
      for (const step of steps) {
        const r = step.request;
        if (r?.choiceDetails) r.choices = r.choices.map((c: any) => r.choiceDetails.find((d: any) => d.value === c) ?? { value: c });
      }
      const children = steps.filter((s: any) => s.childRunId).map((s: any) => ({ runId: s.childRunId, step: s.name }));
      for (const ref of raw.references ?? []) if (ref.runId && ref.step) children.push({ runId: ref.runId, step: ref.step });
      // An invoke journals "<step>/start"; its child run is only findable through the run list.
      if (!children.length && steps.some((s: any) => s.name.endsWith("/start"))) {
        const listed = await json(["workflow", "list", "--json"]);
        for (const r of Array.isArray(listed) ? listed : []) if (r.parentRunId === runId) children.push({ runId: r.runId ?? r.id, step: r.parentStep });
      }
      return { run: { ...run, input: run.input ?? t3.runInputs().get(runId) ?? null }, steps, children, linked: t3.linkedPrs(steps) };
    },
    answer: async (runId, step, value) => void (await t3.cli(["workflow", "signal", JSON.stringify(value), "--run", runId, "--wait", step])),
    cancel: async (runId, reason) => void (await t3.cli(["workflow", "cancel", runId, "--reason", reason])),
    // T3 keeps its own journal; this adds a local log of what the canvas saw change, for the run record.
    shown(detail: RunDetail) {
      const key = detail.run.runId;
      const sig = JSON.stringify([detail.run.status, detail.steps.map((s) => [s.name, s.status])]);
      if (lastSeen.get(key) === sig) return;
      lastSeen.set(key, sig);
      mkdirSync(join(t3.logDir, key), { recursive: true });
      appendFileSync(join(t3.logDir, key, "log.jsonl"), JSON.stringify({ at: new Date().toISOString(), status: detail.run.status, steps: detail.steps.map((s) => ({ name: s.name, status: s.status })) }) + "\n");
    },
  };
}
