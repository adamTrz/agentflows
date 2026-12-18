// The graph walker the compiler inlines into every generated workflow file, after a header that
// defines FLOWS (flow id -> flow JSON), ORDER (children before parents), PREFIX (workflow name
// prefix) and DEFAULT_RUNTIME_MODE (the mode of agent nodes that set none; undefined leaves it to
// the host), and imports exec (spawn on the runner) and node:vm. It runs inside T3's workflow loader: only the
// globals T3, Effect, Schema and Option exist, so it is plain JS and tsconfig excludes it from the type-check.
// Everything with a side effect goes through a named T3 primitive, so a replay walks the same path.
// --- inline below ---

const { workflow, agent, ask, step, invoke, title, stop } = T3;

const MAX_MESSAGE = 60000;
const clip = (text) => (text.length > MAX_MESSAGE ? text.slice(0, MAX_MESSAGE) + "\n[cut]" : text);

const runShell = (command, cwd) =>
  new Promise((resolve) => {
    exec(command, { cwd, timeout: 30 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const output = `${stdout}${stderr}`.slice(-8000);
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, output });
    });
  });

// `{{x|sh}}` renders x as one single-quoted shell word, for values a command must not run.
// `{{x|raw}}` renders x as is, like a bare `{{x}}`; it marks a command that runs x on purpose.
// Any other filter throws, so a typo such as `{{x|shh}}` never reaches a shell as literal text.
const render = (template, ctx, message) =>
  String(template ?? "").replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*(?:\|\s*([^}\s]*)\s*)?\}\}/g, (whole, path, filter) => {
    if (filter !== undefined && filter !== "sh" && filter !== "raw")
      throw new Error(`unknown template filter "|${filter}" in ${whole}: the filters are |sh and |raw`);
    const value = (() => {
      if (path === "message") return message;
      const [root, a, b] = path.split(".");
      if (root === "input") return ctx.input[a] ?? "";
      if (root === "nodes") return ctx.nodes[a]?.[b ?? "message"] ?? "";
      return undefined;
    })();
    if (value === undefined) return whole;
    return filter === "sh" ? shQuote(value) : value;
  });

// One single-quoted shell word: nothing inside it expands. Defined after render, because the runner
// compile swaps out everything from runShell up to render.
const shQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

