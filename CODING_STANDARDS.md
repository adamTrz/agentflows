# Coding standards

Read during review.

- **User-facing text**: every label, status and error shown in the UI says what happened and why, in plain words. Internal ids (`standards@0`, node ids, raw JSON, stack traces) stay behind a details toggle.
- **Run identity**: anything listing runs shows what the run worked on (PR, ticket or problem) and why it ended.
- **Flow inputs**: an input is required only when the flow cannot start without it.
- **Shared styles**: dialogs reuse the existing dialog classes in `web/src/styles.css`; file paths render in the monospace font.
