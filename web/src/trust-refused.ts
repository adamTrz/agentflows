// What the Start dialog shows when its "Trust and start" is refused (#165). Free of React so `node --test` can load it.
import type { TrustAsk } from "../../src/model/trust.ts";
import { shown, type ShownError } from "./request-error.ts";

/**
 * A refused `POST /api/trust`: when the files changed since the dialog listed them (saving the flow first changes its
 * own file), the server sends the fresh list, so the dialog shows that list with a reason; any other refusal is shown as is.
 */
export function trustRefused(e: unknown): { trust: TrustAsk | null; error: ShownError } {
  const fresh = (e as { trust?: TrustAsk }).trust ?? null;
  if (!fresh) return { trust: null, error: shown(e) };
  return {
    trust: fresh,
    error: { message: "Nothing started: the project's files changed since this list was shown (saving the flow changes its file). Read the list again, then pick Trust and start." },
  };
}
