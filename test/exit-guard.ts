// Loaded into every test file's process by `npm test` (--import). Once a file's last test and its hooks have ended,
// the process should exit by itself; if something keeps it alive (a timer, a server, a child process), node --test
// waits on it forever, prints nothing past that file, and the CI job dies at its time limit (#562). This fails the
// file instead, naming it and what holds it open. The timer is unref'd, so it never keeps a process alive itself.
// Loaded before the test file, this hook runs before the file's own root `after` hooks, so the 30 s also covers them:
// a file whose teardown takes longer would fail as if it leaked. The longest now takes well under a second (#568).
import { writeSync } from "node:fs";
import { relative } from "node:path";
import { after } from "node:test";

const GRACE_MS = 30_000;

after(() => {
  setTimeout(() => {
    const file = relative(process.cwd(), process.argv[1]);
    // Written synchronously: stderr is a pipe to node --test, and an async write may not reach it before the exit. A
    // write that throws (a full or closed pipe) still exits, so the file never hangs.
    try {
      writeSync(2, `${file} is still running ${GRACE_MS / 1000} s after its last test, held open by: ${process.getActiveResourcesInfo().join(", ")}\n`);
    } finally {
      process.exit(1);
    }
  }, GRACE_MS).unref();
});
