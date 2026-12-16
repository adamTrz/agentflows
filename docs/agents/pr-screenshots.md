# Screenshots for visual PRs

Read this when your PR changes how the web app looks or changes user-facing docs, before you write its Evidence (step 4 in [pr.md](pr.md)).

**User-facing docs** are the README and the pages the built site serves: `docs/index.md`, `docs/changelog.md` and the guide under `docs/guide/`. The rest of `docs/`, such as `docs/agents/`, `docs/adr/` and `docs/research/`, is for agents and needs no shots.

**Screenshots for visual changes**: a visual PR adds before and after screenshots to its Evidence. For the web app, this is the one case where a UI check takes `preview_snapshot` with `includeImage`.

- **Take them, web app:** run `node src/cli.ts serve --root <throwaway folder>` once on `main` and once on the branch. Use sim runs only, the same window size and the same data. Crop each shot to the app window.
- **Take them, docs:** shoot each changed page as a reader sees it, once on `main` and once on the branch, at the same window size. For the site pages, run `npm run site:build`, then `npx vitepress preview docs`, and open the page. For the README, use the GitHub-rendered page: `main`'s for before; for after, push the branch, shoot its rendered README, then commit the shots and push again.
- **Link them:** commit them under `.pr-screenshots/<branch>/` on the branch, after its last rebase. Link them by that commit's SHA: `https://raw.githubusercontent.com/adamTrz/agentflows/<sha>/.pr-screenshots/<branch>/before.png`.
- **Remove them:** delete the folder in the very next commit, before review, so the reviewed head and the squash-merge leave them out of `main`.
- **After a rebase:** a rebase changes that commit's SHA, so after one, add the shots again and update the links.
- **Check them:** look at every image before you push it. A pushed screenshot is public and can't be taken back. It must show no serve API token, machine paths or emails.
