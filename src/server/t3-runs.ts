// Run-source adapter for runs on T3's Workflows engine, read and driven through the `t3` CLI.
import { execFile } from "node:child_process";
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
  /** Where the local log of what a canvas saw goes: `<logDir>/<runId>/log.jsonl`. */
  logDir: string;
};

/** Runs `t3 <args>` through the configured CLI (e.g. ["node", "/path/bin.mjs"]) and resolves with its stdout. */
export const t3Command =
  (cli: string[] | null) =>
  (args: string[]) =>
    new Promise<string>((resolveRun, reject) => {
      if (!cli) return reject(new Error("T3 CLI not configured (set AGENTFLOWS_T3_CLI)"));
      execFile(cli[0], [...cli.slice(1), ...args], { timeout: 30000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) =>
        err ? reject(new Error(`t3 ${args.join(" ")}: ${stderr || err.message}`.slice(0, 2000))) : resolveRun(stdout),
      );
    });

/** The run ids passed to the `t3` CLI: no leading `-`, so an id can't read as an option, and no path characters. */
export const isT3RunId = (runId: string) => /^[A-Za-z0-9_][A-Za-z0-9_.:-]*$/.test(runId);

const checked = (runId: string) => {
  if (!isT3RunId(runId)) throw Object.assign(new Error(`No run "${runId}".`), { status: 404 });
  return runId;
};

export function t3Runs(t3: T3Deps): RunAdapter {
  const json = async (args: string[]) => JSON.parse(await t3.cli(args));
  // `t3 workflow list --json` gives an array, or `{ runs }`; T3 may call a run's id `id`.
  const listRuns = async (): Promise<any[]> => {
    const listed = await json(["workflow", "list", "--json"]);
    return (Array.isArray(listed) ? listed : (listed.runs ?? [])).map((r: any) => ({ ...r, runId: r.runId ?? r.id }));
  };
  const lastSeen = new Map<string, string>();
  return {
    source: "t3",
    poll: { watch: 5000, canvas: 1500 },
    // T3 is asked about any run no other adapter has, when its id is safe to pass to the CLI.
    has: isT3RunId,
    async list() {
      const all = t3.connected() ? await listRuns().catch(() => []) : [];
      const inputs = t3.runInputs();
      return {
        runs: all.filter((r) => String(r.workflow).startsWith("flow-") && !r.parentRunId).map((run) => ({ run, input: inputs.get(run.runId) })),
        // A parent can miss its child's end and wait forever.
        childEnded: new Set(all.filter((c) => c.parentRunId && c.endedAt).map((c) => `${c.parentRunId}/${c.parentStep}`)),
      };
    },
    // Normalizes `t3 workflow show --json` into the canvas shape; questions carry their request.
    async detail(runId) {
      const raw = await json(["workflow", "show", "--json", "--", checked(runId)]);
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
        for (const r of await listRuns()) if (r.parentRunId === runId) children.push({ runId: r.runId, step: r.parentStep });
      }
      return { run: { ...run, input: run.input ?? t3.runInputs().get(runId) ?? null }, steps, children };
    },
    answer: async (runId, step, value) => void (await t3.cli(["workflow", "signal", "--run", checked(runId), "--wait", step, "--", JSON.stringify(value)])),
    cancel: async (runId, reason) => void (await t3.cli(["workflow", "cancel", "--reason", reason, "--", checked(runId)])),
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
