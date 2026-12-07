# PROTOTYPE: README diagram options

Throwaway. Four ways to show flows at the top of the root README, mocked up as GitHub renders them (~830px column, light and dark). Open `index.html` in a browser; no build step.

- `img/a-*.svg`: Mermaid renders of `img/a-*.mmd` (`@mermaid-js/mermaid-cli@11`, `img/mermaid-config.json`).
- `img/b-*.svg`, `img/c-*.svg`: written by `node gen.mjs`.
- `img/d-run-*.png`: cropped screenshots of a simulated `two-axis-review` run.
