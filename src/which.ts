// Finding a command on PATH, as the shell's `command -v` does: the first executable file of that name.
// shortcut: src/runner/agents.ts keeps its own copy (`runnable`, `onPath`) since it is a one-way door file; move it here when that file next changes.
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/** Whether `file` is an executable file. */
export const runnable = (file: string) => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** What `command -v` prints for `command` on `path`, or undefined when it is not there. */
export const which = (command: string, path = process.env.PATH) =>
  isAbsolute(command)
    ? runnable(command)
      ? command
      : undefined
    : (path ?? "")
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, command))
        .find(runnable);
