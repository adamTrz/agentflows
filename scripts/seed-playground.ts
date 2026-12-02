// Seeds or resets the private GitHub playground from test/fixtures/playground and test/fixtures/playground-seed.
// Usage: node scripts/seed-playground.ts <owner/repo> [--dry-run] [--reset]
// Tests add --remote <local bare repo> with AGENTFLOWS_GH set to a stand-in gh, so nothing reaches GitHub.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const PLAYGROUND = "adamTrz/agentflows-playground";
const root = join(import.meta.dirname, "..");
const templateDir = join(root, "test/fixtures/playground");
const seedDir = join(root, "test/fixtures/playground-seed");
const configFile = process.env.AGENTFLOWS_PLAYGROUND_CONFIG ?? join(root, ".sandbox/playground.json");

const LABEL = { name: "agentflows-run", color: "5319e7", description: "Created by an agentflows run; closed on reset" };
const PULLS = ["fix-duration", "slugify-shortcut"].map((key) => ({ key, branch: `seed/${key}`, tag: `baseline-${key}` }));
// shortcut: lookups read the first 500 labels, issues and PRs, fine for a playground; page through them if it ever holds more.
const LIMIT = "500";
// Fixed identity and dates make every rebuild produce the same commit hashes, so reruns see the refs as unchanged.
const buildEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "agentflows-fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "agentflows-fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: "2026-12-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-12-01T00:00:00Z",
};

type Doc = { key: string; title: string; body: string };

function readDoc(file: string): Doc {
  const [first, ...rest] = readFileSync(file, "utf8").split("\n");
  return { key: basename(file, ".md"), title: first.replace(/^# /, ""), body: rest.join("\n").trim() + "\n" };
}

function seedContent() {
  const issues = readdirSync(join(seedDir, "issues")).filter((f) => f.endsWith(".md")).sort().map((f) => readDoc(join(seedDir, "issues", f)));
  const pulls = PULLS.map((p) => ({ ...p, ...readDoc(join(seedDir, "pulls", `${p.key}.md`)), files: join(seedDir, "pulls", p.key) }));
  return { issues, pulls };
}

function planLines(repo: string, reset: boolean): string[] {
  const { issues, pulls } = seedContent();
  if (reset) {
    return [
      `force push main to tag baseline in ${repo} (made from test/fixtures/playground if the tag is missing)`,
      ...pulls.map((p) => `force push branch ${p.branch} to tag ${p.tag}`),
      `close open issues labelled ${LABEL.name}`,
      `close open pull requests labelled ${LABEL.name}`,
      "delete branches flows/*",
    ];
  }
  return [
    `branch main from test/fixtures/playground, tag baseline, in ${repo}`,
    ...issues.map((i) => `issue: ${i.title}`),
    ...pulls.map((p) => `pull request from ${p.branch} (tag ${p.tag}) into main: ${p.title}`),
    `label ${LABEL.name}`,
  ];
}

/** Copies only the files git tracks under `from`, so stray local files never change the commit hashes. */
function copyTracked(from: string, to: string) {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: from, encoding: "utf8" }).split("\0").filter(Boolean);
  for (const f of files) {
    mkdirSync(join(to, f, ".."), { recursive: true });
    execFileSync("cp", [join(from, f), join(to, f)]);
  }
}

