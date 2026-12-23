// Starts the server on the fake `t3` CLI, which lists one open run a moment late, and closes it as soon as it listens,
// before the server's first look at the open runs ends. Usage: node serve-and-close.ts <root> <calls file>.
// The process must then exit by itself: a run watched after the close would keep it alive (#562).
import { once } from "node:events";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { openHome } from "../../src/home.ts";
import { startServer } from "../../src/server/server.ts";

const [root, calls] = process.argv.slice(2);
const repo = new URL("../..", import.meta.url).pathname;
cpSync(join(repo, "flows"), join(root, "flows"), { recursive: true });
process.env.FAKE_T3_CALLS = calls;
const server = startServer({ home: openHome(root), token: "test-token", port: 0, workflowsDir: null, t3Cli: [process.execPath, join(repo, "test", "fake-t3.ts")], notify: () => {} });
await once(server, "listening");
server.close();
