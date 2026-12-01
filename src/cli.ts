#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileFlow, FlowIssues, loadLibrary } from "./compiler/compile.ts";
import { checkReadiness } from "./model/validate.ts";
import { answerQuestion } from "./runner/runner.ts";
import { simulate } from "./sim/run.ts";
import { liveT3Home, startServer } from "./server/server.ts";

const USAGE = `agentflows <command>

  check [flow]                    structural validation and readiness for one or all flows
  compile <flow> [--out file]     print or write the generated T3 workflow file
  run <flow> [--input k=v ...] [--run-id id]   run a flow in the Flows runner, in this process
                                  (sims/<flow>.sim.json answers agents); an existing run id resumes it
  sim <flow> ...                  same as run
  answer <run> <step> <choice> [reason]   answer a simulated run's question
  serve [--port 4747]             editor and run canvas on http://127.0.0.1:<port>
  wait <run> [--port 4747]        block until the run ends, pauses, is stuck or needs you; prints its summary

Every command takes --root <folder> (default AGENTFLOWS_ROOT, else this repo) for flows/, sims/ and .runs/.

Environment: T3CODE_WORKFLOWS (install target), AGENTFLOWS_T3_CLI (e.g. "node /path/bin.mjs"),
AGENTFLOWS_ALLOW_LIVE_T3=1 to allow installing into ~/.t3.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, input: { type: "string", multiple: true }, port: { type: "string" }, "run-id": { type: "string" }, root: { type: "string" } },
});
const root = resolve(values.root ?? process.env.AGENTFLOWS_ROOT ?? join(import.meta.dirname, ".."));
const [command, ...rest] = positionals;
const library = () => loadLibrary(join(root, "flows"));

try {
  switch (command) {
    case "check": {
      const lib = library();
      let bad = 0;
      for (const flow of lib.values()) {
        if (rest[0] && flow.id !== rest[0]) continue;
        const issues = checkReadiness(flow, lib);
        bad += issues.length ? 1 : 0;
        console.log(`${issues.length ? "NOT READY" : "ready    "} ${flow.id} v${flow.version}`);
        for (const i of issues) console.log(`  ${i.code} at ${i.path}: ${i.message}`);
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
    case "run":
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
