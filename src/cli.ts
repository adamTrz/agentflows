#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compileFlow, FlowIssues, loadLibrary } from "./compiler/compile.ts";
import { isActiveRun, type RunSummary } from "./model/run.ts";
import { checkModels } from "./model/models.ts";
import { checkReadiness } from "./model/validate.ts";
import { answerQuestion } from "./runner/host.ts";
import { runSim, simulate } from "./sim/run.ts";
import { liveT3Home, refuseOverOpenRuns, replacesChanged, startServer, t3Home } from "./server/server.ts";
import { t3Command, t3Runs } from "./server/t3-runs.ts";
import { openHome, packageDir, resolveHome, runtimeModeOf } from "./home.ts";

const USAGE = `agentflows <command>

  check [flow]                    structural validation, readiness and T3 models for one or all flows
  compile <flow> [--out file] [--force]   print or write the generated T3 workflow file; like install, it
                                  will not replace a changed file while T3 has open runs of it, unless --force
  sim <flow> [--input k=v ...]    run a flow in the simulator (sims/<flow>.sim.json answers agents)
  answer <run> <step> <choice> [reason]   answer a simulated run's question
  run <run> [--runs dir]          run or resume a run on the Flows runner (the server starts this)
  serve [--port 4747]             editor and run canvas on http://127.0.0.1:<port>
  install <flow> [--force] [--port 4747]   install a flow into T3 through the running server; refuses while
                                  a changed flow has open T3 runs, which installing would retire, unless --force
  wait <run> [--port 4747]        block until the run ends, pauses, is stuck or needs you; prints its summary

--root <folder> is the data folder for config.json, flows/ and runs/ (default AGENTFLOWS_HOME, else
~/.agentflows). check, compile, sim, run and serve use it; install and wait talk to the running server,
which uses the folder it was started with. A new data folder starts with the example flows.

Environment: T3CODE_HOME (T3 home, default ~/.t3; check reads its caches/), T3CODE_WORKFLOWS (install target), AGENTFLOWS_T3_CLI (e.g. "node /path/bin.mjs"),
AGENTFLOWS_WORKTREES (default ~/.agentflows/worktrees), AGENTFLOWS_ALLOW_LIVE_T3=1 to allow installing into ~/.t3.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, input: { type: "string", multiple: true }, port: { type: "string" }, force: { type: "boolean" }, help: { type: "boolean", short: "h" }, "run-id": { type: "string" }, runs: { type: "string" }, root: { type: "string" } },
});
const [command, ...rest] = values.help ? [] : positionals;
let opened: ReturnType<typeof openHome> | undefined;
const home = () => (opened ??= openHome(resolveHome(values.root)));
const library = () => loadLibrary(home().flowsDir);
const server = `http://127.0.0.1:${values.port ?? 4747}`;

try {
  switch (command) {
    case "check": {
      const lib = library();
      const caches = join(t3Home(), "caches");
      let bad = 0;
      for (const flow of lib.values()) {
        if (rest[0] && flow.id !== rest[0]) continue;
        const models = checkModels(flow, caches);
        const issues = [...checkReadiness(flow, lib), ...models.errors];
        bad += issues.length ? 1 : 0;
        console.log(`${issues.length ? "NOT READY" : "ready    "} ${flow.id} v${flow.version}`);
        for (const i of issues) console.log(`  ${i.code} at ${i.path}: ${i.message}`);
        for (const i of models.warnings) console.log(`  warning ${i.code} at ${i.path}: ${i.message}`);
      }
      process.exitCode = bad ? 1 : 0;
      break;
    }
    case "compile": {
      const lib = library();
      const out = compileFlow(rest[0], lib);
      if (values.out) {
        if (liveT3Home(values.out) && process.env.AGENTFLOWS_ALLOW_LIVE_T3 !== "1") throw new Error("Refusing to write into ~/.t3 (set AGENTFLOWS_ALLOW_LIVE_T3=1).");
        const installed = existsSync(values.out) ? readFileSync(values.out, "utf8") : "";
        if (replacesChanged(installed, out.hash) && !values.force) {
          const t3Cli = process.env.AGENTFLOWS_T3_CLI?.split(" ") ?? null;
          const t3 = t3Command(t3Cli);
          const adapter = t3Runs({ cli: t3, connected: () => true, runInputs: () => new Map(), logDir: join(home().runsDir, "t3") });
          const list = async () => (await adapter.list()).runs.map((r) => ({ ...r, source: "t3" as const }));
          const reachable = t3Cli ? () => t3(["workflow", "list", "--json"]).then(() => true, () => false) : undefined;
          await refuseOverOpenRuns(lib.get(rest[0])!, { reachable, list: t3Cli ? list : async () => [] }, "run again with --force");
        }
        writeFileSync(values.out, out.source);
        console.log(`wrote ${values.out} (hash ${out.hash})`);
      } else process.stdout.write(out.source);
      break;
    }
    case "sim": {
      const input = Object.fromEntries((values.input ?? []).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));
      const scriptFile = join(packageDir, "sims", `${rest[0]}.sim.json`);
      const script = existsSync(scriptFile) ? JSON.parse(readFileSync(scriptFile, "utf8")) : { agents: {} };
      const { runsDir } = home();
      const runId = values["run-id"] ?? `sim-${rest[0]}-${Date.now().toString(36)}`;
      console.log(`run ${runId}: answer questions with  agentflows answer ${runId} <step> <choice>`);
      const detail = await simulate(rest[0], library(), input, script, runsDir, runId, runtimeModeOf(home()));
      console.log(JSON.stringify(detail.run, null, 2));
      break;
    }
    case "run": {
      const detail = await runSim(values.runs ?? home().runsDir, rest[0]);
      console.log(`${detail.run.runId} ${detail.run.status}${detail.run.detail ? `: ${detail.run.detail}` : ""}`);
      break;
    }
    case "answer":
      answerQuestion(home().runsDir, rest[0], rest[1], rest[2], rest[3]);
      break;
    case "serve": {
      const port = Number(values.port ?? 4747);
      startServer({
        home: home(),
        port,
        workflowsDir: process.env.T3CODE_WORKFLOWS ?? null,
        t3Cli: process.env.AGENTFLOWS_T3_CLI ? process.env.AGENTFLOWS_T3_CLI.split(" ") : null,
      });
      console.log(`agentflows on http://127.0.0.1:${port}`);
      break;
    }
    case "install": {
      if (!rest[0]) throw new Error("Which flow? agentflows install <flow> [--force]");
      const res = await fetch(`${server}/api/flows/${encodeURIComponent(rest[0])}/install`, { method: "POST", body: JSON.stringify({ force: values.force === true }) });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error);
      console.log(`installed ${rest[0]} v${out.version} at ${out.path}${out.note ? `\n${out.note}` : ""}`);
      break;
    }
    case "wait": {
      const url = `${server}/api/runs`;
      for (;;) {
        const runs: RunSummary[] = await (await fetch(url)).json();
        const run = runs.find((r) => r.runId === rest[0]);
        if (!run) throw new Error(`No run ${rest[0]} on ${url}`);
        if (!isActiveRun(run.status) || run.stuck || run.needsYou) {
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
