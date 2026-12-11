# PROTOTYPE: run page right pane (#330), throwaway

Not product code; never merge this branch.

Question: where should a run's status, outcome and handoffs live on the run page, and how should they read?

Open `run-page-A.html`, `run-page-B.html`, `run-page-B2.html` or `run-page-C.html` in a browser; the bar at the bottom switches the sample run (finished with 3 handoffs, or running and waiting on you), narrows the pane, simulates a new handoff and links the variants. `node build.mjs` writes the four files.

- A: sectioned side pane.
- B: summary card plus one timeline.
- B2: B with expandable timeline entries.
- C: slim status strip under the header plus a tabbed pane.

Verdict (Adam, 2026-12-11): B2. A canvas click opens that step's entry and scrolls only the pane; Expand all and Collapse all; a step that ran more than once is one entry that lists each run; the Ended entry stays; no "Continue again" button in a handoff entry.

`screenshots/` holds the before and after captures of the real run page for the PR.
