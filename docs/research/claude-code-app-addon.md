# A Flows add-on inside the Claude Code app

Status: research, 2026-12-05. Nothing here is decided. Read only: no code written, no `serve` started, no mod loaded.

Question: can Flows have UI inside the Claude Code app (desktop app and CLI), as the Copilot canvas extension (`.github/extensions/agentflows/`, [D13](../../DECISIONS.md)) gives it in the GitHub Copilot app? Running flows on Claude Code through ACP, which v2 already does, is out of scope.

## Sources

- **The plugin API types Claude Code 2.1.335 ships.** Claude Code writes its "function hooks" plugin API (Anthropic calls these plugins *mods*) as TypeScript declarations when its bundled `plugin-authoring` skill loads: `types/claude-code.d.ts` (31,601 lines, first line `// Written by Claude Code 2.1.335.`), with `reference.md` and `examples/` beside it. On this machine they are in `/private/tmp/claude-501/bundled-skills/2.1.335/<hash>/plugin-authoring/`, which a restart clears. The installed CLI reports `2.1.335 (Claude Code)`. Citations `d.ts:<line>` and `ref.md:<line>` point into that copy. The header says **"EARLY ACCESS: this surface may change between releases without notice"** (`d.ts:4`). Anthropic also publishes these types at [anthropics/claude-code `mods/types/claude-code.d.ts`](https://github.com/anthropics/claude-code/blob/main/mods/types/claude-code.d.ts).
- **Anthropic's public docs**, fetched 2026-12-05: [plugins reference](https://code.claude.com/docs/en/plugins-reference), [plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces), [installing plugins](https://code.claude.com/docs/en/plugins/install), [mods overview](https://code.claude.com/docs/en/plugins/mods/overview), [mods interface](https://code.claude.com/docs/en/plugins/mods/interface), [mods reference](https://code.claude.com/docs/en/plugins/mods/reference), [mods API](https://code.claude.com/docs/en/plugins/mods/api), [desktop](https://code.claude.com/docs/en/desktop), [settings](https://code.claude.com/docs/en/settings), [MCP](https://code.claude.com/docs/en/mcp), [status line](https://code.claude.com/docs/en/statusline), [hooks](https://code.claude.com/docs/en/hooks), [VS Code](https://code.claude.com/docs/en/vs-code), [interactive connectors (support)](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude), and the Claude connector pages for MCP Apps ([getting started](https://claude.com/docs/connectors/building/mcp-apps/getting-started), [embedded sites](https://claude.com/docs/connectors/building/mcp-apps/embedded-sites)).
- **The MCP Apps spec**: [ext-apps `specification/2026-01-26/apps.mdx`](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx).
- **A static string count** in `/Applications/Claude.app` 18.35363.2 (`Contents/Resources/app.asar`). It is weak evidence and is used only where noted.
- **Our code**: `.github/extensions/agentflows/` (README, `lib.mjs`), `src/server/server.ts`, `DECISIONS.md`.

UNVERIFIED marks a claim that no primary source settled.

## 1. Extension points, and where each one draws

| Extension point | What it gives | CLI | Desktop (Code tab) | Source |
| --- | --- | --- | --- | --- |
| **Plugin** (`.claude-plugin/plugin.json`) | A package of skills, commands, agents, settings hooks, MCP servers (stdio or http), LSP servers, output styles, `userConfig`, a `bin/` folder put on the Bash tool's PATH, and experimental themes and monitors. It has no UI of its own; it carries everything below. | yes | yes (local sessions; not in WSL; over SSH a plugin's hooks may be left out) | [plugins reference](https://code.claude.com/docs/en/plugins-reference), [desktop](https://code.claude.com/docs/en/desktop) |
| **Mod** (plugin with `hooks/hooks.json` `{ "modules": [...] }`, a `register(on, options)` module) | Native UI: a **pane** (`$.ui.open` plus a `ui.render` hook on `Pane`), a band above the prompt (`AbovePrompt`), content on a tool call's row (`ToolUse`), a right-click menu row (desktop `ContextMenu`), a status line (`$.ui.status`), toasts (`$.ui.toast`), slash commands (`$.command.register`), tools the model calls (`$.tool.register`), timers, HTTP and processes. | yes | yes | `SKILL.md` table; `d.ts:5490-5580`; [mods overview](https://code.claude.com/docs/en/plugins/mods/overview), [mods reference](https://code.claude.com/docs/en/plugins/mods/reference) |
| **Desktop Browser pane** (`.claude/launch.json`) | Claude starts a dev server from `launch.json` and shows it in a Browser pane. An entry with a `url` and no command attaches to a server that is already running. | no | yes (macOS, Windows, Linux beta; not over SSH) | [desktop](https://code.claude.com/docs/en/desktop) |
| **MCP Apps** (`ui://` resources) | Sandboxed HTML under a tool call. | UNVERIFIED | UNVERIFIED for the Code tab; documented for Claude Desktop **chat**, claude.ai, Cowork and mobile | [support](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude), [MCP](https://code.claude.com/docs/en/mcp) |
| **`statusLine` setting** | One line of text from a shell command (JSON on stdin). | yes | UNVERIFIED | [status line](https://code.claude.com/docs/en/statusline) |
| **Settings hooks** | Shell, HTTP or prompt hooks on events. No UI. | yes | yes (local sessions) | [hooks](https://code.claude.com/docs/en/hooks), [desktop](https://code.claude.com/docs/en/desktop) |
| **Skills / slash commands** | `/plugin:skill` prompts. No UI. | yes | yes | [plugins reference](https://code.claude.com/docs/en/plugins-reference) |

More on mods:

- **Render sites by surface.** Per the [mods reference](https://code.claude.com/docs/en/plugins/mods/reference), `Pane`, `AbovePrompt` and `Spinner` draw in the terminal, desktop and VS Code. `BesidePrompt` draws in the fullscreen terminal and in desktop, and `Placed` in the terminal only. The types list four surfaces, `terminal`, `desktop`, `vscode` and `mobile`, each with its own element table (`d.ts:5498-5578`).
- **Versions.** Mods need CLI 2.1.287+, Desktop 2.1.286+ or the VS Code extension 2.1.299+. They do not draw under `claude -p` or the SDK, and an admin can block them with `allowManagedModsOnly` ([mods overview](https://code.claude.com/docs/en/plugins/mods/overview)).
- **Desktop app.** A mod installed from a terminal at user scope loads in the desktop app's local Code-tab session, and its `ui.render` hooks draw for the `desktop` surface (`ref.md:188`).

## 2. Can it show our `serve` page, or custom HTML with live updates?

**Desktop Browser pane: yes, as a whole page.** It is the only point found that shows a localhost web page inside the app. Per [desktop](https://code.claude.com/docs/en/desktop):

- `launch.json` fields are `runtimeExecutable`, `runtimeArgs`, `program`, `port`, `url`, `env`, `autoPort` and `autoVerify`.
- A localhost `url` must be the bare origin, with the port matching the entry.
- Admins can turn the browser off (`disableBrowserExternalNavigation`).
- The app bundle contains the string `launch.json` 11 times and `preview_start` 24 times. That is only consistent with this, not proof.
- UNVERIFIED: whether a plugin can open the pane itself. The docs show Claude's own tools and the user driving it.
- UNVERIFIED: whether the pane can open a deep link such as a run page, given the bare-origin rule.

**Mod pane: no web page, but a native redraw is possible.**

- **No webview element.** No surface's element table has an iframe or a webview. Terminal draws `Box`, `Text`, `Button`, `Input`, `Select`, `Link`, `Code`, `Markdown`, `Progress`, `Client`, `Raster` and `Image`. Desktop draws the shared nine plus `Svg`, `Client` and `Shader`, and VS Code has no `Client` (`d.ts:5498-5578`; the [mods interface](https://code.claude.com/docs/en/plugins/mods/interface) page says the same).
- **`Client` regions.** A `Client` region is drawn by a second module of the plugin, with the same element set minus `Client`, `Raster`, `Image` and `Progress`. It is capped at 20,000 nodes, 32 levels deep and 100,000 characters (`d.ts:1929-1936`, `d.ts:2031`).
- **`Svg`.** It takes an SVG document of up to 131,072 characters. `isInteractive: true` puts it in a "script-less sandboxed frame" for hover and SMIL, and never enables script (`d.ts:19067-19101`). So a Flows graph could be drawn as SVG on desktop, but not as our React app.
- **Pixels.** `$.ui.blit` repaints a `Raster` or swaps an `Image` source, up to 120 times a second, and its doc mentions "a module showing another program's pixels" (`d.ts:3124-3145`). `Raster` and `Image` exist only on the terminal surface, though, so streaming a headless browser's frames would be terminal-only. Running that browser is our job. Not a serious option.
- **Links.** A `Link` opens whatever the terminal or surface opens. On a remote surface, anything other than an `https:` URL is drawn as plain text (`d.ts:8397-8410`). The [mods interface](https://code.claude.com/docs/en/plugins/mods/interface) page says desktop and VS Code make a link clickable only for `https:` or `http://localhost:<port>`. So a "Open in Flows" link to `http://127.0.0.1:4747` is UNVERIFIED on desktop, since the docs name `localhost`.
- **Live updates.** `$.http.stream` reads a response piece by piece, "under every rule and limit `fetch` is under, its 4 MiB and its timeout too". Timeouts are 30 s by default and ten minutes at most (`d.ts:4886-4955`). Our serve has an SSE route, `/api/runs/<id>/events` (`src/server/server.ts:864`, `streamRun` at `:919`), so a pane could follow a run, but it must reconnect at least every ten minutes or 4 MiB. Polling `GET` with `$.clock.every` also works.
- **No sandbox.** Mods aren't sandboxed ([mods API](https://code.claude.com/docs/en/plugins/mods/api)). The hooks module has no DOM and no Node; it reaches out only through `$` (`d.ts:20-31`).

**MCP Apps: not for this.** These points, the first two from the spec and the rest from Claude's connector pages, back the existing rejection in DECISIONS.md D2 ("only below a tool call, needs a live session"):

- With no `_meta.ui.csp` the iframe gets `connect-src 'none'`, and the host must not allow undeclared domains.
- The app can call back only tools whose visibility includes `"app"`, and the only pushes are tool-input and tool-result notifications ([spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)).
- Claude loads views from `*.claudemcpcontent.com` and blocks embedded-site origins for a local server.
- `frameDomains` refuses IP addresses and private-network names and must be `https`.
- App tools and embedded sites need a remote server ([embedded sites](https://claude.com/docs/connectors/building/mcp-apps/embedded-sites), [getting started](https://claude.com/docs/connectors/building/mcp-apps/getting-started)).
- Our `127.0.0.1` page can't be framed without a public https tunnel.
- The Code tab's support is UNVERIFIED anyway. The bundle contains `text/html;profile=mcp-app` twice, which may be the chat side.

## 3. Starting `serve`, calling the API, acting through tools and commands

- **Start or stop `serve`.**
  - A plugin's stdio MCP server is a local process Claude Code starts with the plugin, so it can start serve detached as `lib.mjs` does ([MCP](https://code.claude.com/docs/en/mcp)).
  - A mod can call `$.process.run` (one shot, 30 s default, 10 min max) or `$.process.spawn`, which keeps a child for the session's life and kills it when the loop ends or the module unloads (`d.ts:4963-5018`). The block is marked "CLI only" (`d.ts:4958`). UNVERIFIED: whether that excludes the desktop app's local session or only cloud and SDK hosts.
  - A `launch.json` entry can run serve itself (`runtimeExecutable` `node`, `runtimeArgs` `["src/cli.ts","serve"]`, `port` 4747) ([desktop](https://code.claude.com/docs/en/desktop)).
  - Note: serve started this way is a child of the session, unlike the detached serve `lib.mjs` reuses.
- **Call the HTTP API.** An MCP server is ordinary Node, so it can reuse `httpClient` from `lib.mjs` unchanged. A mod uses `$.http.fetch`, which goes "through the host", allows http or https to whatever the host reaches unless an org web-fetch policy refuses it, and takes a 4 MiB body (`d.ts:4884-4929`).
- **Tools and slash commands.**
  - The Copilot actions (`list_flows`, `launch_flow`, `get_run`, `answer_human`, `cancel_run`, `validate_flow`, `edit_flow`) map one to one onto MCP tools in a plugin's MCP server, or onto `$.tool.register` tools in a mod. A mod's tool is listed as `mcp__<plugin>__<name>` and answered in a `tool.run` hook (`ref.md:434-450`).
  - Skills or `$.command.register` give `/flows:run`, `/flows:show <run>` and the like.
  - Runs still go to our runner, as D13 Q3 found for the canvas.

## 4. Compared with the Copilot canvas

| | Copilot canvas (`extension.mjs`) | Desktop Browser pane | Mod pane | Plugin MCP server + skills |
| --- | --- | --- | --- | --- |
| Shows our real UI (editor and run view) | yes, the serve URL | yes, the serve origin | no; native redraw only | no |
| Live run view | yes (the page's own SSE) | yes (same page) | yes, with reconnects (`$.http.stream`) | text only |
| Edit flows visually | yes | yes (UNVERIFIED in the pane) | no | no (`edit_flow` takes JSON) |
| Agent can drive flows | yes, canvas actions | no, needs the MCP server too | yes (`$.tool.register`) | yes |
| Add-on opens the pane itself | yes (`open()` returns the URL) | UNVERIFIED | yes (`$.ui.open`) | no |
| Works in the CLI | n/a | no | yes | yes |
| Works in VS Code | n/a | no | yes (no `Client`) | yes |
| Stability of the API | experimental (D13) | documented feature | early access (`d.ts:4`) | stable |

**What Claude Code can do that the canvas can't:**

- Draw in a terminal.
- Put a band above the prompt or a card on a tool row.
- Add a status line.
- Use one plugin for CLI, desktop and VS Code.

**What the canvas can do that Claude Code can't (from primary sources):**

- Open our page from the add-on in one call, with deep links (`runId`/`flowId`).
- Bundle actions and page as one unit.

## 5. Install and distribution

- **Marketplace.** Put `.claude-plugin/marketplace.json` (`name`, `owner`, `plugins[{ name, source }]`) in a GitHub repo. Sources can be a relative path, `github`, `git-subdir`, `url`, `archive`, `npm` or `command` ([plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces)). This repo could list a plugin folder.
- **Install from a terminal.** `/plugin install <name> --marketplace <owner>/<repo>`, or `claude plugin install …` from a shell (`ref.md:147`, `ref.md:176-180`).
- **Install from the desktop app.** `/plugin` "is not available" in the desktop app's Code tab. There it is "+ next to the prompt box, then Plugins, Add marketplace" (`ref.md:182-188`; [desktop](https://code.claude.com/docs/en/desktop)).
- **Shared scope.** A user-scope install is shared by the terminal, the desktop app's local sessions and VS Code ([plugins/install](https://code.claude.com/docs/en/plugins/install)).
- **A private repo** installs only where the machine already has a git credential for github.com (`ref.md:184`).
- **Repo-local.**
  - `extraKnownMarketplaces` and `enabledPlugins` in the project's `.claude/settings.json` offer the plugin to anyone who opens the repo, once they trust the folder ([settings](https://code.claude.com/docs/en/settings)).
  - `.claude/launch.json` is a project file. Checking it in gives everyone the Browser-pane entry, with no plugin needed.
  - `CLAUDE_CODE_PLUGIN_DIRS` and `--plugin-dir` are for development (`ref.md:130`).
- **Dock PATH.** The desktop app, like the Copilot one, may not see the shell's PATH, so the `cli` config problem from the Copilot README (and #78) likely carries over. UNVERIFIED.

## 6. Recommendation

1. **A Flows plugin: an MCP server plus skills, with a `launch.json` entry for the desktop app.** Effort **S–M**.
   - **MCP server.** A stdio server wraps `lib.mjs` (start-or-reuse serve, the seven actions as tools).
   - **Skills.** `/flows:run` and `/flows:show` skills.
   - **Desktop page.** A `.claude/launch.json` entry pointing at `http://localhost:4747` (attach, or start serve) gives the full editor and run view in the desktop Browser pane.
   - **Distribution.** A marketplace file in this repo distributes it, and `extraKnownMarketplaces` offers it in-repo.
   - **Reach.** CLI, desktop and VS Code get the tools; desktop also gets the page.
   - **Why it ranks first.** This is the closest match to the canvas, and it uses only documented, non-early-access features.
2. **Later, if CLI users want to watch runs: a mod pane.** Effort **M–L**.
   - **What it does.** A native run-status pane: steps, status, Human-step buttons that call `answer_human`, and an SVG graph on desktop. It follows `/api/runs/<id>/events` with reconnects and links out to the full page.
   - **Reach.** Terminal, desktop and VS Code.
   - **Cost.** Building it means redrawing the run view in a second UI toolkit, on an early-access API that "may change between releases".
3. **Don't pursue: MCP Apps** (local origins blocked, https tunnel needed, under a tool call only, Code-tab support unverified), **or streaming browser pixels into a terminal `Raster`**.

## 7. Open questions only a live check can answer

1. Does a `launch.json` entry with only `url: "http://localhost:4747"` attach to an already running serve, and does our SPA work in the Browser pane: SSE live updates, drag-and-drop editing, saving?
2. Can the agent, or a plugin, open the Browser pane at a run's URL (deep link), given the bare-origin rule? Or does the user always start from `/`?
3. Does `127.0.0.1` count where the docs say `localhost` (Browser pane `url`, a mod `Link` on desktop)?
4. Does a plugin's stdio MCP server, started by the Dock-launched desktop app, find `node`/`agentflows` on PATH, or does it need the `cli` config as the Copilot extension does?
5. Does `$.process.spawn` ("CLI only", `d.ts:4958`) work in the desktop app's local session?
6. How do `$.http.stream`'s 10-minute and 4 MiB limits behave on a long run's SSE in practice (reconnect cost, missed events)?
7. Does the desktop Code tab render MCP Apps at all? This only matters if D2's MCP Apps rejection is ever revisited.
