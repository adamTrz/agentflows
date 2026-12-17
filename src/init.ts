// `agentflows init`: sets a repo up as a project. Writes `.agentflows/project.json` and adds the repo to the known projects.
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { which } from "./which.ts";
import { gitRoot, isDataFolder, openHome, originOf, projectFile, readProject, rememberProject, writeProject } from "./home.ts";
import type { ProjectDefaults, Tracker } from "./run-about.ts";
import { hostKind, isGitHubHost } from "./model/host.ts";
import { TRACKER_NAMES, TRACKER_NEEDS, trackerNeeds, type SetupProbes } from "./tracker-setup.ts";

const KINDS = ["none", "azure", "github"] as const;
const CLI = { github: "gh", azure: "az" } as const;

/** The lower-cased host of an https repo link, or "" when `code` is not one. trackerOf and detect both read the host through it. */
const hostOf = (code: string) => /^https:\/\/([^/]+)\//i.exec(code)?.[1].toLowerCase() ?? "";

export const onPath = (cmd: string, path = process.env.PATH) => which(cmd, path) !== undefined;

/**
 * The ticket tracker a repo link implies, or null. The host's kind comes from the shared host table (src/model/host.ts): github.com
 * and every host it counts as GitHub Enterprise imply GitHub Issues. For an Enterprise host that is a guess until `detect` confirms it.
 */
export function trackerOf(code: string): (Tracker & { kind: keyof typeof CLI }) | null {
  const host = hostOf(code);
  if (isGitHubHost(host) && /^https:\/\/[^/]+\/[^/]+\/[^/]+$/i.test(code)) return { kind: "github", url: code };
  const azure = hostKind(host) === "azure" ? /^(https:\/\/(?:dev\.azure\.com\/[^/]+|[^/]+\.visualstudio\.com)\/[^/]+)\/_git\//i.exec(code) : null;
  return azure ? { kind: "azure", url: azure[1] } : null;
}

export type Detected = { code: string; tracker: ReturnType<typeof trackerOf>; certain: boolean; host?: string };

