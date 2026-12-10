// Offering to install declared skills (#45): `init` and `doctor` show each agent's missing declared skills with the exact
// commands that install them, ask y/N, and run those commands only on a yes. A no is a normal setting (Adam, 2026-12-07):
// config.json records it under `skills.declined` and neither command asks again, while doctor's warning stays (no silent
// degradation). Unattended, the commands are printed and nothing changes: no install and no recorded no.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { askAgainNote, declinedNote } from "./doctor.ts";
import { readConfig, writeConfig, type Config, type Home } from "./home.ts";
import type { AgentConfig } from "./runner/agents.ts";
import { knownSource, MATTPOCOCK_PLUGIN, MATTPOCOCK_REPO, missingSkills, shellStep, type SkillsHere } from "./skills.ts";

/**
 * Runs one command and returns its exit code, or, when it has none, why: it could not be started or a signal killed it.
 * Tests pass a fake CLI on PATH instead.
 */
export type Exec = (argv: string[], env: NodeJS.ProcessEnv) => number | string;

/**
 * Output goes to the terminal; stdin is closed to the command, since the asker's readline still holds it and anything
 * the command read or left there could answer the next prompt. The install commands shown need no input.
 */
const exec: Exec = (argv, env) => {
  const r = spawnSync(argv[0], argv.slice(1), { stdio: ["ignore", "inherit", "inherit"], env });
  if (r.error) return `could not be started (${r.error.message})`;
  return r.status ?? `was killed by ${r.signal ?? "an unknown signal"}`;
};

export type OfferInput = {
  home: Home;
  config: AgentConfig;
  /** The agents to offer for: those that can start here. */
  agents: string[];
  declared: string[];
  /** Each agent's installed skills, the skills mattpocock-skills provides, and the install plans (`detectSkills`). */
  here: SkillsHere;
  /** Asks a y/N question; none means unattended (--yes, CI or no terminal), which prints and changes nothing. */
  ask?: (question: string) => Promise<string>;
  log: (line: string) => void;
  userHome: string;
  env?: NodeJS.ProcessEnv;
  exec?: Exec;
};

export type Outcome = "installed" | "failed" | "declined" | "declined-before" | "printed";

/**
 * This module's key in config.json: `skills.declined`, the agents the user said no to. home.ts's Config type doesn't
 * list it; readConfig and writeConfig keep every key of the stored file, so it is typed here and written through them.
 */
type SkillsSetting = { skills?: { declined?: string[] } };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** config.json's `skills`; a value that isn't an object counts as none, so recording a no replaces it. */
const skillsSetting = (home: Home): SkillsSetting["skills"] => {
  const skills = (readConfig(home) as { skills?: unknown }).skills;
  return isObj(skills) ? skills : undefined;
};

/** The agents config.json says not to offer installs for; a value that isn't a list of strings counts as none. */
export const declinedAgents = (home: Home): string[] => {
  const declined = skillsSetting(home)?.declined;
  return Array.isArray(declined) ? declined.filter((a) => typeof a === "string") : [];
};

/** Records a no for `agent` in config.json, keeping every other key. */
export function recordDecline(home: Home, agent: string) {
  const patch: SkillsSetting = { skills: { ...skillsSetting(home), declined: [...new Set([...declinedAgents(home), agent])] } };
  writeConfig(home, patch as Partial<Config>);
}

const yes = (answer: string) => /^y(es)?$/i.test(answer.trim());