/** Builds main and the seed branches in a fresh local repo and returns their commit hashes. */
function buildCommits(dir: string, pulls: ReturnType<typeof seedContent>["pulls"]) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: buildEnv }).toString().trim();
  const commitTree = (overlay: string | undefined, message: string) => {
    for (const f of readdirSync(dir)) if (f !== ".git") rmSync(join(dir, f), { recursive: true, force: true });
    copyTracked(templateDir, dir);
    if (overlay) copyTracked(overlay, dir);
    git("add", "-A");
    git("commit", "-q", "--no-gpg-sign", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const main = commitTree(undefined, "Playground baseline");
  const refs: Record<string, string> = { "refs/heads/main": main, "refs/tags/baseline": main };
  for (const p of pulls) {
    git("checkout", "-q", "--detach", main);
    const sha = commitTree(p.files, p.title);
    refs[`refs/heads/${p.branch}`] = sha;
    refs[`refs/tags/${p.tag}`] = sha;
  }
  return refs;
}

function configuredRepo(): string {
  if (!existsSync(configFile)) throw new Error(`No playground config at ${configFile}. Write {"repo": "${PLAYGROUND}"} there first.`);
  const repo = JSON.parse(readFileSync(configFile, "utf8")).repo;
  if (typeof repo !== "string" || !repo) throw new Error(`${configFile} has no "repo"`);
  return repo;
}

function parseArgs(argv: string[]) {
  const opts = { repo: "", dryRun: false, reset: false, remote: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--reset") opts.reset = true;
    else if (a === "--remote") opts.remote = argv[++i] ?? "";
    else if (a.startsWith("-")) throw new Error(`Unknown option ${a}`);
    else if (opts.repo) throw new Error(`Unexpected argument ${a}`);
    else opts.repo = a;
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) throw new Error("Usage: seed-playground.ts <owner/repo> [--dry-run] [--reset]");
  return opts;
}

/** Refuses every target but the playground, or a local bare repo with a stand-in gh. Returns the gh command to use. */
function checkTarget(opts: ReturnType<typeof parseArgs>): string {
  const allowed = configuredRepo();
  if (opts.repo !== allowed) throw new Error(`Refusing ${opts.repo}: the only repo this script writes to is ${allowed} (from ${configFile}).`);
  const stand = process.env.AGENTFLOWS_GH;
  if (!opts.remote) {
    if (opts.repo !== PLAYGROUND) throw new Error(`Refusing ${opts.repo}: GitHub writes go only to ${PLAYGROUND}.`);
    if (stand) throw new Error("AGENTFLOWS_GH is only for tests with --remote");
    return "gh";
  }
  if (!(existsSync(opts.remote) && statSync(opts.remote).isDirectory())) throw new Error(`--remote must be a local repo folder: ${opts.remote}`);
  if (!stand || basename(stand) === "gh") throw new Error("--remote is for tests and needs AGENTFLOWS_GH set to a stand-in gh, so issues and PRs don't go to the real repo");
  return stand;
}

function run(argv: string[]) {
  const opts = parseArgs(argv);
  const ghCommand = checkTarget(opts);
  if (opts.dryRun) {
    console.log(`Dry run, nothing is read or written. ${opts.reset ? "Reset" : "Seed"} would ensure:`);
    for (const l of planLines(opts.repo, opts.reset)) console.log(`- ${l}`);
    return;
  }

  const remote = opts.remote || `git@github.com:${opts.repo}.git`;
  // With --remote a stand-in gh runs with no token and an unreachable host, so even a real gh can't touch GitHub.
  const { GH_TOKEN: _t, GITHUB_TOKEN: _g, ...rest } = process.env;
  const work = mkdtempSync(join(tmpdir(), "agentflows-seed-"));
  const ghEnv = opts.remote ? { ...rest, GH_HOST: "github.invalid", GH_CONFIG_DIR: join(work, "gh-config") } : process.env;
  const gh = (...args: string[]) => execFileSync(ghCommand, args, { encoding: "utf8", env: ghEnv }).trim();
  const ghJson = <T>(...args: string[]): T => JSON.parse(gh(...args) || "[]");
  try {
    const { issues, pulls } = seedContent();
    const repo = join(work, "repo");
    mkdirSync(repo);
    const refs = buildCommits(repo, pulls);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
    const remoteRefs = new Map(git("ls-remote", remote).split("\n").filter(Boolean).map((l) => l.split("\t").reverse() as [string, string]));

    if (opts.reset) {
      git("fetch", "-q", remote, "refs/tags/*:refs/tags/*");
      const branches = [["refs/heads/main", "refs/tags/baseline"], ...pulls.map((p) => [`refs/heads/${p.branch}`, `refs/tags/${p.tag}`])];
      const specs = branches.flatMap(([branch, tag]) => (remoteRefs.has(tag) ? [`${tag}:${branch}`] : [`${refs[branch]}:${branch}`, `${refs[tag]}:${tag}`]));
      git("push", "-q", "--force", remote, ...specs);
      // shortcut: a seed PR or issue that a run closed or merged stays that way, reopen it by hand; make reset reopen them once flows that close or merge playground items ship.
      console.log("reset main and the seed branches to their tags");
      for (const kind of ["issue", "pr"]) {
        for (const { number } of ghJson<{ number: number }[]>(kind, "list", "-R", opts.repo, "--state", "open", "--label", LABEL.name, "--limit", LIMIT, "--json", "number")) {
          gh(kind, "close", String(number), "-R", opts.repo);
          console.log(`closed ${kind} #${number}`);
        }
      }
      const flowBranches = [...remoteRefs.keys()].filter((r) => r.startsWith("refs/heads/flows/"));
      if (flowBranches.length) git("push", "-q", remote, "--delete", ...flowBranches);
      console.log(`deleted ${flowBranches.length} flows/* branches`);
      return;
    }

    const moved = Object.entries(refs).filter(([ref, sha]) => remoteRefs.has(ref) && remoteRefs.get(ref) !== sha);
    if (moved.length) {
      throw new Error(`Nothing written: ${moved.map(([ref]) => `${ref} is at ${remoteRefs.get(ref)}`).join(", ")}, not the seed commit. Run --reset, or seed an empty repo.`);
    }
    // main goes first so an empty repo takes it as the default branch.
    for (const [ref, sha] of Object.entries(refs).filter(([ref]) => !remoteRefs.has(ref))) {
      git("push", "-q", remote, `${sha}:${ref}`);
      console.log(`${ref}: pushed`);
    }

    const existing = ghJson<{ number: number; title: string }[]>("issue", "list", "-R", opts.repo, "--state", "all", "--limit", LIMIT, "--json", "number,title");
    const numbers: Record<string, number> = {};
    for (const issue of issues) {
      const found = existing.find((e) => e.title === issue.title);
      if (found) {
        numbers[issue.key] = found.number;
        console.log(`issue #${found.number} ${issue.title}: exists`);
        continue;
      }
      const url = gh("issue", "create", "-R", opts.repo, "--title", issue.title, "--body", issue.body);
      numbers[issue.key] = Number(url.split("/").at(-1));
      console.log(`issue ${issue.title}: created ${url}`);
    }

    const prs = ghJson<{ number: number; headRefName: string }[]>("pr", "list", "-R", opts.repo, "--state", "all", "--limit", LIMIT, "--json", "number,headRefName");
    for (const p of pulls) {
      const found = prs.find((pr) => pr.headRefName === p.branch);
      if (found) {
        console.log(`pull request #${found.number} from ${p.branch}: exists`);
        continue;
      }
      const body = p.body.replace(/\{\{issue:([\w-]+)\}\}/g, (_, key: string) => {
        if (!numbers[key]) throw new Error(`No issue number for ${key}`);
        return String(numbers[key]);
      });
      const url = gh("pr", "create", "-R", opts.repo, "--head", p.branch, "--base", "main", "--title", p.title, "--body", body);
      console.log(`pull request from ${p.branch}: created ${url}`);
    }

    const labels = ghJson<{ name: string }[]>("label", "list", "-R", opts.repo, "--limit", LIMIT, "--json", "name");
    if (labels.some((l) => l.name === LABEL.name)) console.log(`label ${LABEL.name}: exists`);
    else {
      gh("label", "create", LABEL.name, "-R", opts.repo, "--color", LABEL.color, "--description", LABEL.description);
      console.log(`label ${LABEL.name}: created`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    run(process.argv.slice(2));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
