import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Flow, ModelSelection } from "./flow.ts";
import { validateFlow, type Issue } from "./validate.ts";

type OptionDescriptor = { id: string; type?: "select" | "boolean"; options?: { id: string }[] };
type CachedModel = { slug: string; capabilities?: { optionDescriptors?: OptionDescriptor[] } };
type ProviderCache = {
  version?: string | null;
  models?: CachedModel[];
  /** T3 sets this when the list may be missing models the account can use. */
  modelsIncomplete?: boolean;
  /** Models T3 knows but the installed provider is too old to run. */
  updateRequiredModels?: { slug: string; minVersion?: string }[];
};

/**
 * Whether T3 is set up here for `check`: a T3 CLI is configured, or T3 has written at least one provider cache.
 * Without either, a user runs flows only on the Flows runner, so `check` skips T3's model lists (#190).
 */
export function t3SetUp(cacheDir: string, t3Cli = process.env.AGENTFLOWS_T3_CLI): boolean {
  if (t3Cli) return true;
  try {
    return readdirSync(cacheDir).some((f) => f.endsWith(".json"));
  } catch {
    return false;
  }
}

/**
 * Checks each model selection in a flow against T3's provider caches (`<cacheDir>/<instanceId>.json`).
 * Skips a flow that fails `validateFlow`, whose selections may be malformed.
 * Reads files, so it runs in the CLI, not in the browser.
 */
export function checkModels(flow: Flow, cacheDir: string): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  if (validateFlow(flow).length) return { errors, warnings };
  const check = (selection: ModelSelection, path: string) => {
    const file = join(cacheDir, `${selection.instanceId}.json`);
    let cache: ProviderCache;
    try {
      cache = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return warnings.push({
        code: "model_cache_missing",
        path,
        message: `Could not read T3's model list for ${selection.instanceId} (${file}), so "${selection.model}" was not checked.`,
      });
    }
    const models = cache.models ?? [];
    const model = models.find((m) => m.slug === selection.model);
    const tooNew = cache.updateRequiredModels?.find((m) => m.slug === selection.model);
    if (!model && tooNew)
      return errors.push({
        code: "model_update_required",
        path,
        message: `"${selection.model}" needs ${selection.instanceId} ${tooNew.minVersion ?? "a newer version"} or newer; T3 has ${cache.version ?? "an older one"}. Update it, or pick another model.`,
      });
    // ACP providers such as Copilot list only a "default" stand-in; their real models appear per session.
    const placeholder = models.length > 0 && models.every((m) => m.slug === "default");
    if (!model && (cache.modelsIncomplete || placeholder))
      return warnings.push({
        code: "model_unlisted",
        path,
        message: `T3's model list for ${selection.instanceId} is incomplete and has no "${selection.model}", so it was not checked.`,
      });
    if (!model)
      return errors.push({
        code: "unknown_model",
        path,
        message: `T3 lists no model "${selection.model}" for ${selection.instanceId}. Valid models: ${models.map((m) => m.slug).join(", ") || "none"}.`,
      });
    const descriptors = model.capabilities?.optionDescriptors ?? [];
    selection.options?.forEach((option, j) => {
      const descriptor = descriptors.find((d) => d.id === option.id);
      if (!descriptor)
        return errors.push({
          code: "unknown_option",
          path: `${path}.options[${j}].id`,
          message: `${selection.model} has no "${option.id}" setting. Its settings: ${descriptors.map((d) => d.id).join(", ") || "none"}.`,
        });
      const values = (descriptor.options ?? []).map((o) => o.id);
      if (descriptor.type === "select" && !values.includes(String(option.value)))
        errors.push({
          code: "unknown_option_value",
          path: `${path}.options[${j}].value`,
          message: `"${option.value}" is not a valid ${option.id} for ${selection.model}. Valid values: ${values.join(", ")}.`,
        });
    });
  };
  if (flow.model) check(flow.model, "model");
  // A node that continues a thread runs on that thread's model; readiness flags any model set on it.
  flow.nodes.forEach((node, i) => {
    if (node.kind === "agent" && node.model && !node.continueThreadOf) check(node.model, `nodes[${i}].model`);
  });
  return { errors, warnings };
}
