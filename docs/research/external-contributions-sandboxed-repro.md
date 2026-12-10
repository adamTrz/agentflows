# Sandboxed reproduction of an outsider's issue (research, #223, 2026-12-10)

Question: how can an outsider's issue be reproduced by running code, with no model key and no write token in reach? This follows decision 3 of [external-contributions.md](external-contributions.md) ("Read only for now, but let's explore the sandboxed repro") and the parked item in its 4.4. Sources, with citations, are in [external-contributions-sandbox-sources.md](external-contributions-sandbox-sources.md). Sandcastle's own notes are in [external-contributions-sandcastle.md](external-contributions-sandcastle.md).

## Recommendation

**For a repro script, use option 1: a fourth job in `issue-triage.yml` that has no secrets and a read token, and runs the script under `docker run --network none`.** It costs nothing to run, adds no vendor and no secret, and keeps D15's job split. A prototype in the playground ran it, and every escape probe failed (below).

**For an agent that works inside the sandbox (the parked automatic hand-off), use option 3, Vercel Sandbox.** Its credentials brokering adds the model key to outgoing requests outside the microVM, so no process in the sandbox holds the key. Build it only if that hand-off is picked up.

**Don't use Sandcastle's `seatbelt()` on Adam's Mac** for outsiders' issues. Its network setting is all or nothing, it can reach host localhost and the Keychain, and it would run outsider-steered code on the machine that holds Adam's logins. D15 keeps triage off that machine. Sandcastle's `docker()` in Actions works, but only with a proxy we would build, and it gives no more than option 1 for a script, or less than option 3 for an agent.

## Comparison

