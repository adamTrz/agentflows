# Flow runs started while developing Flows write only to the playground

Status: accepted. v2 decision 13, confirmed by Adam on 2026-12-02 ("all as recommended", recorded in the v2 decision log).
Replaces: v2 13; the surviving part of D10.

Runs started by agentflows while developing it may write only to `adamTrz/agentflows-playground`: open PRs, comment and push branches. Every other external system stays read only. The shipped flows' prompts stay draft only: review, verify and digest steps never post, comment, change state or push. The permission covers the seed and reset scripts and any future flow option that posts. A constraint like this isn't visible in the code, and live runs need real GitHub data to read without risking Adam's real repos. It doesn't restrict agents working a ticket through the repo pipeline: they push branches and open PRs on `adamTrz/agentflows` as usual.
