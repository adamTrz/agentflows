# Screenshots for visual PRs

Read this when your PR changes how the web app looks, before you write its Evidence (step 4 in [pr.md](pr.md)).

**Screenshots for visual changes**: a PR that changes what the web app looks like adds before and after screenshots to its Evidence. This is the one case where a UI check takes `preview_snapshot` with `includeImage`.

- **Take them:** run `node src/cli.ts serve --root <throwaway folder>` once on `main` and once on the branch. Use sim runs only, the same window size and the same data. Crop each shot to the app window.
- **Link them:** commit them under `.pr-screenshots/<branch>/` on the branch, after its last rebase. Link them by that commit's SHA: `https://raw.githubusercontent.com/adamTrz/agentflows/<sha>/.pr-screenshots/<branch>/before.png`.
- **Remove them:** delete the folder in the very next commit, before review, so the reviewed head and the squash-merge leave them out of `main`.
- **After a rebase:** a rebase changes that commit's SHA, so after one, add the shots again and update the links.
- **Check them:** look at every image before you push it. A pushed screenshot is public and can't be taken back. It must show no serve API token, machine paths or emails.
