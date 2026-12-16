// The Flows runner's runShell. The compiler puts it in place of the exec version in runner output only, so T3
// output stays as it was. The command runs in its own process group, which is killed when the step is
// interrupted (a run cancel) or the timeout passes. RUNNER is set by src/runner/host.ts, which journals the group
// so a resumed runner can kill a group its dead predecessor left behind.
// shortcut: Ctrl-C or SIGTERM on a runner started by hand leaves its command running (only cancel.json, a timeout or a resume kills the group); add a SIGINT/SIGTERM handler that kills live groups when someone hits it.
// shortcut: SIGKILL with no TERM grace, so a killed git command can leave a lock behind; send SIGTERM and wait a moment first when that bites.
// shortcut: a process that leaves the group (setsid, a daemon) survives cancel and timeout; inherent to group kills.
// AGENTFLOWS_RUN_FILES names the run's own files folder (`<run folder>/files`, which may not exist yet), where a command
// can keep a file its agent steps read without asking (#478). T3 output has no such folder, so a command falls back.
// --- inline below ---
const runShell = (signal, files, command, cwd, timeout = "30 minutes") =>
  new Promise((resolve) => {
    const child = spawn("/bin/sh", ["-c", command], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, AGENTFLOWS_RUN_FILES: files } });
    if (child.pid) RUNNER.groupStarted(child.pid);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => (stdout = (stdout + d).slice(-8000)));
    child.stderr.setEncoding("utf8").on("data", (d) => (stderr = (stderr + d).slice(-8000)));
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {}
    };
    let killed = false;
    let timedOut = false;
    let timer;
    const arm = (left) =>
      (timer = setTimeout(() => (left > 2 ** 31 - 1 ? arm(left - (2 ** 31 - 1)) : ((timedOut = killed = true), kill())), Math.min(left, 2 ** 31 - 1)));
    arm(Duration.toMillis(timeout));
    const abort = () => ((killed = true), kill());
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    let ended = false;
    const done = (code) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (child.pid) RUNNER.groupEnded(child.pid);
      child.stdout.destroy();
      child.stderr.destroy();
      const output = `${stdout}${stderr}`.slice(-8000);
      const line = `[timed out after ${timeout}]`;
      resolve(timedOut ? { code: 1, output: output && !output.endsWith("\n") ? `${output}\n${line}` : output + line } : { code, output });
    };
    child.on("error", (e) => ((stderr += e.message), done(1)));
    child.on("close", (code) => done(code ?? 1));
    // A process that left the group can hold the pipes open, so a killed command ends shortly after its shell exits.
    child.on("exit", () => killed && setTimeout(() => done(1), 200));
  });

