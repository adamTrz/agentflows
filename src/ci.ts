/** True when CI is set to anything but empty, "0", "false" or "no", so `CI=0 npm run verify` counts as a dev machine. */
export const isCI = (env: NodeJS.ProcessEnv = process.env) => !["", "0", "false", "no"].includes((env.CI ?? "").trim().toLowerCase());
