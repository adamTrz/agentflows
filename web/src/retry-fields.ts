// The agent inspector's retry fields (#211): `retries` and `retryDelay` (#74, #185). The limit is validation's own, so the
// field can't offer a count that saving then refuses.
import type { AgentNode } from "../../src/model/flow.ts";
import { MAX_RETRIES } from "../../src/model/validate.ts";

export { MAX_RETRIES };

/** The node's retries for the typed count: a whole number kept inside 0 to MAX_RETRIES; empty or 0 clears the field. */
export function retriesPatch(typed: string): Pick<AgentNode, "retries"> {
  const n = Math.trunc(Number(typed));
  if (!typed.trim() || !Number.isFinite(n) || n <= 0) return { retries: undefined };
  return { retries: Math.min(n, MAX_RETRIES) };
}

/** The node's delay between attempts; an empty box clears it. Validation checks the duration's wording. */
export const retryDelayPatch = (typed: string): Pick<AgentNode, "retryDelay"> => ({ retryDelay: typed.trim() || undefined });
