// The journal's `by` on a `permission_answered` line: who answered it. The runner writes these and the canvas reads them.
// Otherwise `by` is the runtime mode that approved the request. Journals already on disk carry these words, so they stay
// as they are: test/transcript-view.test.ts writes them out as literals to catch a rename.

/** The runner answered for its own submit_output tool (#273). */
export const BY_RUNNER = "agentflows";
/** A person answered the step's question. */
export const BY_PERSON = "person";
