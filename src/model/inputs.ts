// The inputs of a run before it starts, for the run-start module (src/runs/start-run.ts): the defaults that stand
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
 * Why a run of `flow` on `input` can't start: the required inputs it lacks, by id (an empty value counts as missing),
 * and the message that names them; undefined when it has them all. Pass `input` through `withDefaults` first, so only a
 * required input with no default and no value is refused. The CLI adds the `--input` flags that supply them (#367).
 */
export function missingInputs(flow: Pick<Flow, "name" | "inputs">, input: Record<string, string>): { missing: string[]; message: string } | undefined {
  const missing = flow.inputs.filter((i) => i.required && !input[i.id]).map((i) => i.id);
  if (!missing.length) return undefined;
  const which = `${missing.length > 1 ? "inputs" : "input"} ${missing.map((id) => `"${id}"`).join(", ")}`;
  return { missing, message: `${flow.name} needs the ${which}.` };
}
