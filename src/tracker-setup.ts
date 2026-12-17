// What each ticket tracker needs before runs can use it (#511): `init` prints what is still missing, doctor fails on it.
import { execFileSync } from "node:child_process";
import type { Tracker } from "./run-about.ts";
import { which } from "./which.ts";

/** One thing the tracker still lacks, and the command or step that supplies it. */
export type Need = { missing: string; fix: string };

/** How the needs are checked: the environment serve and its runs get, and whether gh holds a sign-in for a host. Tests pass stubs. */
export type SetupProbes = { env?: NodeJS.ProcessEnv; ghSignedIn?: (host: string) => boolean | "no gh"; has?: (cmd: string) => boolean };

/** The tracker's name as a person knows it. */
export const TRACKER_NAMES: Record<Tracker["kind"], string> = { github: "GitHub Issues", azure: "Azure Boards", none: "no ticket tracker" };

/** What each tracker needs, as init's question says it. */
export const TRACKER_NEEDS: Record<Exclude<Tracker["kind"], "none">, string> = {
  github: "gh signed in to the repo's host (gh auth login)",
  azure: "AZURE_DEVOPS_EXT_PAT in the shell that starts serve, and the Azure DevOps org and project link",
};

/**
 * Whether gh holds a sign-in for `host`: `gh auth token` reads gh's own store (or GH_TOKEN) without a network call, so
 * doctor stays quick and offline. It shows that a sign-in exists, not that it is still valid. "no gh" when gh is not on PATH.
 */
export const ghSignedIn = (host: string, env: NodeJS.ProcessEnv = process.env): boolean | "no gh" => {
  if (!which("gh", env.PATH)) return "no gh";
  try {
    execFileSync("gh", ["auth", "token", "--hostname", host], { stdio: "ignore", timeout: 10_000, env });
    return true;
  } catch {
    return false;
  }
};

const hostOf = (url: string) => /^https:\/\/([^/]+)\//i.exec(url)?.[1].toLowerCase() ?? "";

/** What `tracker` still needs here, in the order to fix it; empty when its setup is complete. */
export function trackerNeeds(tracker: Tracker, { env = process.env, ghSignedIn: signedIn = (host) => ghSignedIn(host, env) }: SetupProbes = {}): Need[] {
  if (tracker.kind === "none") return [];
  const needs: Need[] = [];
  if (!tracker.url) needs.push({ missing: `no ${tracker.kind === "azure" ? "Azure DevOps project" : "GitHub repo"} link for tickets`, fix: `agentflows init --tickets ${tracker.kind}=<url>` });
  if (tracker.kind === "azure") {
    if (!env.AZURE_DEVOPS_EXT_PAT) needs.push({ missing: "AZURE_DEVOPS_EXT_PAT is not set", fix: "export AZURE_DEVOPS_EXT_PAT=<a personal access token with Work Items read & write> in the shell that starts serve" });
    return needs;
  }
  const host = hostOf(tracker.url) || "github.com";
  const signed = signedIn(host);
  if (signed === "no gh") needs.push({ missing: "gh is not installed", fix: `install the GitHub CLI (https://cli.github.com), then gh auth login --hostname ${host}` });
  else if (!signed) needs.push({ missing: `gh is not signed in to ${host}`, fix: `gh auth login --hostname ${host}` });
  return needs;
}
