// The reasoning effort model option: one id in flow files, mapped by meaning onto each agent's own.

/** The option id a flow file stores a reasoning effort under (T3's name for it); a run maps it onto the agent's own. */
export const EFFORT_ID = "reasoning_effort";
/** Option ids that mean a reasoning effort on different agents. */
export const EFFORT_IDS = ["effort", EFFORT_ID];
/** The reasoning effort option among `options`, under whichever id the agent uses. */
export const effortOption = <T extends { id: string }>(options: T[] | undefined) => options?.find((o) => EFFORT_IDS.includes(o.id));