/** True when `gh auth status --hostname <host>` succeeds: gh is installed and logged in to that host. */
export const ghLoggedIn = (host: string) => {
  try {
    execFileSync("gh", ["auth", "status", "--hostname", host], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
};

/** How `detect` checks the machine: whether a command is on PATH, and whether gh is logged in to a host. Tests pass stubs. */
export type Probes = { has?: (cmd: string) => boolean; loggedIn?: (host: string) => boolean };

/**
 * What a repo tells: its origin as an https link, the tracker that host implies, and whether that is certain. For github.com, a
 * `*.ghe.com` host and Azure DevOps, certain means the host's CLI is installed. Any other host only might be GitHub Enterprise (a
 * self-hosted GitLab looks the same), so it is certain only when gh is logged in to it; `host` names it then, so a question can say why.
 */
export function detect(root: string, { has = (cmd) => onPath(cmd), loggedIn = ghLoggedIn }: Probes = {}): Detected {
  const origin = originOf(root);
  const code = origin?.startsWith("https://") ? origin : "";
  const tracker = trackerOf(code);
  const host = hostOf(code);
  if (tracker?.kind === "github" && hostKind(host) === "github-enterprise") return { code, tracker, certain: loggedIn(host), host };
  return { code, tracker, certain: !!tracker && has(CLI[tracker.kind]) };
}

/** Asks one question; a blank answer returns `current`. */
export type Ask = (question: string, current: string) => Promise<string>;

/** Questions on `output`, answers read line by line from `input`, so piped answers are not lost between questions. */
export function lineAsker(input: NodeJS.ReadableStream, output: NodeJS.WritableStream) {
  const rl = createInterface({ input, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  const ask: Ask = async (question, current) => {
    output.write(`${question}${current ? ` [${current}]` : ""}: `);
    const { value, done } = await lines.next();
    if (done || !(input as { isTTY?: boolean }).isTTY) output.write("\n");
    return (done ? "" : String(value).trim()) || current;
  };
  return { ask, close: () => rl.close() };
}

export type InitFlags = { tickets?: string; code?: string; yes?: boolean };

const fail = (message: string): never => {
  throw new Error(message);
};
const kindOf = (answer: string) => {
  const kind = answer.trim().toLowerCase();
  return (KINDS as readonly string[]).includes(kind) ? (kind as Tracker["kind"]) : fail(`Unknown ticket tracker "${answer}". Pick one of ${KINDS.join(", ")}.`);
};
const httpsLink = (url: string, what: string) => (!url || /^https:\/\/[^\s/]+/.test(url) ? url : fail(`The ${what} must be an https link (https://...).`));
const show = (p: Partial<ProjectDefaults>) => `  tickets: ${p.tickets ? `${p.tickets.kind}${p.tickets.url ? ` ${p.tickets.url}` : ""}` : "(none)"}\n  code:    ${p.code?.url || "(none)"}`;

/** Writes the project file for the repo at or above `cwd` and registers the repo in the data folder `dataDir`, which is created only once every answer is valid. Flags win; with `yes`, nothing is asked. */
export async function init({ cwd, dataDir, flags, ask, log, probes, setup }: { cwd: string; dataDir: string; flags: InitFlags; ask: Ask; log: (line: string) => void; probes?: Probes; setup?: SetupProbes }) {
  const root = gitRoot(cwd) ?? fail(`${cwd} is not in a git repo. Run agentflows init inside the repo to set up.`);
  if (isDataFolder(root, { dir: dataDir })) fail(`${root} holds the agentflows data folder (${dataDir}), so it cannot be a project.`);
  const current = readProject(root);
  const found = detect(root, probes);
  const prompt: Ask = (question, fallback) => (flags.yes ? Promise.resolve(fallback) : ask(question, fallback));

  const given = flags.tickets === undefined ? null : { kind: kindOf(flags.tickets.split("=")[0]), url: flags.tickets.includes("=") ? flags.tickets.slice(flags.tickets.indexOf("=") + 1).trim() : undefined };
  const asked = !given && (!!current || !found.certain);
  const suggested = current?.tickets?.kind ?? found.tracker?.kind ?? "none";
  if (current) log(`${projectFile(root)} has:\n${show(current)}\n${flags.yes ? "Keeping these values, except what flags change." : "A blank answer keeps each value."}`);
  else if (asked) {
    const why = found.host
      ? `The remote may be GitHub Enterprise on ${found.host}, but gh is not logged in to it (gh auth login --hostname ${found.host})`
      : found.tracker
        ? `The remote is on ${found.tracker.kind}, but ${CLI[found.tracker.kind]} is not installed`
        : `Cannot tell the ticket tracker from ${found.code || "this repo (no https origin remote)"}`;
    log(`${why}${flags.yes ? `; using ${suggested}.` : "."}`);
  }
  // The tracker is always asked outright (#511), after what each one needs; only a flag or --yes skips the question.
  if (!given && !flags.yes) log(`Which ticket tracker do this project's flows use?\n${KINDS.map((k) => `  ${k.padEnd(6)}  ${k === "none" ? "no ticket tracker; flows that read or file tickets can't run" : `${TRACKER_NAMES[k]}: needs ${TRACKER_NEEDS[k]}`}`).join("\n")}`);
  const kind = given?.kind ?? kindOf(await prompt(`Ticket tracker (${KINDS.join(", ")})`, suggested));

  let url = "";
  if (kind !== "none") {
    const fallback = current?.tickets?.kind === kind ? current.tickets.url : found.tracker?.kind === kind ? found.tracker.url : "";
    const question = `${kind === "github" ? "GitHub repo" : "Azure DevOps project"} link for tickets`;
    url = given?.url || (asked || !fallback ? await prompt(question, fallback) : fallback);
    if (!url && !flags.yes) url = await ask(`${question} (needed for ${kind})`, "");
    if (!url) fail(`The ticket tracker link is needed for ${kind}. Pass --tickets ${kind}=<url>.`);
    httpsLink(url, "ticket tracker link");
  }
  const codeFallback = current?.code?.url || found.code;
  const code = httpsLink((flags.code ?? (current || !codeFallback ? await prompt("Repo link", codeFallback) : codeFallback)).trim(), "repo link");

  const file = writeProject(root, { tickets: { kind, url }, code: { url: code } });
  const home = openHome(dataDir);
  rememberProject(home, root);
  const written = readProject(root) as ProjectDefaults;
  log(`wrote ${file}\n${show(written)}\n${root} is a known project in ${home.dir}`);
  const needs = trackerNeeds(written.tickets, setup, root);
  // An unsure need (a gh that failed for another reason) only warns in doctor, so it isn't said to stop serve.
  const [sure, unsure] = [needs.filter((n) => !n.unsure), needs.filter((n) => n.unsure)];
  const list = (ns: typeof needs) => ns.map((n) => `  ${n.missing}: ${n.fix}`).join("\n");
  if (sure.length) log(`${TRACKER_NAMES[kind]} still needs, before serve starts on this project:\n${list(sure)}`);
  if (unsure.length) log(`Could not check everything ${TRACKER_NAMES[kind]} needs:\n${list(unsure)}`);
  if (!needs.length && kind !== "none") log(`${TRACKER_NAMES[kind]} is set up.`);
  return { root, file, project: written };
}
