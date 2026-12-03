// `agentflows run` on the fake ACP agent, as its own process so a test can kill it mid step.
// Usage: node runner.ts <runsDir> <runId> <scenario.json>.
import { acpBackend } from "../../../src/runner/acp.ts";
import { runRunner } from "../../../src/runner/runner.ts";
import { FAKE_MODES } from "./agent.ts";

const [runsDir, runId, scenario] = process.argv.slice(2);
const fake = new URL("./agent.ts", import.meta.url).pathname;
const detail = await runRunner(runsDir, runId, acpBackend({ id: "fake-acp", command: [process.execPath, fake, scenario], modes: FAKE_MODES }));
console.log(`${detail.run.runId} ${detail.run.status}${detail.run.detail ? `: ${detail.run.detail}` : ""}`);
