// Seeds or resets the private GitHub playground from test/fixtures/playground and test/fixtures/playground-seed.
// Usage: node scripts/seed-playground.ts <owner/repo> [--dry-run] [--reset]
// Tests add --remote <local bare repo> with AGENTFLOWS_GH set to a stand-in gh, so nothing reaches GitHub.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const root = join(import.meta.dirname, "..");
const templateDir = join(root, "test/fixtures/playground");
const seedDir = join(root, "test/fixtures/playground-seed");
const configFile = process.env.AGENTFLOWS_PLAYGROUND_CONFIG ?? join(root, ".playground.json");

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
    `label ${LABEL.name}`,
    `branch main from test/fixtures/playground, tag baseline, in ${repo}`,
    ...issues.map((i) => `issue: ${i.title}`),
    ...pulls.map((p) => `pull request from ${p.branch} (tag ${p.tag}) into main: ${p.title}`),
  ];
}

/** Builds main and the seed branches in a fresh local repo and returns their commit hashes. */
function buildCommits(dir: string, pulls: ReturnType<typeof seedContent>["pulls"]) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: buildEnv }).toString().trim();
  const commitTree = (from: string, message: string) => {
    for (const f of readdirSync(dir)) if (f !== ".git") rmSync(join(dir, f), { recursive: true, force: true });
    cpSync(templateDir, dir, { recursive: true });
    if (from !== templateDir) cpSync(from, dir, { recursive: true });
    git("add", "-A");
    git("commit", "-q", "--no-gpg-sign", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  const main = commitTree(templateDir, "Playground baseline");
  const refs: Record<string, string> = { "refs/heads/main": main, "refs/tags/baseline": main };
  for (const p of pulls) {
    git("checkout", "-q", "--detach", refs["refs/heads/main"]);
    const sha = commitTree(p.files, p.title);
    refs[`refs/heads/${p.branch}`] = sha;
    refs[`refs/tags/${p.tag}`] = sha;
  }
  return refs;
}

function configuredRepo(): string {
  if (!existsSync(configFile)) throw new Error(`No playground config at ${configFile}. Write {"repo": "<owner/repo>"} there first.`);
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
  if (!/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) throw new Error("Usage: seed-playground.ts <owner/repo> [--dry-run] [--reset] [--remote <local bare repo>]");
  if (opts.remote && !(existsSync(opts.remote) && statSync(opts.remote).isDirectory())) throw new Error(`--remote must be a local repo folder: ${opts.remote}`);
  if (opts.remote && !process.env.AGENTFLOWS_GH) throw new Error("--remote is for tests and needs AGENTFLOWS_GH, so issues and PRs don't go to the real repo");
  return opts;
}

function run(argv: string[]) {
  const opts = parseArgs(argv);
  const allowed = configuredRepo();
  if (opts.repo !== allowed) throw new Error(`Refusing ${opts.repo}: the only repo this script writes to is ${allowed} (from ${configFile}).`);
  const lines = planLines(opts.repo, opts.reset);
  if (opts.dryRun) {
    console.log(`Dry run, nothing is read or written. ${opts.reset ? "Reset" : "Seed"} would ensure:`);
    for (const l of lines) console.log(`- ${l}`);
    return;
  }

  const remote = opts.remote || `git@github.com:${opts.repo}.git`;
  const gh = (...args: string[]) => execFileSync(process.env.AGENTFLOWS_GH ?? "gh", args, { encoding: "utf8" }).trim();
  const ghJson = <T>(...args: string[]): T => JSON.parse(gh(...args) || "[]");
  const work = mkdtempSync(join(tmpdir(), "agentflows-seed-"));
  try {
    const { issues, pulls } = seedContent();
    const refs = buildCommits(work, pulls);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: work, encoding: "utf8" }).trim();
    const remoteRefs = new Map(git("ls-remote", remote).split("\n").filter(Boolean).map((l) => l.split("\t").reverse() as [string, string]));

    if (opts.reset) {
      git("fetch", "-q", remote, "refs/tags/*:refs/tags/*");
      const branches = [["refs/heads/main", "refs/tags/baseline"], ...pulls.map((p) => [`refs/heads/${p.branch}`, `refs/tags/${p.tag}`])];
      const specs = branches.flatMap(([branch, tag]) => (remoteRefs.has(tag) ? [`${tag}:${branch}`] : [`${refs[branch]}:${branch}`, `${refs[tag]}:${tag}`]));
      git("push", "-q", "--force", remote, ...specs);
      // shortcut: a seed PR or issue that a run closed or merged stays that way; reopen it by hand, or delete and reseed the repo.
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

    const labels = ghJson<{ name: string }[]>("label", "list", "-R", opts.repo, "--limit", LIMIT, "--json", "name");
    if (labels.some((l) => l.name === LABEL.name)) console.log(`label ${LABEL.name}: exists`);
    else {
      gh("label", "create", LABEL.name, "-R", opts.repo, "--color", LABEL.color, "--description", LABEL.description);
      console.log(`label ${LABEL.name}: created`);
    }

    const missing = Object.entries(refs).filter(([ref]) => !remoteRefs.has(ref));
    for (const [ref, sha] of Object.entries(refs)) {
      if (remoteRefs.has(ref) && remoteRefs.get(ref) !== sha) console.log(`${ref}: exists at ${remoteRefs.get(ref)}, not the seed commit; left as is (run --reset to restore)`);
    }
    // main goes first so an empty repo takes it as the default branch.
    for (const [ref, sha] of missing) {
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
