// The API token (#130): every `agentflows serve` makes a new random one and writes it to `<data>/server.token`, readable
// only by the user. The page gets it from the URL serve prints (`/#token=…`); the CLI and the Copilot extension read the
// file. Without it, any process on the machine could start runs or answer Human steps through the API.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, existsSync, fchmodSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";

export const tokenFile = (dataDir: string) => join(dataDir, "server.token");

/** 32 random bytes, URL-safe, so it fits a URL fragment and a query parameter as is. */
export const newToken = () => randomBytes(32).toString("base64url");

/** Writes `text` at 0600: to a fresh file first, then renamed over the old one, so no reader sees it half written or with other modes. */
export function writePrivate(file: string, text: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "wx", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
  return file;
}

/** Writes the token at 0600, as writePrivate does. */
export const writeToken = (dataDir: string, token: string) => writePrivate(tokenFile(dataDir), `${token}\n`);

/**
 * A link to a run that carries the token, on the same host as the link serve prints, so a click opens a fresh tab
 * that can read the API. The page takes `?token=` out of the fragment as it does `#token=`.
 */
export const runLink = (port: number, token: string, runId: string) => `http://127.0.0.1:${port}/#/run/${encodeURIComponent(runId)}?token=${token}`;

/** The token a running serve wrote to this data folder, or null when there is none. */
export function readToken(dataDir: string): string | null {
  const file = tokenFile(dataDir);
  return existsSync(file) ? readFileSync(file, "utf8").trim() || null : null;
}

/** Compares in constant time; hashing first makes both sides the same length, so the length leaks nothing either. */
export function sameToken(given: string, token: string) {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(given), digest(token));
}

/** The GET routes the page cannot send a header to: the run's event stream, and output files shown as images, videos and links. */
const HEADERLESS = /^\/api\/(?:file|runs\/[^/]+\/events)$/;

/** The token a request carries: `Authorization: Bearer <token>`, or `?token=` on a GET to a route in HEADERLESS. */
export function tokenOf(req: Pick<IncomingMessage, "method" | "headers">, url: URL): string | null {
  const auth = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.authorization ?? "")?.[1];
  if (auth) return auth;
  return req.method === "GET" && HEADERLESS.test(url.pathname) ? url.searchParams.get("token") : null;
}