| | 1. Fourth triage job, `--network none` | 2a. Sandcastle `docker()` in Actions | 2b. Sandcastle `seatbelt()` on the Mac | 3. Vercel Sandbox (E2B second) |
|---|---|---|---|---|
| What runs | A script the triage agent wrote; no agent | An agent in a container | An agent under `sandbox-exec` | An agent or a script in a Firecracker microVM |
| What the attacker's text can reach | The container: a read-only checkout of `main`, `/tmp` and stdout. No network, no env beyond the image's own, uid `nobody`, no capabilities. A container escape reaches the runner VM, which holds only a `contents: read` token | The model API through a proxy we build. Without one, the key is an env var in the container | The open internet, host localhost (`agentflows serve`, T3, dev servers), the Keychain, file metadata; the key as an env var | The domains on the allowlist, and the brokered model API, which it can use but not read. Literal IPs in an allowed range get past SNI filtering |
| Key | Not in the job | In a proxy container on a `--internal` network. The container can still reach the gateway IP, so nothing else may listen on the host | In the sandbox | Outside the VM (brokering). The calling job holds a 10-minute Vercel token from GitHub OIDC |
| Setup | One job, about 40 lines, plus a `repro_script` field in the triage schema. A workflow edit, so Adam merges it | A pre-1.0 npm dependency, an internal network, a proxy container. Whether `claudeCode()` accepts a placeholder key is unchecked | None, beyond adding Sandcastle | A Vercel account and project, and an OIDC trust for the repo. Adam does these steps; a wizard can walk them |
| Run cost | Free on a public repo. The prototype took 2 minutes, most of it the time-cap probe | Actions minutes plus model tokens | Model tokens; Adam's CPU | Hobby: 5 CPU-hours a month free, about 75 two-vCPU two-minute runs. Pro: from $20 a month credit. E2B: a one-time $100 credit, then $150 a month for Pro |
| Fit with D15 | Direct: the same gate → read-only work → finish split, the output passed through a schema, Actions only | Fits Actions. Adds a dependency that is rewriting its API (v1) | Breaks decision 2 (Actions, not Adam's machine) | Needed only for parked item 2 (automatic hand-off) |

E2B has the same key injection (`Secret.fill`), but it fails open: with the secret missing, the request goes out without the header. Listing any domain also opens all traffic to `8.8.8.8`. So Vercel goes first.

## Prototype (option 1)

It ran in `adamTrz/agentflows-playground`, on branch `research/223-sandbox-repro`, run [48516601499](https://github.com/adamTrz/agentflows-playground/actions/runs/48516601499). The workflow has `permissions: contents: read`, names no secret, and checks out with `persist-credentials: false`. A committed `repro.sh` stands in for the triage agent's output. The sandbox:

```sh
timeout --kill-after=5 90 docker run --rm --network none --read-only --tmpfs /tmp:rw,size=64m \
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 128 --memory 512m --cpus 1 \
  --user 65534:65534 -v "$PWD:/repo:ro" -v "$PWD/.repro-input/repro.sh:/input/repro.sh:ro" \
  node:22-slim sh /input/repro.sh
```

Results:

- **The repro worked**: the playground's `slugify("Hello, World!")` returned `hello,-world!`, and the script reported `REPRO: reproduced`.
- **Every escape probe failed**:
  - The env held only the image's own variables: `HOME HOSTNAME NODE_VERSION PATH PWD YARN_VERSION`.
  - The internet, DNS, 169.254.169.254, the Docker bridge gateway and the host's `127.0.0.1:8787` (where the triage proxy listens) were all unreachable.
  - There was no Docker socket, no runner home and no `sudo`, and the script couldn't write to the checkout. `.git/config` held no credentials.
- **The time cap held**: a `sleep 600` was killed at 95 seconds (exit 137).
- Killing the `docker` CLI can leave the container running, so the step runs `docker rm -f` after it. `timeout-minutes` on the job is the backstop.

## What the full design adds to option 1

- **The script's source**: the triage agent writes `repro_script` (a capped length, plain shell) into its structured output and never runs it. The new job reads it from a job output into a file, through `env:`, never `${{ }}` inside `run:`.
- **The job**: it runs only when the triage verdict is `valid`, the kind is `bug` and a script is present. `permissions: contents: read`, no secrets, its own runner VM, so it never shares a machine with the key. The image is pinned by digest.
- **Dependencies**: a step installs them from `main`'s lockfile before the network goes off (`npm ci --ignore-scripts`; #315 installs into the checkout, which the sandbox mounts read-only, instead of a volume). The script can't install anything.
- **Output**: the exit code maps to `reproduced`, `not-reproduced` or `errored`. The finish job posts that word and a capped tail of the output, collapsed and defused like the agent's summary: the output is attacker-steered text.
- **What it can't reproduce**: anything that needs the network, an agent CLI (T3, Claude, Copilot), a model or the reporter's OS. For agentflows that leaves pure-logic bugs (flow validation, the compiler, CLI parsing, the run-folder readers). A bug in a live agent run needs option 3.

## Outcome

On 2026-12-10, in chat with the chief of staff, Adam chose option 1, triggered only by a `needs-repro` label, and parked option 3. #315 builds it. With the label as the trigger, the job doesn't check the triage verdict or kind: the prompt asks for a script only for a bug, and Adam's label is the check. Running the job through Sandcastle's `docker()` was tried in the playground and turned down; the reasons are on #223.

## Needs Adam (answered above)

1. **Build option 1 into `issue-triage.yml`?** It is a workflow edit, so a one-way door: Adam merges it. Recommended: yes, after a playground trial of the full chain.
2. **When should the repro job run?** On every outsider bug that triage calls `valid`, or only after Adam adds a label such as `needs-repro`? Running it on every one costs only Actions minutes, and the time cap limits abuse. The label adds one approval click per issue.
3. **Agent in a sandbox (option 3)**: only if the parked automatic hand-off is picked up. It needs a Vercel account and project and an OIDC trust, which only Adam can set up. Vercel's Hobby plan is for non-commercial use, so whether agentflows counts as commercial decides between Hobby and Pro.