/** For each agent missing a declared skill whose source agentflows knows, the offer described at the top of this file. */
export async function offerSkillInstalls(input: OfferInput): Promise<Record<string, Outcome>> {
  const outcomes: Record<string, Outcome> = {};
  const declined = declinedAgents(input.home);
  const offeredSettings = new Set<string>();
  const log = input.log;
  for (const agent of input.agents) {
    if (!Object.hasOwn(input.config, agent)) continue;
    const known = missingSkills(input.here.installed[agent], input.declared).filter((s) => knownSource(s, input.here.provided));
    const plan = input.here.plan(agent);
    if (!known.length || !plan) continue;
    if (declined.includes(agent)) {
      log(`${agent} lacks ${known.join(", ")}; ${declinedNote(agent, input.home.configFile)}.`);
      outcomes[agent] = "declined-before";
      continue;
    }
    log(`${agent} lacks ${known.join(", ")}, which the flows here declare. ${plan.steps.length > 1 ? "These commands install" : "This command installs"} the ${MATTPOCOCK_PLUGIN} plugin for it:`);
    for (const step of plan.steps) log(`  ${shellStep(step)}`);
    if (!plan.runnable) {
      log(`  ${agent} has no plugin marketplace, so agentflows doesn't run this for you (it copies the skill files); run it yourself if you want them.`);
      outcomes[agent] = "printed";
      continue;
    }
    if (!input.ask) {
      log("  Not asked (--yes, CI or no terminal), so nothing was installed.");
      outcomes[agent] = "printed";
      continue;
    }
    if (!yes(await input.ask(`Install ${MATTPOCOCK_PLUGIN} for ${agent} by running ${plan.steps.length > 1 ? "these commands" : "this command"}? (y/N)`))) {
      recordDecline(input.home, agent);
      log(`Not installed. Recorded in ${input.home.configFile}, so init and doctor won't ask again; ${askAgainNote(agent, input.home.configFile)}.`);
      outcomes[agent] = "declined";
      continue;
    }
    const env = { ...(input.env ?? process.env), ...input.config[agent].env };
    let failed: { step: string[]; code: number | string } | undefined;
    for (const step of plan.steps) {
      log(`$ ${shellStep(step)}`);
      const code = (input.exec ?? exec)(step, env);
      if (code !== 0) {
        failed = { step, code };
        break;
      }
    }
    if (failed) {
      const why = typeof failed.code === "string" ? failed.code : `exited with ${failed.code}`;
      log(`${shellStep(failed.step)} ${why}${failed.step === plan.steps.at(-1) ? "" : ", so the commands after it did not run"}. ${MATTPOCOCK_PLUGIN} is not installed for ${agent}.`);
      outcomes[agent] = "failed";
      continue;
    }
    log(`Installed ${MATTPOCOCK_PLUGIN} for ${agent}.`);
    outcomes[agent] = "installed";
    // One Copilot settings file per run at most is offered, so a no isn't asked again for the next Copilot agent.
    const settings = copilotSettingsFile(input.userHome, env);
    if (plan.steps.at(-1)?.[0] === "copilot" && !offeredSettings.has(settings)) {
      offeredSettings.add(settings);
      await offerCopilotAutoUpdate(settings, input.ask, log);
    }
  }
  return outcomes;
}

/** Copilot's settings file: in COPILOT_HOME when set (`copilot help environment`), else `~/.copilot`. */
export const copilotSettingsFile = (userHome: string, env: NodeJS.ProcessEnv = process.env) => join(env.COPILOT_HOME || join(userHome, ".copilot"), "settings.json");

/** The marketplace entry the mattpocock/skills README adds to Copilot's settings so the plugin updates by itself. */
const MATTPOCOCK_MARKETPLACE = { source: { source: "github", repo: MATTPOCOCK_REPO }, autoUpdate: true };

/**
 * After a Copilot install, offers the README's auto-update edit: `extraKnownMarketplaces.mattpocock` with `autoUpdate: true`
 * in Copilot's settings.json. `copilot plugin marketplace add` already writes that entry without `autoUpdate`, so the edit
 * keeps the entry's other fields, and every other key of the file. A file that isn't a JSON object, or whose
 * extraKnownMarketplaces or its mattpocock entry isn't one, is left alone.
 */
export async function offerCopilotAutoUpdate(file: string, ask: (question: string) => Promise<string>, log: (line: string) => void) {
  let settings: Record<string, unknown> = {};
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (!isObj(parsed)) throw new Error("not an object");
      settings = parsed;
    } catch {
      log(`${file} isn't a JSON object, so agentflows leaves it alone. To have Copilot update ${MATTPOCOCK_PLUGIN} by itself, add "extraKnownMarketplaces": {"mattpocock": ${JSON.stringify(MATTPOCOCK_MARKETPLACE)}} to it.`);
      return false;
    }
  }
  // A value this edit would have to replace rather than extend is left alone too, with the same hand-edit hint.
  const odd = (v: unknown) => v !== undefined && !isObj(v);
  if (odd(settings.extraKnownMarketplaces) || (isObj(settings.extraKnownMarketplaces) && odd(settings.extraKnownMarketplaces.mattpocock))) {
    log(`${file} has an extraKnownMarketplaces entry agentflows can't extend, so it leaves the file alone. To have Copilot update ${MATTPOCOCK_PLUGIN} by itself, set "extraKnownMarketplaces": {"mattpocock": ${JSON.stringify(MATTPOCOCK_MARKETPLACE)}} in it.`);
    return false;
  }
  const markets = isObj(settings.extraKnownMarketplaces) ? settings.extraKnownMarketplaces : {};
  const current = isObj(markets.mattpocock) ? markets.mattpocock : undefined;
  if (current?.autoUpdate === true) return false;
  const entry = { ...MATTPOCOCK_MARKETPLACE, ...current, autoUpdate: true };
  log(`To have Copilot update ${MATTPOCOCK_PLUGIN} by itself, this sets extraKnownMarketplaces.mattpocock in ${file} to:\n  ${JSON.stringify(entry)}\n  Every other key in the file stays as it is.`);
  if (!yes(await ask(`Make this change to ${file}? (y/N)`))) {
    log(`Left ${file} as it is.`);
    return false;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...settings, extraKnownMarketplaces: { ...markets, mattpocock: entry } }, null, 2) + "\n");
  log(`Updated ${file}.`);
  return true;
}
