// Every git a test spawns, directly or through the code under test, inherits this env,
// so a contributor's global or system git config (commit signing, hooks, identity) can't change results.
// Import it first in any test file that runs git.
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = "agentflows-test";
process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = "test@example.invalid";