// A condition's `matches` regex comes from the flow file, so a pattern such as `(a+)+$` could backtrack for hours on
// a long message and hang the run (#195). The match runs in a vm context with a time limit, which V8 enforces even
// inside a running regex, so the step fails with a clear error instead. Real patterns finish in microseconds.
const MATCH_TIMEOUT_MS = 1000;
let matchContext;
const matchesWithin = (pattern, text, ruleName) => {
  matchContext ??= createContext({});
  matchContext.re = new RegExp(pattern);
  matchContext.text = text;
  try {
    return runInContext("re.test(text)", matchContext, { timeout: MATCH_TIMEOUT_MS }) === true;
  } catch (error) {
    if (error?.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw error;
    throw new Error(
      `rule "${ruleName}": the matches pattern /${pattern}/ took over ${MATCH_TIMEOUT_MS / 1000} s on a ${text.length}-character message and was stopped; it backtracks too much, so simplify it (for example, no nested quantifiers like (a+)+)`,
    );
  } finally {
    matchContext.re = matchContext.text = undefined;
  }
};

const exitsOf = (flow, node) => {
  switch (node.kind) {
    case "agent":
      return node.exits.some((x) => x.id === "failed") ? node.exits : [...node.exits, { id: "failed" }];
    case "human":
      return node.timeout ? [...node.choices, { id: "timeout" }] : node.choices;
    case "command":
      return [{ id: "pass" }, { id: "fail" }];
    case "condition":
      return [...node.rules.map((r) => ({ id: r.exit })), { id: "otherwise" }];
    case "join":
      return [{ id: "output" }];
    case "subflow":
      return FLOWS[node.flow].nodes.filter((n) => n.kind === "end").map((n) => ({ id: n.id }));
    default:
      return [];
  }
};

// How an agent attempt that may fail without pausing the run ended, journaled as `<attempt>/outcome` (#74).
const ATTEMPT_OUTCOME = Schema.Struct({
  ok: Schema.Boolean,
  exit: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  thread: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
});

const MAX_ERROR = 4000;
const failureText = (cause) => {
  const reason = cause.reasons.find((r) => r._tag === "Fail" || r._tag === "Die");
  const error = reason ? (reason._tag === "Fail" ? reason.error : reason.defect) : cause;
  return String(error instanceof Error ? error.message : error);
};
// The two shapes of ATTEMPT_OUTCOME, shared by both engines so they journal the same thing.
const attemptDone = (value, thread) => ({ ok: true, exit: value.exit, message: value.message, thread });
const attemptFailed = (error) => ({ ok: false, error: String(error).slice(0, MAX_ERROR) });

// One agent attempt that may fail without pausing the run (#74), as an ATTEMPT_OUTCOME.
// On T3 a failed `agent` pauses the run even when the walker catches the error, so T3 runs it as `agent.try` (#210). That
// returns `done` or `failed` and lets the run go on; a cancel stays an interrupt, as on the runner, so it never spends a
// retry, and any other outcome stops the walker rather than counting as a failed attempt. An `<attempt>/outcome` step after
// it records how it ended, under the same name and shape as on the runner, which the run view reads. The Flows runner's host
// has no `agent.try`: there the attempt runs inside its `<attempt>/outcome` step, so a replay returns how it ended.
const tryAgent = (attempt, options) => {
  if (typeof agent.try === "function")
    return Effect.flatMap(agent.try(attempt, options), (r) => {
      if (r.outcome !== "done" && r.outcome !== "failed")
        return Effect.die(new Error(`agent.try("${attempt}") ended with outcome ${JSON.stringify(r.outcome)}, which is neither done nor failed`));
      return step(
        `${attempt}/outcome`,
        { returns: ATTEMPT_OUTCOME },
        Effect.succeed(r.outcome === "done" ? attemptDone(r.value, r.thread) : attemptFailed(r.reason)),
      );
    });
  return step(
    `${attempt}/outcome`,
    { returns: ATTEMPT_OUTCOME },
    Effect.flatMap(Effect.exit(agent(attempt, options)), (exit) => {
      if (exit._tag === "Success") return Effect.succeed(attemptDone(exit.value.value, exit.value.thread));
      // A cancel is not a failed attempt.
      if (exit.cause.reasons.some((r) => r._tag === "Interrupt")) return exit;
      return Effect.succeed(attemptFailed(failureText(exit.cause)));
    }),
  );
};

// The name of a step's nth attempt, after the pause before a retry, which is journaled as `<attempt>/wait` so a replay
// does not wait again.
const nextAttempt = (name, n, node) => {
  if (n === 1) return Effect.succeed(name);
  const attempt = `${name}/attempt-${n}`;
  if (!node.retryDelay) return Effect.succeed(attempt);
  return Effect.as(step(`${attempt}/wait`, { returns: Schema.String }, Effect.as(Effect.sleep(node.retryDelay), node.retryDelay)), attempt);
};

const agentBrief = (flow, node, ctx, message) => {
  const exits = node.exits
    .map((x) => `- \`${x.id}\`: ${x.name}${x.description ? `. ${x.description}` : ""}`)
    .join("\n");
  return [
    render(node.prompt, ctx, message),
    message ? `## Incoming message\n\n${message}` : "",
    `## How to finish\n\nThis is step "${node.name}" of the flow "${flow.name}". When done, submit your result as JSON` +
      ` \`{ "exit": <one exit id>, "message": <what the next step needs: outcome, evidence, file paths> }\`.` +
      ` Exits:\n${exits}` +
      `\n\nIf you created or changed something people can open (a file, a screenshot, a pull request, a work item, a comment),` +
      ` end the message with one line per item: \`Produced: <absolute path or URL>\`. Do not create anything just to list it.`,
  ]
    .filter(Boolean)
    .join("\n\n");
};

const makeBody = (flow, defs) =>
  Effect.fn(function* (payload) {
    const input = {};
    for (const field of flow.inputs) input[field.id] = payload[field.id] ?? field.default ?? "";
    const ctx = { input, nodes: {}, threads: {}, visits: new Map(), arrivals: new Map(), worktree: payload.worktree };
    const byId = new Map(flow.nodes.map((n) => [n.id, n]));
    const targetsOf = (id, exit) => flow.edges.filter((e) => e.from === id && e.exit === exit).map((e) => e.to);
    const sourcesOf = (joinId) => [...new Set(flow.edges.filter((e) => e.to === joinId).map((e) => e.from))];

    // Step name: node id, "@path" inside parallel branches, "#n" from the second visit on.
    const stepName = (id, path) => {
      const key = `${id}@${path}`;
      const n = (ctx.visits.get(key) ?? 0) + 1;
      ctx.visits.set(key, n);
      return `${id}${path ? `@${path}` : ""}${n > 1 ? `#${n}` : ""}`;
    };

    const runNode = (node, message, path) =>
      Effect.gen(function* () {
        const name = stepName(node.id, path);
        switch (node.kind) {
          case "agent": {
            const options = {
              brief: agentBrief(flow, node, ctx, message),
              returns: Schema.Struct({ exit: Schema.Literals(node.exits.map((x) => x.id)), message: Schema.String }),
            };
            const thread = node.continueThreadOf ? ctx.threads[node.continueThreadOf] : undefined;
            if (thread) options.thread = thread;
            else {
              options.project = render(flow.project, ctx, message);
              const model = node.model ?? flow.model;
              if (model) options.model = model;
              if (node.interactionMode) options.interactionMode = node.interactionMode;
              const runtimeMode = node.runtimeMode ?? DEFAULT_RUNTIME_MODE;
              if (runtimeMode) options.runtimeMode = runtimeMode;
              if (node.workspace) options.workspace = node.workspace;
              else if (ctx.worktree) options.workspace = { type: "existing_worktree", worktreePath: ctx.worktree };
              options.title = `${flow.name}: ${node.name}`;
            }
            if (node.timeout) options.timeout = node.timeout;
            const attempts = 1 + (node.retries ?? 0);
            const failedExit = !node.exits.some((x) => x.id === "failed") && targetsOf(node.id, "failed").length > 0;
            // Retries and the failed exit (#74). Each attempt that may fail without pausing the run goes through `tryAgent`,
            // which journals how it ended, so a replay returns that and never runs a finished attempt again. The last
            // attempt with no failed exit wired runs bare, as every attempt did before: its failure pauses the run, and a
            // resume runs it again. A node with neither runs exactly as it always has, under the same step names.
            for (let n = 1; ; n++) {
              const attempt = yield* nextAttempt(name, n, node);
              if (n === attempts && !failedExit) {
                const done = yield* agent(attempt, options);
                ctx.threads[node.id] = done.thread;
                return { exit: done.value.exit, message: clip(done.value.message) };
              }
              const outcome = yield* tryAgent(attempt, options);
              if (outcome.ok) {
                ctx.threads[node.id] = outcome.thread;
                return { exit: outcome.exit, message: clip(outcome.message) };
              }
              if (n === attempts)
                return { exit: "failed", message: clip(`"${node.name}" failed after ${n === 1 ? "1 attempt" : `${n} attempts`}: ${outcome.error}\n\n---\n${message}`) };
            }
          }
          case "human": {
            const answer = yield* ask(name, {
              title: render(node.title, ctx, message),
              choices: node.choices.map((c) => ({
                value: c.id,
                description: c.description ? `${c.name}: ${c.description}` : c.name,
                ...(c.requireReason ? { requireReason: true } : {}),
              })),
              data: { flow: flow.id, node: node.id, message },
              ...(node.timeout ? { timeout: node.timeout } : {}),
            });
            if (Option.isNone(answer)) {
              if (targetsOf(node.id, "timeout").length) return { exit: "timeout", message };
              return yield* stop(`"${node.name}" was not answered in time`);
            }
            const { choice, reason } = answer.value;
            return { exit: choice, message: reason ? `${reason}\n\n---\n${message}` : message, reason: reason ?? "" };
          }
          case "command": {
            const command = render(node.command, ctx, message);
            const cwd = (node.cwd ? render(node.cwd, ctx, message) : ctx.worktree ?? render(flow.project, ctx, message)) || undefined;
            // A non-zero exit code is retried (#74): attempts after the first are `<step>/attempt-<n>`; the last one's code picks the exit.
            const attempts = 1 + (node.retries ?? 0);
            for (let n = 1; ; n++) {
              const attempt = yield* nextAttempt(name, n, node);
              const result = yield* step(
                attempt,
                { returns: Schema.Struct({ code: Schema.Number, output: Schema.String }) },
                Effect.promise(() => runShell(command, cwd)),
              );
              if (result.code !== 0 && n < attempts) continue;
              // The result first, so dialogs and later steps see it before the script (#377). The exit code line keeps its
              // own line, even with no output, so rules matching `\nexit code <n>\n` still match.
              const own = `${result.output.replace(/\n+$/, "")}\n\nexit code ${result.code}${n > 1 ? ` (attempt ${n} of ${attempts})` : ""}\n$ ${command}`;
              return {
                exit: result.code === 0 ? "pass" : "fail",
                // With passMessage (#403) a non-empty incoming message follows below a `---` line, as below a human answer's
                // reason, clipped like an agent's message so a loop through this step can't grow it past the cap.
                message: node.passMessage && message ? clip(`${own}\n\n---\n${message}`) : own,
              };
            }
          }
          case "condition": {
            const visit = (ctx.arrivals.get(node.id) ?? 0) + 1;
            ctx.arrivals.set(node.id, visit);
            // The rules run inside the step, so a pattern that times out fails this step, and a replay reads the journaled exit.
            const pick = () => {
              const rule = node.rules.find(
                (r) => (r.fromVisit === undefined || visit >= r.fromVisit) && (r.matches === undefined || matchesWithin(r.matches, message, r.name)),
              );
              return rule ? rule.exit : "otherwise";
            };
            const exit = yield* step(name, { returns: Schema.String }, Effect.try({ try: pick, catch: (error) => error }));
            return { exit, message };
          }
          case "subflow": {
            // A required input the caller has no value for takes the subflow's default, as a run's start does (#282).
            // The same rule as withDefaults in src/model/inputs.ts, which this file can't import; keep the two in step.
            // test/missing-input.test.ts runs both over the same cases.
            // A mapped input (#410) is rendered in this flow's context and wins over an input of the same id passed by name.
            const passed = { ...ctx.input };
            for (const [id, template] of Object.entries(node.inputs ?? {})) passed[id] = render(template, ctx, message);
            for (const field of FLOWS[node.flow].inputs) if (field.required && !passed[field.id] && field.default) passed[field.id] = field.default;
            const ended = yield* invoke(name, defs[node.flow], { ...passed, message, ...(ctx.worktree ? { worktree: ctx.worktree } : {}) });
            if (ended.outcome !== "completed") return yield* stop(`subflow "${node.name}" ${ended.outcome}: ${ended.reason}`);
            return { exit: ended.value.ending, message: ended.value.message };
          }
        }
        return yield* Effect.die(new Error(`unknown node kind ${node.kind}`));
      });

    // Follows one branch until it ends, reaches a join, or fans out.
    const walk = (startId, message, path, from) =>
      Effect.gen(function* () {
        let id = startId;
        let input = message;
        let prev = from;
        while (true) {
          const node = byId.get(id);
          if (node.kind === "join") return [{ kind: "join", join: id, from: prev, message: input }];
          if (node.kind === "end") {
            yield* step(stepName(id, path), { returns: Schema.String }, Effect.succeed(input));
            return [{ kind: "end", node: id, message: input }];
          }
          const result = yield* runNode(node, input, path);
          ctx.nodes[id] = result;
          if (!exitsOf(flow, node).some((x) => x.id === result.exit))
            return yield* stop(`"${node.name}" chose unknown exit "${result.exit}"`);
          const targets = targetsOf(id, result.exit);
          if (targets.length === 0) return [{ kind: "dead", node: id, exit: result.exit }];
          if (targets.length > 1) return yield* fork(targets, result.message, path, id);
          prev = id;
          id = targets[0];
          input = result.message;
        }
      });

    // Runs targets in parallel, then fires every join whose sources have all delivered.
    const fork = (targets, message, path, from) =>
      Effect.gen(function* () {
        let arrivals =
          targets.length === 1
            ? yield* walk(targets[0], message, path, from)
            : (yield* Effect.all(
                targets.map((t, i) => walk(t, message, path ? `${path}.${i}` : `${i}`, from)),
                { concurrency: "unbounded" },
              )).flat();
        while (true) {
          const ready = [...new Set(arrivals.filter((a) => a.kind === "join").map((a) => a.join))].find((j) =>
            sourcesOf(j).every((s) => arrivals.some((a) => a.kind === "join" && a.join === j && a.from === s)),
          );
          if (!ready) return arrivals;
          const taken = sourcesOf(ready).map((s) => arrivals.find((a) => a.kind === "join" && a.join === ready && a.from === s));
          arrivals = arrivals.filter((a) => !taken.includes(a));
          const combined = taken
            .map((a) => `## From ${byId.get(a.from).name}\n\n${a.message}`)
            .join("\n\n");
          yield* step(stepName(ready, path), { returns: Schema.String }, Effect.succeed(combined));
          ctx.nodes[ready] = { exit: "output", message: combined };
          arrivals = [...arrivals, ...(yield* fork(targetsOf(ready, "output"), combined, path, ready))];
        }
      });

    yield* title(`${flow.name}: ${runSubject(flow, input)}`);
    if (flow.worktree && !ctx.worktree && input.project) {
      // Starts from the fetched remote default branch so a stale checkout does not leak in; an explicit base wins.
      // .env is gitignored, so git does not carry it; without it a private registry install fails. It is copied only when the
      // project's project.json (in its main checkout, as home.ts copiesEnv reads it) sets "copyEnv": true (#133).
      // The flag is read with node, the same test as copiesEnv: top-level copyEnv === true, and a missing, unreadable or
      // invalid file is off. The project is a run input, so the compiler cannot decide it. With no node on PATH nothing is copied.
      // Its stderr is dropped: the step's output is stdout then stderr, and its last line must be the worktree folder.
      // The base reaches the shell as one single-quoted word after `--`, so it never runs or reads as an option.
      // This check only gives a clear stop; like two-axis-review, it refuses every control character.
      if (input.base && input.base !== "HEAD" && (/^\s*-/.test(input.base) || !input.base.trim() || /[\x00-\x1f\x7f]/.test(input.base)))
        return yield* stop(`base is not a ref: ${JSON.stringify(input.base)}`);
      const base = input.base && input.base !== "HEAD" ? shQuote(input.base) : '"$(git fetch -q origin 2>/dev/null && git rev-parse -q --verify origin/HEAD >/dev/null && echo origin/HEAD || echo HEAD)"';
      const made = yield* step(
        "worktree",
        { returns: Schema.Struct({ code: Schema.Number, output: Schema.String }) },
        Effect.promise(() =>
          runShell(
            `dir="\${AGENTFLOWS_WORKTREES:-$HOME/.agentflows/worktrees}/$(basename "$PWD")-$(date +%Y%m%d-%H%M%S)-$$" && git worktree add -q -b "flows/$(basename "$dir")" -- "$dir" ${base} && { node -e 'try{process.exit(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))?.copyEnv===true?0:1)}catch{process.exit(1)}' "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.agentflows/project.json" 2>/dev/null && for f in .env .env.local; do [ -f "$f" ] && cp "$f" "$dir/"; done; echo "$dir"; }`,
            input.project,
          ),
        ),
      );
      if (made.code !== 0) return yield* stop(`could not create a worktree: ${made.output}`);
      ctx.worktree = made.output.trim().split("\n").pop();
    }
    const arrivals = yield* fork(flow.start, payload.message ?? "", "", undefined);
    const starved = arrivals.find((a) => a.kind === "join");
    if (starved) return yield* stop(`join "${byId.get(starved.join).name}" never got input from every source`);
    const end = arrivals.find((a) => a.kind === "end");
    if (!end) return yield* stop("the flow finished without reaching an end node");
    const ownWorktree = flow.worktree && ctx.worktree !== payload.worktree;
    return { ending: end.node, message: ownWorktree ? `${end.message}\n\nWorktree: ${ctx.worktree}` : end.message };
  });

// What the run is about: required inputs, and optional ones that differ from their defaults (a PR link reads "PR #n"), then
// the project folder. A required input counts even when its default stood in, since that default is the value the run uses (#282).
const runSubject = (flow, input) => {
  const short = (id, value) => {
    const pr = /\/pull\/(\d+)/.exec(value) ?? (id === "pr" && /^#?(\d+)$/.exec(value));
    if (pr) return `PR #${pr[1]}`;
    const line = value.trim().split("\n")[0];
    return line.length > 60 ? `${line.slice(0, 57)}...` : line;
  };
  const parts = flow.inputs
    .filter((i) => i.id !== "project" && input[i.id] && (i.required || input[i.id] !== (i.default ?? "")))
    .map((i) => short(i.id, String(input[i.id])));
  if (input.project) parts.push(String(input.project).split("/").filter(Boolean).pop());
  return parts.join(" · ") || "run";
};

const DEFS = {};
for (const id of ORDER) {
  const flow = FLOWS[id];
  const fields = { message: Schema.optional(Schema.String), worktree: Schema.optional(Schema.String) };
  for (const input of flow.inputs) fields[input.id] = input.required ? Schema.String : Schema.optional(Schema.String);
  DEFS[id] = workflow(
    id === ORDER[ORDER.length - 1] ? PREFIX : `${PREFIX}--${id}`,
    {
      version: flow.version,
      payload: Schema.Struct(fields),
      returns: Schema.Struct({ ending: Schema.String, message: Schema.String }),
    },
    makeBody(flow, DEFS),
  );
}
