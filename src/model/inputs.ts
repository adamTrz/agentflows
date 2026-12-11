// The inputs of a run before it starts, for the CLI's `sim` and `start` and the server's run route: the defaults that stand
// in for required inputs (#282), then the check that a run has every required input (#192), since a run that lacks one
// would only pause at its first step with a raw SchemaError.
import type { Flow } from "./flow.ts";

/**
 * `input` with each required input that has no value (missing or empty) set to its default, so that `required` with a
 * `default` means required, with a fallback (#282). The run's payload schema decodes a required input before the
 * interpreter reads its default, so the default goes into the payload before the run starts. Optional inputs are left
 * out: the interpreter already falls back to their defaults. The interpreter's subflow call (src/runtime/interpreter.ts,
 * `case "subflow"`) repeats this rule, since it can't import; keep the two in step. test/missing-input.test.ts runs both
 * over the same cases.
 */
export function withDefaults(flow: Pick<Flow, "inputs">, input: Record<string, string>): Record<string, string> {
  const filled = { ...input };
  for (const i of flow.inputs) if (i.required && !filled[i.id] && i.default) filled[i.id] = i.default;
  return filled;
}

/**
 * Why a run of `flow` on `input` can't start: the required inputs it lacks, by id (an empty value counts as missing), or
 * undefined when it has them all. Pass `input` through `withDefaults` first, so only a required input with no default
 * and no value is refused. `cli` names the flow by id and adds the `--input` flags that supply them.
 */
export function missingInputs(flow: Pick<Flow, "id" | "name" | "inputs">, input: Record<string, string>, as: "cli" | "api" = "api"): string | undefined {
  const missing = flow.inputs.filter((i) => i.required && !input[i.id]).map((i) => i.id);
  if (!missing.length) return undefined;
  const which = `${missing.length > 1 ? "inputs" : "input"} ${missing.map((id) => `"${id}"`).join(", ")}`;
  return as === "cli" ? `${flow.id} needs the ${which} (${missing.map((id) => `--input ${id}=<value>`).join(" ")})` : `${flow.name} needs the ${which}.`;
}
