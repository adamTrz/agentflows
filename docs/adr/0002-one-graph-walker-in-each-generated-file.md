# One graph walker embedded in each generated file, not code generated per flow

Status: accepted. Adam, 2026-12-15: "yes agree to all" (chat in the progressive-disclosure research thread, replying to a question that named this decision).
Replaces: D3.

The generated workflow file embeds the flow JSON plus one small interpreter (`src/runtime/interpreter.ts`) that walks the graph, rather than turning each flow into its own `if`/`while` code. Flows have cycles, fan-out and joins, which are hard and fragile to generate as structured code, while a walker is small and replay-safe: the walk is a pure function of the graph and the journaled results.

**Consequences**
- Step names come from the walker (SPEC 3.3), and resume and T3 replay depend on them, so the interpreter is a one-way door (`docs/agents/workflow.md`, One-way doors).
