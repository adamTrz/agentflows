// A stand-in for `gh` on PATH for `agentflows checks`, as #154 prescribes when no GHE instance is at hand: it records the host
// and repo of every call in FAKE_GH_CALLS (one JSON line each) and answers from test/fixtures/checks only when the call names
// FAKE_GH_HOST; any other host fails like gh does for a host it is not logged in to.
import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const fixture = (name: string) => readFileSync(new URL(`fixtures/checks/${name}`, import.meta.url), "utf8");
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const link = /^https:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\//.exec(args[2] ?? "");
const where = args[0] === "pr" ? (link ? { host: link[1], repo: link[2] } : { host: flag("-R")?.split("/")[0], repo: flag("-R")?.split("/").slice(1).join("/") }) : { host: flag("--hostname"), repo: /^repos\/([^/]+\/[^/]+)\//.exec(args.at(-1) ?? "")?.[1] };
appendFileSync(process.env.FAKE_GH_CALLS!, `${JSON.stringify({ ...where, args })}\n`);

if (where.host !== process.env.FAKE_GH_HOST) {
  console.error(`HTTP 401: Bad credentials (https://${where.host}/api/v3/)\nTry authenticating with:  gh auth login --hostname ${where.host}`);
  process.exit(1);
}
if (args[0] === "pr" && args[1] === "checks") process.stdout.write(fixture("pr-failing.json"));
else if (args.at(-1)!.includes("/check-runs?")) process.stdout.write(fixture("commit-runs-pending.jsonl"));
else if (args.at(-1)!.includes("/status?")) process.stdout.write(fixture("commit-status-empty.json"));
else process.exit(1);
