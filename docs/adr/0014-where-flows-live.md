# Where flows live

Status: accepted. v2 decision 11, confirmed by Adam before 2026-12-02 (recorded in the v2 decision log).
Replaces: v2 11.

v2 kept flows in a `flows/` folder under one Flows root that is set at startup, rather than moving to a per-project folder or `~/.flows/`. No other v2 decision depended on the layout, and a different layout is a product choice with its own migration. The root later became the user data folder (`--root`, `AGENTFLOWS_HOME`, default `~/.agentflows`). Flows now come from three layers: the package's built-in flows, personal flows in the data folder and a project's committed `.agentflows/flows`. A project flow can't take a built-in or personal id (#129). SPEC 2 and `docs/per-project.md` describe the layout.

**Consequences**
- Users' flow files and scripts build on these locations, so moving them needs a migration.
