# Sandboxed reproduction: primary-source facts (research, #223)

Read on 2026-12-10. Extends [external-contributions.md](external-contributions.md) §4.2/§4.4 and [external-contributions-sandcastle.md](external-contributions-sandcastle.md); what those notes already establish is not repeated. Source code was read through `gh api` at the refs given, and none of it was run. Web pages were read through a fetch tool, so a few quotes come from a page summary and are marked as such. `[inferred]` means my reasoning. `[unverified]` means I did not check it.

Refs: `actions/runner-images@787e97c7`, `actions/runner@v2.338.2`, `actions/checkout@v7.0.1` (latest release), `mattpocock/sandcastle@e6ec1e23` (main, 2026-12-09) and `@v0.19.0` (latest tag, 2026-12-05).

## A. GitHub-hosted runner (`ubuntu-latest`)

- **Docker is preinstalled.** Docker Client and Server 28.0.4, Compose 2.38.2 (`images/ubuntu/Ubuntu2404-Readme.md`). `ubuntu-latest` moves to Ubuntu 26.04 from November 2026 (the same README's announcement, runner-images#14748), so the versions may differ [unverified for 26.04].
- **The Docker socket is `root:docker 0770`** (`images/ubuntu/scripts/build/install-docker.sh` L77-78). The runner user is created by the provisioner, not by this repo, so its `docker` group membership is not visible in source [unverified]. It doesn't matter: the runner has passwordless sudo ("The Linux and macOS virtual machines both run using passwordless `sudo`.", https://docs.github.com/en/actions/reference/runners/github-hosted-runners#administrative-privileges).
- **`--network none`**: "Within the container, only the loopback device is created." (https://docs.docker.com/engine/network/drivers/none/). With no interface and no route, 169.254.169.254, the host and the internet are all unreachable from the container [inferred]. Docker's page does not name the metadata endpoint, and GitHub's runner page does not mention IMDS.
- **`--internal` networks are not host-isolated.** "Containers on an internal network may communicate between each other, but not with any other network … Communication with the gateway IP address (and thus appropriately configured host services) is possible" (https://docs.docker.com/reference/cli/docker/network/create/). A proxy container on the same internal network is reachable. So is anything the host binds on the bridge gateway or on `0.0.0.0` [inferred].
- **Container env**: only variables passed with `-e` or `--env-file` reach the container. A bare `-e VAR` copies the host value; nothing is inherited by default (https://docs.docker.com/reference/cli/docker/container/run/, env section, partly from a page summary). Sandcastle's `docker()` passes values through `docker run`'s own env with `-e KEY` flags (`src/DockerLifecycle.ts` L162-195@main).
- **Tokens in a `run:` step's env**, from runner source:
  - `GITHUB_TOKEN` is *not* set automatically. A step gets it only through `${{ secrets.GITHUB_TOKEN }}` or `github.token` (https://docs.github.com/en/actions/security-for-github-actions/security-guides/automatic-token-authentication).
  - `ACTIONS_RUNTIME_TOKEN` is set only for Node and container *actions* (`src/Runner.Worker/Handlers/NodeScriptActionHandler.cs`, `ContainerActionHandler.cs`), not for `run:` scripts (no match in `ScriptHandler.cs`).
  - `ACTIONS_ID_TOKEN_REQUEST_URL` and `_TOKEN` *are* set for `run:` scripts whenever the job has an ID-token URL (`ScriptHandler.cs` L325-329). That is the case with `id-token: write` ("Without `id-token: write`, the OIDC JWT ID token cannot be requested", https://docs.github.com/en/actions/reference/security/oidc) [inferred link between the two].
  - A container started from a `run:` step gets none of these unless they are passed with `-e`. Any code on the runner itself can still use `sudo` to read other processes' env and memory, the runner worker's included [inferred; this is the D12 residual].
- **`actions/checkout` `persist-credentials`** defaults to `true` (`action.yml` L52-54@v7.0.1). From v6 on, the token is written "in a separate file under `$RUNNER_TEMP` instead of directly in `.git/config`" (README L16), and it is removed in post-job cleanup (README L33). Either way it is on disk and readable by a repro script running as the runner user [inferred]. Use `persist-credentials: false`.
- **Timeouts**:
  - `jobs.<id>.timeout-minutes` defaults to 360, and `steps[*].timeout-minutes` has no default (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax, from a page summary).
  - On hosted runners, "Each job in a workflow can run for up to 6 hours" (https://docs.github.com/en/actions/reference/limits).
  - On single-CPU `ubuntu-slim` runners, "The job timeout … is 15 minutes" (runners page).
- **Billing**:
  - "Use of the standard GitHub-hosted runners is free and unlimited on public repositories." (runners page.)
  - In private repos, Linux 2-core x64 costs $0.006/min and arm64 $0.005/min. Each job is rounded up to the whole minute (https://docs.github.com/en/billing/reference/actions-runner-pricing).
  - GitHub Free includes "$12 USD" of compute a month, stated as money, not minutes (https://docs.github.com/en/billing/concepts/product-billing/github-actions).

## B. Sandcastle

- **`docker()` options** (`src/sandboxes/docker.ts`@main; the same fields are in v0.19.0):
  - Options: `imageName`, `containerUid`/`Gid`, `selinuxLabel`, `mounts`, `env`, `network` (a string or a list, each passed as `--network`), `groups`, `capDrop`, `devices`, `cpus`, `memory`, `pidsLimit`, `maxOutputTailChars` and `runArgs`.
  - `runArgs` throws on any flag Sandcastle owns (`-e`, `-v`, `--user`, `--network`, `--name`, `-d`). It passes everything else unchecked, `--privileged` included (L71-84). So `--add-host` and `--security-opt` go through `runArgs`.
  - The container gets `HOME=/home/agent` (L146-147).
- **Env reaching the agent**:
  - `resolveEnv` takes every key in `.sandcastle/.env` that has a value; an empty value falls back to the host's `process.env`. The repo-root `.env` is ignored (`src/EnvResolver.ts`).
  - `mergeProviderEnv` layers that env, then the sandbox `env`, then the agent provider's env, and throws when the agent and sandbox key sets overlap (`src/mergeProviderEnv.ts`).
  - **So yes**: everything in `.sandcastle/.env` is forwarded, and setting `ANTHROPIC_BASE_URL` plus a placeholder key through `docker({ env })` or `.env` is supported plumbing. Whether `claudeCode()` refuses to start or overrides a placeholder key is [unverified].
  - Open issue #1878 (2026-12-10): a sandbox env key like `LD_PRELOAD` reaches the engine CLI's own env on the host.
- **A host-side proxy holding the key, reached from `docker()`**:
  - Put the agent container and a proxy container on a `docker network create --internal` net, and attach the proxy container to a second, normal network as well.
  - The agent can then reach only the proxy and the gateway IP, not the internet (Docker quote in A).
  - The gateway exposure means host services bound to `0.0.0.0`, or to the bridge, stay reachable. On a runner, bind nothing else, or firewall the bridge [inferred].
  - A proxy on the host's `127.0.0.1` is not reachable. #840 (open since 2026-06-19, last updated then) only documents `HTTP_PROXY=http://host.docker.internal:3128` and `--add-host host.docker.internal:host-gateway` on Linux. It covers no key brokering and no allowlist.
- **`seatbelt()` network** (`src/seatbeltProfile.ts`, `src/seatbeltOptIn.ts`@main; the same in v0.19.0):
  - The base profile has `(allow network*)` ("Open egress (and host localhost)").
  - `network: "none"` appends `(deny network-outbound (remote ip "*:*"))`, plus the matching inbound and bind denies.
  - The option is validated to be exactly `"host"` or `"none"` (`src/seatbeltSandbox.ts` L86-95). **It is all-or-nothing.** There is no `localhost:PORT` setting, and no way to inject raw profile text.
  - A `(remote ip "localhost:8787")` allow would need an upstream change, or a custom provider built with `createBindMountSandboxProvider()` [inferred].
  - Under `"none"` only *IP* traffic is denied. Unix-socket connects are not (container-engine sockets are denied separately, L258). A proxy on a Unix socket is a possible channel. Whether Claude Code can use a Unix-socket base URL is [unverified].
- **Cloud providers pass the platform's own egress controls through**:
  - `vercel()` accepts every `Sandbox.create` param except `env`, `token`, `teamId` and `projectId`, so `networkPolicy` included (`src/sandboxes/vercelOptions.ts` L14-22).
  - `e2b()` accepts `Sandbox.create` options except `envs` and `lifecycle`, so `network` included (`src/sandboxes/e2b.ts` L21-37).
  - **So the credential injection in C and D works through Sandcastle** [inferred: it depends on the installed SDK version supporting it, `@vercel/sandbox` `>=2 <6` and `e2b` `>=2.62 <3` per `package.json`; unverified which version added transforms].
- **Proxy and credential issues**: #840 open (docs only); #976 open (`op://` secrets). Searching for "proxy", "secret", "egress", "allowlist" and "network policy" found no open issue or PR for a credential broker or an egress allowlist.

## C. Vercel Sandbox

- **Isolation**: "Each sandbox runs in its own Firecracker microVM with a dedicated kernel", and sandboxes "can't access other sandboxes or the host" (https://vercel.com/docs/sandbox/concepts/security). `sudo` is available (`runCommand({ sudo: true })`), and the default image has "full root access" (https://vercel.com/docs/sandbox).
- **Network policy** (https://vercel.com/docs/sandbox/concepts/firewall):
  - Modes: `allow-all` (the default), `deny-all` ("Denies all outbound network access, including DNS") and user-defined lists, which deny by default.
  - Lists hold domains, with `*.x` wildcards, and `subnets.allow`/`deny` CIDRs. The policy can be changed at runtime with `sandbox.update({ networkPolicy })`.
  - Caveat from the same page: "Code can reach any IP in an allowed range by using a literal IP address or a custom DNS resolver, and this traffic bypasses SNI filtering."
  - The SDK's default comment reads "full Internet and secure-compute access", so the default reaches private Secure Compute networks too.
- **Credentials brokering**: "Credentials brokering injects credentials into egressing traffic. The secrets never enter the sandbox."
  - Shape: `allow: { "<domain>": [{ transform: [{ headers: { Authorization: "Bearer …" } }] }] }`, with optional `match` on path, method, query or headers.
  - It needs SNI, so HTTPS. TLS is terminated only for domains that have rules (https://vercel.com/docs/sandbox/concepts/firewall#credentials-brokering).
  - Anthropic's API authenticates with `x-api-key`, so the transform would set that header [inferred].
- **Limits** (https://vercel.com/docs/sandbox/pricing#resource-limits):
  - Max duration: Hobby 45 min, Pro 24 h. The default timeout is 5 min.
  - vCPUs: Hobby 4, Pro 8, with 2 GB per vCPU.
  - Concurrency: Hobby 10, Pro 10,000.
- **Pricing** (same page, Pro, `iad1`):
  - $0.128 per active-CPU hour, $0.0212 per GB-hour of provisioned memory, and $0.60 per 1M creations.
  - Hobby includes 5 CPU-h, 420 GB-h and 5,000 creations a month at no charge; creation pauses at the quota.
  - Pro usage is drawn from a "$20/month credit". Downloads into the sandbox are free.
- **Auth** (https://vercel.com/docs/sandbox/concepts/authentication):
  - Options: a `VERCEL_OIDC_TOKEN` (12 h), or `VERCEL_TOKEN` + `VERCEL_TEAM_ID` + `VERCEL_PROJECT_ID`.
  - From GitHub Actions, the job swaps its GitHub OIDC token for a 10-minute Vercel CLI token: "you don't need to store an access token as a secret". That needs an OIDC policy that allows `sandbox run`, and so `id-token: write`, which puts `ACTIONS_ID_TOKEN_REQUEST_*` into every `run:` step (A).

## D. E2B

- **Isolation**: "One Firecracker microVM per sandbox, in its own cgroup and network namespace, with a per-sandbox nftables egress firewall" (`e2b-dev/runtime` README, https://github.com/e2b-dev/runtime). The default user is `user` (https://docs.e2b.dev/template/user-and-workdir). Sudo is [unverified].
- **Network** (https://docs.e2b.dev/sandbox/internet-access):
  - Internet is on by default. `allowInternetAccess: false` is the same as `denyOut: ['0.0.0.0/0']`.
  - `allowOut`/`denyOut` take IPs, CIDRs and domains, but "Domains are not supported in the deny lists".
  - Domains match on the HTTP Host header (port 80) or TLS SNI (port 443); other ports are CIDR-only, and QUIC is not filtered by domain. "allow rules always take precedence over deny rules".
  - Listing any domain auto-allows *all* traffic to `8.8.8.8` unless `dnsServers` is set.
  - "a TCP connection can succeed and report the socket as open even when the destination is denied".
  - `updateNetwork` replaces the rules rather than merging them.
- **Secret injection** (https://docs.e2b.dev/secrets/inject, internet-access page "Per-host request transforms"):
  - `network.rules` headers may use `Secret.fill('name')`: "The egress proxy replaces each reference with the secret's current value outside the sandbox."
  - HTTPS only. Limits are 10 domains, 1 rule per domain and 20 headers per rule.
  - **It fails open**: a missing secret still forwards the request, without the header.
  - "Every process in the sandbox that sends an HTTPS request to that host gets the secret", meaning the use of it, not the value.
- **Limits** (https://docs.e2b.dev/billing): max continuous runtime is 1 h on Hobby and 24 h on Pro. Concurrency is Hobby 10 and Pro 100. Sandboxes go up to 8 vCPU and 8 GiB.
- **Pricing** (https://e2b.dev/pricing):
  - $0.000014 per vCPU-second (about $0.05/h) and $0.0000045 per GiB-second; disk is free.
  - Hobby has a $0 fee plus a one-time $100 credit. Pro is "$150 monthly plan fee, plus usage".
  - The pricing and billing pages disagree on concurrency add-on prices.
- **From GitHub Actions**: "`E2B_API_KEY` and the LLM API key are stored as GitHub Actions secrets" (https://docs.e2b.dev/use-cases/ci-cd). The API key lives in the Actions job's env, never in the sandbox. It is account-wide: it can create, list and kill sandboxes and read secrets' use, so a compromised job step is a compromised E2B account [inferred]. Calls to the in-sandbox daemon (envd) use a per-sandbox access token, header `X-Access-Token` (https://docs.e2b.dev/sandbox/secured-access). Whether that token is readable inside the sandbox is [unverified].

## E. What attacker code inside the sandbox could reach

| | Vercel Sandbox | E2B |
|---|---|---|
| Internet | Only what `networkPolicy` allows; `deny-all` also blocks DNS. Literal IPs inside an allowed CIDR bypass SNI. | Only what `allowOut` allows; anything not denied is open. Listing a domain opens all of `8.8.8.8`. |
| Model key | Not in the VM with brokering, but the code can *use* it toward the brokered host, e.g. spend tokens or send a prompt with exfiltrated data [inferred]. | The same, through `Secret.fill`. Fail-open on a missing secret. |
| Metadata (169.254.169.254) | [unverified]: not stated. `deny-all` or a list without that range should block it [inferred]. | [unverified]: not stated. `allowInternetAccess:false` denies `0.0.0.0/0`, which covers it [inferred]. |
| Other sandboxes / host | "can't access other sandboxes or the host" (security page). Under the default policy, Secure Compute networks are reachable. | A separate network namespace and nftables firewall per VM (runtime README). Cross-sandbox reach is not stated beyond that. |
| Control-plane token | Not in the VM: the OIDC or access token stays with the caller (Actions job). | `E2B_API_KEY` stays with the caller. The envd access token may be present in the VM [unverified]; it controls only that sandbox [inferred]. |
| Exfiltration channel | Any allowed domain and the brokered model API, plus stdout returned to the job. | The same. Note that a blocked TCP connection can look open, so "connected" is not proof of egress. |
