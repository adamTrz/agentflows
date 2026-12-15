# The simulator runs the same generated file

Status: accepted. Adam, 2026-12-15: "yes agree to all" (chat in the progressive-disclosure research thread, replying to a question that named this decision).
Replaces: D4.

The simulator runs the exact compiled workflow file against a scripted host, with agents answering from a sim file and Human steps waiting for the canvas, instead of a separate model of how flows behave. Tests, demos and token-free tries then can't drift from real runs: step names, joins and loops are the ones the runner and T3 see. A "simpler" simulator that skips the compiled file would lose that.
