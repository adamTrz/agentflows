#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileFlow, FlowIssues, loadLibrary } from "./compiler/compile.ts";
import { checkModels } from "./model/models.ts";
import { checkReadiness, validateFlow } from "./model/validate.ts";
import { answerQuestion } from "./runner/host.ts";
import { runSim, simulate } from "./sim/run.ts";
import { liveT3Home, startServer } from "./server/server.ts";

const root = resolve(import.meta.dirname, "..");
const USAGE = `agentflows <command>

  check [flow]                    structural validation, readiness and T3 models for one or all flows
  compile <flow> [--out file]     print or write the generated T3 workflow file
  sim <flow> [--input k=v ...]    run a flow in the simulator (sims/<flow>.sim.json answers agents)
  answer <run> <step> <choice> [reason]   answer a simulated run's question
  run <run> [--runs dir]          run or resume a run on the Flows runner (the server starts this)
  serve [--port 4747]             editor and run canvas on http://127.0.0.1:<port>
  wait <run> [--port 4747]        block until the run ends, pauses, is stuck or needs you; prints its summary

Environment: T3CODE_HOME (T3 home, default ~/.t3; check reads its caches/), T3CODE_WORKFLOWS (install target), AGENTFLOWS_T3_CLI (e.g. "node /path/bin.mjs"),
AGENTFLOWS_ALLOW_LIVE_T3=1 to allow installing into ~/.t3.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, input: { type: "string", multiple: true }, port: { type: "string" }, "run-id": { type: "string" }, runs: { type: "string" } },
});
const [command, ...rest] = positionals;
const library = () => loadLibrary(join(root, "flows"));

try {
  switch (command) {
    case "check": {
      const lib = library();
      const caches = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "caches");
      let bad = 0;
      for (const flow of lib.values()) {
        if (rest[0] && flow.id !== rest[0]) continue;
        const readiness = checkReadiness(flow, lib);
        // Model checks read the selections, so they need a well-formed flow.
        const models = validateFlow(flow).length ? { errors: [], warnings: [] } : checkModels(flow, caches);
        const issues = [...readiness, ...models.errors];
        bad += issues.length ? 1 : 0;
        console.log(`${issues.length ? "NOT READY" : "ready    "} ${flow.id} v${flow.version}`);
        for (const i of issues) console.log(`  ${i.code} at ${i.path}: ${i.message}`);
        for (const i of models.warnings) console.log(`  warning ${i.code} at ${i.path}: ${i.message}`);
      }
      process.exitCode = bad ? 1 : 0;
      break;
    }
    case "compile": {
      const out = compileFlow(rest[0], library());
      if (values.out) {
        if (liveT3Home(values.out) && process.env.AGENTFLOWS_ALLOW_LIVE_T3 !== "1") throw new Error("Refusing to write into ~/.t3 (set AGENTFLOWS_ALLOW_LIVE_T3=1).");
        writeFileSync(values.out, out.source);
        console.log(`wrote ${values.out} (hash ${out.hash})`);
      } else process.stdout.write(out.source);
      break;
    }
    case "sim": {
      const input = Object.fromEntries((values.input ?? []).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
      const scriptFile = join(root, "sims", `${rest[0]}.sim.json`);
      const script = existsSync(scriptFile) ? JSON.parse(readFileSync(scriptFile, "utf8")) : { agents: {} };
      const runsDir = join(root, ".runs");
      mkdirSync(runsDir, { recursive: true });
      const runId = values["run-id"] ?? `sim-${rest[0]}-${Date.now().toString(36)}`;
      console.log(`run ${runId}: answer questions with  agentflows answer ${runId} <step> <choice>`);
      const detail = await simulate(rest[0], library(), input, script, runsDir, runId);
      console.log(JSON.stringify(detail.run, null, 2));
      break;
    }
    case "run": {
      const detail = await runSim(values.runs ?? join(root, ".runs"), rest[0]);
      console.log(`${detail.run.runId} ${detail.run.status}${detail.run.detail ? `: ${detail.run.detail}` : ""}`);
      break;
    }
    case "answer":
      answerQuestion(join(root, ".runs"), rest[0], rest[1], rest[2], rest[3]);
      break;
    case "serve": {
      const port = Number(values.port ?? 4747);
      startServer({
        root,
        port,
        workflowsDir: process.env.T3CODE_WORKFLOWS ?? null,
        t3Cli: process.env.AGENTFLOWS_T3_CLI ? process.env.AGENTFLOWS_T3_CLI.split(" ") : null,
      });
      console.log(`agentflows on http://127.0.0.1:${port}`);
      break;
    }
    case "wait": {
      const url = `http://127.0.0.1:${values.port ?? 4747}/api/runs`;
      for (;;) {
        const runs: any[] = await (await fetch(url)).json();
        const run = runs.find((r) => r.runId === rest[0]);
        if (!run) throw new Error(`No run ${rest[0]} on ${url}`);
        if (!["running", "waiting"].includes(run.status) || run.stuck || String(run.outcome).startsWith("Needs you")) {
          console.log(JSON.stringify(run, null, 2));
          break;
        }
        await new Promise((r) => setTimeout(r, 5000));
      }
      break;
    }
    default:
      console.log(USAGE);
      process.exitCode = command ? 1 : 0;
  }
} catch (e) {
  if (e instanceof FlowIssues) for (const i of e.issues) console.error(`${e.flowId}: ${i.code} at ${i.path}: ${i.message}`);
  else console.error((e as Error).message);
  process.exitCode = 1;
}
