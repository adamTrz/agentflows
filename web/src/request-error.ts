// What the page says when a request to the Flows server fails. A dropped connection or an answer
// that isn't JSON surfaces as browser text such as "Failed to fetch" or "Unexpected token '<'",
// which says nothing to the reader, so it goes behind a details toggle and a plain message is
// shown instead (#259). The server's own refusal text is written for people, so it is shown as is.
// This module stays free of React so the tests can load it under `node --test`.

/**
 * An error as the page shows it: a plain message, and the raw text that goes behind Details, if any. `message` is
 * only ever text this module or the server wrote for people, never a caught error's own text, so a toast or a
 * tooltip, which has no room for Details, may show it alone.
 */
export type ShownError = { message: string; detail?: string };

/** A failed request, already in plain words. `api.ts` throws only these. */
export class RequestError extends Error {
  readonly detail?: string;
  constructor(message: string, detail?: string) {
    super(message);
    this.name = "RequestError";
    if (detail) this.detail = detail;
  }
}

const raw = (e: unknown) => (e instanceof Error ? e.message || e.name : String(e));
const statusLine = (status: number, statusText: string) => `HTTP ${status}${statusText ? ` ${statusText}` : ""}`;

/** `fetch` itself threw: the server is down, the network dropped, or the browser blocked the call. */
export const unreachable = (cause: unknown) =>
  new RequestError("The Flows server could not be reached. Check that agentflows serve is still running, then try again.", raw(cause));

/** The server answered, but not with JSON: a proxy's error page, or an answer cut short. */
export const unreadable = (status: number, statusText: string, cause: unknown) =>
  new RequestError("The Flows server's answer could not be read. Try again; if it keeps happening, restart agentflows serve.", `${statusLine(status, statusText)}: ${raw(cause)}`);

/** The server refused the request. Its `error` text is shown as is; without one, the status goes behind Details. */
export const refusal = (status: number, statusText: string, error: unknown) =>
  typeof error === "string" && error.trim() ? new RequestError(error) : new RequestError("The Flows server refused the request and did not say why.", statusLine(status, statusText));

/** Any caught error as the page shows it. Anything but a RequestError is unexpected, so its text goes behind Details. */
export function shown(e: unknown): ShownError {
  if (e instanceof RequestError) return e.detail ? { message: e.message, detail: e.detail } : { message: e.message };
  return { message: "Something went wrong. Try again.", detail: raw(e) };
}
