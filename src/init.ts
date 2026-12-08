// `agentflows init`: sets a repo up as a project. Writes `.agentflows/project.json` and adds the repo to the known projects.
import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { gitRoot, isDataFolder, openHome, originOf, projectFile, readProject, rememberProject, writeProject } from "./home.ts";
import type { ProjectDefaults, Tracker } from "./server/server.ts";
import { hostKind } from "./model/host.ts";

const KINDS = ["none", "azure", "github"] as const;
const CLI = { github: "gh", azure: "az" } as const;

export const onPath = (cmd: string, path = process.env.PATH ?? "") =>
  path.split(delimiter).some((dir) => dir && existsSync(join(dir, cmd)) && statSync(join(dir, cmd)).isFile());

// shortcut: only github.com and Azure DevOps hosts imply a tracker; a GitHub Enterprise host is asked until #154 gates it on `gh auth status --hostname`.
/** The ticket tracker a repo link implies, or null. The host's kind comes from the shared host table (src/model/host.ts). */
export function trackerOf(code: string): (Tracker & { kind: keyof typeof CLI }) | null {
  const host = /^https:\/\/([^/]+)\//i.exec(code)?.[1] ?? "";
  const kind = hostKind(host);
  if (kind === "github" && /^https:\/\/[^/]+\/[^/]+\/[^/]+$/i.test(code)) return { kind: "github", url: code };
  const azure = kind === "azure" ? /^(https:\/\/(?:dev\.azure\.com\/[^/]+|[^/]+\.visualstudio\.com)\/[^/]+)\/_git\//i.exec(code) : null;
  return azure ? { kind: "azure", url: azure[1] } : null;
}

export type Detected = { code: string; tracker: ReturnType<typeof trackerOf>; certain: boolean };

/** What a repo tells: its origin as an https link, the tracker that host implies, and whether that is certain (the host's CLI is installed). */
export function detect(root: string, has: (cmd: string) => boolean = (cmd) => onPath(cmd)): Detected {
  const origin = originOf(root);
  const code = origin?.startsWith("https://") ? origin : "";
  const tracker = trackerOf(code);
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
export async function init({ cwd, dataDir, flags, ask, log, has }: { cwd: string; dataDir: string; flags: InitFlags; ask: Ask; log: (line: string) => void; has?: (cmd: string) => boolean }) {
  const root = gitRoot(cwd) ?? fail(`${cwd} is not in a git repo. Run agentflows init inside the repo to set up.`);
  if (isDataFolder(root, { dir: dataDir })) fail(`${root} holds the agentflows data folder (${dataDir}), so it cannot be a project.`);
  const current = readProject(root);
  const found = detect(root, has);
  const prompt: Ask = (question, fallback) => (flags.yes ? Promise.resolve(fallback) : ask(question, fallback));

  const given = flags.tickets === undefined ? null : { kind: kindOf(flags.tickets.split("=")[0]), url: flags.tickets.includes("=") ? flags.tickets.slice(flags.tickets.indexOf("=") + 1).trim() : undefined };
  const asked = !given && (!!current || !found.certain);
  const suggested = current?.tickets?.kind ?? found.tracker?.kind ?? "none";
  if (current) log(`${projectFile(root)} has:\n${show(current)}\n${flags.yes ? "Keeping these values, except what flags change." : "A blank answer keeps each value."}`);
  else if (asked) {
    const why = found.tracker ? `The remote is on ${found.tracker.kind}, but ${CLI[found.tracker.kind]} is not installed` : `Cannot tell the ticket tracker from ${found.code || "this repo (no https origin remote)"}`;
    log(`${why}${flags.yes ? `; using ${suggested}.` : "."}`);
  }
  const kind = given?.kind ?? (asked ? kindOf(await prompt(`Ticket tracker (${KINDS.join(", ")})`, suggested)) : found.tracker!.kind);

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
  return { root, file, project: written };
}
