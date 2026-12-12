# Changelog

## [0.12.0](https://github.com/adamTrz/agentflows/compare/v0.11.0...v0.12.0) (2026-12-12)


### Features

* delete a flow from the flow list and the editor ([#402](https://github.com/adamTrz/agentflows/issues/402)) ([88079ff](https://github.com/adamTrz/agentflows/commit/88079ff998cc82d73cd56bb7a4ec033148682b5f))
* total tokens and cost per run on the run page and the run list ([#406](https://github.com/adamTrz/agentflows/issues/406)) ([514fca7](https://github.com/adamTrz/agentflows/commit/514fca7412b7d25fb63ed0ee1fa874deb920da6a))
* **web:** underline nav tabs and a runner status chip ([#399](https://github.com/adamTrz/agentflows/issues/399)) ([9be222f](https://github.com/adamTrz/agentflows/commit/9be222f3413d69c1824513ec2cb153447c9c2b42))


### Bug Fixes

* **web:** show a missing or unreadable run instead of loading forever ([#405](https://github.com/adamTrz/agentflows/issues/405)) ([077ca11](https://github.com/adamTrz/agentflows/commit/077ca115b2f71f90cdb686308044efe8af8079a6))

## [0.11.0](https://github.com/adamTrz/agentflows/compare/v0.10.0...v0.11.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **cli:** one run source for the CLI and serve (answer, handoff, report) ([#372](https://github.com/adamTrz/agentflows/issues/372))

### Features

* **ci:** sandboxed repro job in issue-triage, run on needs-repro ([#321](https://github.com/adamTrz/agentflows/issues/321)) ([17f34b2](https://github.com/adamTrz/agentflows/commit/17f34b2620e1da802c2c20108802d3f2de0de5be))
* **cli:** one run source for the CLI and serve (answer, handoff, report) ([#372](https://github.com/adamTrz/agentflows/issues/372)) ([a5e0517](https://github.com/adamTrz/agentflows/commit/a5e0517330f9235fd0e448a10df0282f049ba5b1))
* favicon for the served app and a link preview card for the docs site ([#327](https://github.com/adamTrz/agentflows/issues/327)) ([44818f2](https://github.com/adamTrz/agentflows/commit/44818f26f59a7290cee3039a52c3b5d3395d68e5))
* **flows:** add babysit-ci, fixing failing CI with a "Push this fix?" approval before each push ([#281](https://github.com/adamTrz/agentflows/issues/281)) ([fa17ac0](https://github.com/adamTrz/agentflows/commit/fa17ac06d491b880fd669958da40c221c2e7bc13))
* **handoff:** continue in T3 as an unsent draft in the project ([#322](https://github.com/adamTrz/agentflows/issues/322)) ([925a483](https://github.com/adamTrz/agentflows/commit/925a483254840a7d35a484ec68b100b61f386369))
* Report a problem issue form (bug-report.yml) with from-app label ([#342](https://github.com/adamTrz/agentflows/issues/342)) ([cace65e](https://github.com/adamTrz/agentflows/commit/cace65e608ddd5457ba3ee21eeb128392267a440))
* **report:** report builder with scrubbing, report API and agentflows report CLI ([#346](https://github.com/adamTrz/agentflows/issues/346)) ([336ca71](https://github.com/adamTrz/agentflows/commit/336ca71cc917e6504f523b3c670f8cb75d07cf66))
* **skills:** check and doctor warn on declared skills an agent lacks, with the install command ([#318](https://github.com/adamTrz/agentflows/issues/318)) ([57d5dcd](https://github.com/adamTrz/agentflows/commit/57d5dcd8ad855d6b17338cd0f92a7681fa46c590))
* **skills:** init and doctor offer to install each agent's missing declared skills ([#320](https://github.com/adamTrz/agentflows/issues/320)) ([e4e3490](https://github.com/adamTrz/agentflows/commit/e4e3490c549c7f3abc54ae0d263f3041b436cb42))
* **web:** general Report a problem entry on every page of the app ([#361](https://github.com/adamTrz/agentflows/issues/361)) ([cf545dd](https://github.com/adamTrz/agentflows/commit/cf545ddcb614d682eb17efc6160cdb135e630c8a))
* **web:** Report a problem button and pop-up on the run page ([#358](https://github.com/adamTrz/agentflows/issues/358)) ([a9c671e](https://github.com/adamTrz/agentflows/commit/a9c671e57631b6194d0cf58bba2b3189250afed8))
* **web:** run page keeps status, outcome and handoffs in the right pane, with an expandable History ([#331](https://github.com/adamTrz/agentflows/issues/331)) ([9b969d3](https://github.com/adamTrz/agentflows/commit/9b969d3f4c86eb470ba333c457b8a3faa2bc9052))
* **web:** Start dialog notes missing declared skills; skills docs ([#45](https://github.com/adamTrz/agentflows/issues/45)) ([#323](https://github.com/adamTrz/agentflows/issues/323)) ([2813c6d](https://github.com/adamTrz/agentflows/commit/2813c6d3a0376840a0a3b8cf4e23bdf333af45ec))


### Bug Fixes

* **inputs:** run a required input's default when no value is given ([#317](https://github.com/adamTrz/agentflows/issues/317)) ([199c240](https://github.com/adamTrz/agentflows/commit/199c2402d20e7bc1da21142be1e0938921e256a6))
* **validate:** refuse a flow that doesn't pass a subflow's required input ([#313](https://github.com/adamTrz/agentflows/issues/313)) ([43e656c](https://github.com/adamTrz/agentflows/commit/43e656c8be7c9c9739596d34c8c5c29a3be396c9))

## [0.10.0](https://github.com/adamTrz/agentflows/compare/v0.9.0...v0.10.0) (2026-12-10)


### Features

* **model:** flows and nodes declare the skills they rely on ([#312](https://github.com/adamTrz/agentflows/issues/312)) ([a428e72](https://github.com/adamTrz/agentflows/commit/a428e72f4f32e850b067c488ca22c0bfca5534f3))

## [0.9.0](https://github.com/adamTrz/agentflows/compare/v0.8.1...v0.9.0) (2026-12-10)


### Features

* **cli:** agentflows handoff continues a finished run in T3, Claude or Copilot ([#306](https://github.com/adamTrz/agentflows/issues/306)) ([038c1d5](https://github.com/adamTrz/agentflows/commit/038c1d5c7a6d504ab3717a8aee0af79e5d7ef300))
* **web:** continue a finished run in T3, Claude or Copilot from the run view ([#307](https://github.com/adamTrz/agentflows/issues/307)) ([ad14593](https://github.com/adamTrz/agentflows/commit/ad145935d87a6a76d1787a5f745e67d470c4a3cf))


### Bug Fixes

* **agent-review:** create /opt/agent-review root-owned 755 so the budget step passes ([#311](https://github.com/adamTrz/agentflows/issues/311)) ([3a40400](https://github.com/adamTrz/agentflows/commit/3a40400a8015618e7e6fd49570cab880d878b196))
* **agent-review:** create /opt/agent-review root-owned 755, which the budget step checks ([3a40400](https://github.com/adamTrz/agentflows/commit/3a40400a8015618e7e6fd49570cab880d878b196))
* **agent-review:** end a round on a time budget before the 30-minute step limit ([#302](https://github.com/adamTrz/agentflows/issues/302)) ([00454f8](https://github.com/adamTrz/agentflows/commit/00454f8810194e41b0ccd41edf3b54dc85b18894))
* **runner:** say when the runner allowed its own tool, and list SUBMIT_TOOLS from the server ([#305](https://github.com/adamTrz/agentflows/issues/305)) ([e9875cf](https://github.com/adamTrz/agentflows/commit/e9875cf5e4b815f831740cc10304b256517bf45e))

## [0.8.1](https://github.com/adamTrz/agentflows/compare/v0.8.0...v0.8.1) (2026-12-09)


### Bug Fixes

* **agent-review:** retry a short Apex outage, then skip the round instead of failing it ([#300](https://github.com/adamTrz/agentflows/issues/300)) ([b85abe5](https://github.com/adamTrz/agentflows/commit/b85abe5061fd546be5c6c88b5ab7b44c55384080))
* **runner:** allow the runner's own submit_output without asking ([#298](https://github.com/adamTrz/agentflows/issues/298)) ([38ce3de](https://github.com/adamTrz/agentflows/commit/38ce3deaf2370a4ec0ff8c656c8ffd958843994f))

## [0.8.0](https://github.com/adamTrz/agentflows/compare/v0.7.0...v0.8.0) (2026-12-09)


### Features

* **security:** ask to trust a project's flows and sims before they run ([#279](https://github.com/adamTrz/agentflows/issues/279)) ([4d178b0](https://github.com/adamTrz/agentflows/commit/4d178b060f30592793d50c50b040b265d8825fae))
* **security:** list full-access agent steps in the project trust prompt ([#290](https://github.com/adamTrz/agentflows/issues/290)) ([fead7bf](https://github.com/adamTrz/agentflows/commit/fead7bf583a40f35b72a7f25ec41e975a7bf9cd2))


### Bug Fixes

* **runtime:** stop a condition's matches regex at a 1 s time limit ([#276](https://github.com/adamTrz/agentflows/issues/276)) ([8720bc5](https://github.com/adamTrz/agentflows/commit/8720bc5d59d8a58971ff178c426fea7b58e0e00c)), closes [#195](https://github.com/adamTrz/agentflows/issues/195)

## [0.7.0](https://github.com/adamTrz/agentflows/compare/v0.6.0...v0.7.0) (2026-12-09)


### Features

* **agents:** trusted ticket read, and an author and head-repo check in the merge gate ([#226](https://github.com/adamTrz/agentflows/issues/226)) ([398598a](https://github.com/adamTrz/agentflows/commit/398598a1db53a50ab8961d7dca9b759951bf0e11))
* **ci:** lock the reviewer's gh to the reviewed PR's diff with a root-owned shim ([#249](https://github.com/adamTrz/agentflows/issues/249)) ([2ac9e83](https://github.com/adamTrz/agentflows/commit/2ac9e83dd0122ede9ea086d42737167560df699f))
* **ci:** triage outsiders' issues with labels and one defused comment ([#235](https://github.com/adamTrz/agentflows/issues/235)) ([f37b33d](https://github.com/adamTrz/agentflows/commit/f37b33d070e9103a9476296f1a4fb6509906184d))
* **doctor:** warn when the data folder, runs root or worktrees root lets others in ([#242](https://github.com/adamTrz/agentflows/issues/242)) ([19483a8](https://github.com/adamTrz/agentflows/commit/19483a809ad56cba6e02b9f7bd32a43feefab348))
* **flows:** implement-chain and investigate-and-decide read tickets through the trusted read ([#248](https://github.com/adamTrz/agentflows/issues/248)) ([d0ed5e9](https://github.com/adamTrz/agentflows/commit/d0ed5e99327071b22cc5e9044febf3f851130fef))
* **flows:** read GitHub tickets through a trusted read that drops outsider comments ([#230](https://github.com/adamTrz/agentflows/issues/230)) ([f047922](https://github.com/adamTrz/agentflows/commit/f047922a33725c8f96c9017847ec09b803c60869))
* **init:** support GitHub Enterprise hosts without github.com assumptions ([#209](https://github.com/adamTrz/agentflows/issues/209)) ([edbd647](https://github.com/adamTrz/agentflows/commit/edbd647c2b220ff4f8799ac9cb57f92ad1eff25c))
* **repo:** setup wizard for the outsider-intake repo settings, plus CODEOWNERS, SECURITY.md and CONTRIBUTING.md ([#233](https://github.com/adamTrz/agentflows/issues/233)) ([74c64ba](https://github.com/adamTrz/agentflows/commit/74c64baa8842a363be59e7cf5a5e46b59a851f98))
* **sim:** save failed attempts as fail answers ([#228](https://github.com/adamTrz/agentflows/issues/228)) ([47ee089](https://github.com/adamTrz/agentflows/commit/47ee089e0aedf639d3c4b183f8d30dd0a0aa5464))
* **t3:** run agent retries and the failed exit on T3 ([#263](https://github.com/adamTrz/agentflows/issues/263)) ([cfc7e95](https://github.com/adamTrz/agentflows/commit/cfc7e952b1701e46d27b0ffe1b75c11d60481e5c))
* **web:** autocomplete {{input.*}} and upstream {{nodes.*}} placeholders ([#225](https://github.com/adamTrz/agentflows/issues/225)) ([96f2f86](https://github.com/adamTrz/agentflows/commit/96f2f866e7408a9edde63fdb0dcb0f0139d65112))
* **web:** edit retries and retry delay on agent nodes in the Inspector ([#239](https://github.com/adamTrz/agentflows/issues/239)) ([464f316](https://github.com/adamTrz/agentflows/commit/464f316f90e15e99a0cb906d80f856c2a8db3a00))


### Bug Fixes

* **agent-review:** fail a round whose reviewer git or gh skipped the shims, and list --patch in the prompt ([#269](https://github.com/adamTrz/agentflows/issues/269)) ([44475b4](https://github.com/adamTrz/agentflows/commit/44475b4add90531bbd5ba6d63bafbc5bb7064a10))
* **agents:** the sign-in check reads DEFAULT_AUTH_REQUEST from the agent's env ([#246](https://github.com/adamTrz/agentflows/issues/246)) ([3951072](https://github.com/adamTrz/agentflows/commit/39510726ddb0a99518373e59135fc236bb9616b5))
* **ci:** the agent reviewer reads only maintainer comments on linked issues and threads ([#231](https://github.com/adamTrz/agentflows/issues/231)) ([a436d08](https://github.com/adamTrz/agentflows/commit/a436d086155a1a77da51727e11b6104c146146c1))
* **cleanup:** keep the worktrees of open T3 runs in the sweep ([#268](https://github.com/adamTrz/agentflows/issues/268)) ([2ba90d8](https://github.com/adamTrz/agentflows/commit/2ba90d823c5c3fb04e6d6b426c56f3eb53311d33)), closes [#262](https://github.com/adamTrz/agentflows/issues/262)
* **cli:** --help names every command that uses --root ([#255](https://github.com/adamTrz/agentflows/issues/255)) ([733d493](https://github.com/adamTrz/agentflows/commit/733d493c4c9660858526d5a06ef3a91f7afc9d45)), closes [#109](https://github.com/adamTrz/agentflows/issues/109)
* **cli:** refuse a run that lacks a required input, and name it ([#271](https://github.com/adamTrz/agentflows/issues/271)) ([8b2734d](https://github.com/adamTrz/agentflows/commit/8b2734da0b056310560121639b3cb6bc3dbe4d14))
* **cli:** skip T3's model lists in check when T3 isn't set up ([#274](https://github.com/adamTrz/agentflows/issues/274)) ([675098d](https://github.com/adamTrz/agentflows/commit/675098d8460a3edbefddf06aceff5b58b4b6add5))
* **copilot:** move the extension out of .github/extensions, and show an error page when serve can't start ([#264](https://github.com/adamTrz/agentflows/issues/264)) ([3b7c91a](https://github.com/adamTrz/agentflows/commit/3b7c91a60110eac36620f12dc2f12a47c8d09ff0))
* **copilot:** start serve with cli[0]'s directory first on PATH ([#272](https://github.com/adamTrz/agentflows/issues/272)) ([c90928d](https://github.com/adamTrz/agentflows/commit/c90928d063ae56c2cdef7249be5f2a96a9819ce3))
* **docs:** render the changelog's {{ }} text literally ([#284](https://github.com/adamTrz/agentflows/issues/284)) ([03b3f81](https://github.com/adamTrz/agentflows/commit/03b3f81dca0b2ba5f2b6ed48f57c8ed048272b2b))
* **editor:** refuse a new flow over a taken id, show create errors and the cleaned-up id ([#213](https://github.com/adamTrz/agentflows/issues/213)) ([8348d67](https://github.com/adamTrz/agentflows/commit/8348d675f7f690fd0b037cfe6515add8cccad6af))
* **editor:** say why a flow didn't load instead of a blank page ([#258](https://github.com/adamTrz/agentflows/issues/258)) ([6ab6e5f](https://github.com/adamTrz/agentflows/commit/6ab6e5f7c42e8e0f199b8a98420bc69bda6867f5))
* **flows:** tidy the PR read step after the [#84](https://github.com/adamTrz/agentflows/issues/84) post-merge review ([#256](https://github.com/adamTrz/agentflows/issues/256)) ([1b46ba5](https://github.com/adamTrz/agentflows/commit/1b46ba52903f5dd2d2e32db452bec9c670dd2f58)), closes [#95](https://github.com/adamTrz/agentflows/issues/95)
* **library:** a broken personal file no longer hides the built-in with the same id ([#265](https://github.com/adamTrz/agentflows/issues/265)) ([697cc46](https://github.com/adamTrz/agentflows/commit/697cc461510e4cd06b76fc832529165efb9bd4f1))
* **qa:** open the tokened canvas link from both prompts, and run section A without GH_HOST ([#275](https://github.com/adamTrz/agentflows/issues/275)) ([345ad94](https://github.com/adamTrz/agentflows/commit/345ad948236ae82a2f715184bdec8b23a2478c0e))
* **security:** agents get an env allowlist, not the server's whole environment ([#188](https://github.com/adamTrz/agentflows/issues/188)) ([1276d30](https://github.com/adamTrz/agentflows/commit/1276d30d4b13da7f4a23abd31e3351860b02ae9a))
* **security:** allow-list oven-sh/setup-bun in the repo settings wizard ([#254](https://github.com/adamTrz/agentflows/issues/254)) ([2119160](https://github.com/adamTrz/agentflows/commit/2119160f95c94a20c0745f941ff39b93d4e1ef82))
* **security:** copy .env into run worktrees only when project.json opts in ([#202](https://github.com/adamTrz/agentflows/issues/202)) ([a60f6ae](https://github.com/adamTrz/agentflows/commit/a60f6ae277473b4946dd6a57b2da2007ac96275d))
* **security:** create the data folder, runs and worktrees root at 0700 ([#201](https://github.com/adamTrz/agentflows/issues/201)) ([3109f1f](https://github.com/adamTrz/agentflows/commit/3109f1f40ff794a42dd2a47cb5937b10760229cb))
* **server:** refuse a save over any broken flow file, or under one that would hide it ([#267](https://github.com/adamTrz/agentflows/issues/267)) ([ae2b1b4](https://github.com/adamTrz/agentflows/commit/ae2b1b4955fb4d2fd464d752f3045ea78a5a2fcd))
* **server:** refuse unsafe T3 run ids before calling the t3 CLI ([#199](https://github.com/adamTrz/agentflows/issues/199)) ([f21106b](https://github.com/adamTrz/agentflows/commit/f21106bd17caa5e83d99d62a1ed3c894db0c1f8f))
* **web:** place new blocks clear of other nodes, and size the start node in Auto-arrange as it renders ([#238](https://github.com/adamTrz/agentflows/issues/238)) ([3bcdaa6](https://github.com/adamTrz/agentflows/commit/3bcdaa601da3630f677bfd75df56dced221472a0)), closes [#208](https://github.com/adamTrz/agentflows/issues/208)
* **web:** show → failed in the Inspector for a step that took the failed exit ([#243](https://github.com/adamTrz/agentflows/issues/243)) ([54a6bc9](https://github.com/adamTrz/agentflows/commit/54a6bc981de476e85f3911d8909eba5a6de75b53))
* **web:** show load and request errors in plain words, raw text behind Details ([#261](https://github.com/adamTrz/agentflows/issues/261)) ([80b23ad](https://github.com/adamTrz/agentflows/commit/80b23ad8a7d66e1dcbebefb42a0b2b7088f173a0))
* **web:** size nodes in Auto-arrange as they render ([#245](https://github.com/adamTrz/agentflows/issues/245)) ([4ee6de9](https://github.com/adamTrz/agentflows/commit/4ee6de9ec58502b16c321f4f5babcee9cde227ff))
* **web:** stop the canvas re-measuring every node on each edit ([#250](https://github.com/adamTrz/agentflows/issues/250)) ([5fc9dd4](https://github.com/adamTrz/agentflows/commit/5fc9dd48c7720de8bdfceb21102b301fa0bfa4b6))

## [0.6.0](https://github.com/adamTrz/agentflows/compare/v0.5.0...v0.6.0) (2026-12-08)


### Features

* **agents:** check Codex sign-in before a run ([#171](https://github.com/adamTrz/agentflows/issues/171)) ([ad45655](https://github.com/adamTrz/agentflows/commit/ad45655c1d63bc14515f483f5189a9ef2e869303))
* **cli:** agentflows checks reads a PR's or branch's CI state ([#172](https://github.com/adamTrz/agentflows/issues/172)) ([16f4ac7](https://github.com/adamTrz/agentflows/commit/16f4ac7e38dc8d6d9ce9ee3d4f1d8867afce55ca))
* **cli:** checks --wait and a ci-gate subflow ([#177](https://github.com/adamTrz/agentflows/issues/177)) ([07a0580](https://github.com/adamTrz/agentflows/commit/07a058091c2abc882381910b8aef9c79c933beb6))
* **cli:** doctor preflight before serve ([#175](https://github.com/adamTrz/agentflows/issues/175)) ([3a95fb8](https://github.com/adamTrz/agentflows/commit/3a95fb800250a0ecd388ea15529869af594bc5d0))
* **cli:** sim save turns a finished run into the flow's sim file ([#182](https://github.com/adamTrz/agentflows/issues/182)) ([ce639d9](https://github.com/adamTrz/agentflows/commit/ce639d912050ca9cf22844d78abab97282450a5b))
* **flows:** retries and an optional failed exit on agent and command steps ([#185](https://github.com/adamTrz/agentflows/issues/185)) ([504a4ba](https://github.com/adamTrz/agentflows/commit/504a4babd9b35d2af087cf9e1348a1c32b6dd83e))
* **web:** undo and redo on the canvas ([#196](https://github.com/adamTrz/agentflows/issues/196)) ([234e6d6](https://github.com/adamTrz/agentflows/commit/234e6d6ee6d8f6e04dc77358cd7e323381cfd906))


### Bug Fixes

* **flows:** shipped prompts work without their skills ([#193](https://github.com/adamTrz/agentflows/issues/193)) ([483897f](https://github.com/adamTrz/agentflows/commit/483897f35a3d35e90c1e71eb3da22c498b248df0))
* **security:** per-launch API token and request caps ([#194](https://github.com/adamTrz/agentflows/issues/194)) ([8fc2ead](https://github.com/adamTrz/agentflows/commit/8fc2ead70c36ce9b6c941e9f47e0bf5086d94c2c))
* **security:** project flows can't shadow built-in or personal ids ([#189](https://github.com/adamTrz/agentflows/issues/189)) ([e91c34a](https://github.com/adamTrz/agentflows/commit/e91c34a21ceefa50258780f9e343e6bd26734dd5))
* **server:** CSP on HTML responses; agent markdown remote images as links ([#203](https://github.com/adamTrz/agentflows/issues/203)) ([388c8df](https://github.com/adamTrz/agentflows/commit/388c8df3d018e11b46837011f15d8dbbe213f95c))
* **validate:** refuse bare placeholders in command and cwd unless |sh or |raw ([#197](https://github.com/adamTrz/agentflows/issues/197)) ([cd09542](https://github.com/adamTrz/agentflows/commit/cd095425200848f7e7e8fd1f206d67bdaf77690a))

## [0.5.0](https://github.com/adamTrz/agentflows/compare/v0.4.0...v0.5.0) (2026-12-08)


### Features

* **web:** model picker lists the detected agents' models ([#167](https://github.com/adamTrz/agentflows/issues/167)) ([edce961](https://github.com/adamTrz/agentflows/commit/edce961baf7a206f0cb72d855783218ddd5d0666))
* **web:** runtime mode and workspace fields in the inspector ([#181](https://github.com/adamTrz/agentflows/issues/181)) ([b55c4bc](https://github.com/adamTrz/agentflows/commit/b55c4bcee4b8bb1de5fcadac7ff7063a2c92c21f))


### Bug Fixes

* **runner:** start the submit_output server from the installed package ([#176](https://github.com/adamTrz/agentflows/issues/176)) ([28d404c](https://github.com/adamTrz/agentflows/commit/28d404ce645a024975e8993fe1a475614aef1785))
* **web:** run view chip says thread or session from the run's source ([#180](https://github.com/adamTrz/agentflows/issues/180)) ([9e43a9d](https://github.com/adamTrz/agentflows/commit/9e43a9d8429392606052f419ff73a0d245e96ad7))

## [0.4.0](https://github.com/adamTrz/agentflows/compare/v0.3.1...v0.4.0) (2026-12-08)


### Features

* **agents:** add Codex through codex-acp 2.13.0 ([#153](https://github.com/adamTrz/agentflows/issues/153)) ([8848d5c](https://github.com/adamTrz/agentflows/commit/8848d5c59963d709eae133b6dfd40130dc689563))


### Bug Fixes

* **agent-review:** recover a finished review the action dropped, and say why a round failed ([#157](https://github.com/adamTrz/agentflows/issues/157)) ([4c59f22](https://github.com/adamTrz/agentflows/commit/4c59f22cd5e81bef1ca831e4b282240400912c69))
* **security:** agent steps ask before they act by default ([#150](https://github.com/adamTrz/agentflows/issues/150)) ([82bf7ea](https://github.com/adamTrz/agentflows/commit/82bf7eaeee730575b6efc693558b10535e86f124))

## [0.3.1](https://github.com/adamTrz/agentflows/compare/v0.3.0...v0.3.1) (2026-12-07)


### Bug Fixes

* **agent-review:** keep secrets and write access out of the reviewer's reach ([#138](https://github.com/adamTrz/agentflows/issues/138)) ([75094fa](https://github.com/adamTrz/agentflows/commit/75094fa36526160dce250f9ad27c59decf716926))
* **agent-review:** read only this repo's closing issues, and no "null" for an empty body ([0393444](https://github.com/adamTrz/agentflows/commit/0393444ca557a85cfc3cd663d68eca53c8ffabbf))
* **agent-review:** read only this repo's closing issues, and no null for an empty body ([#151](https://github.com/adamTrz/agentflows/issues/151)) ([0393444](https://github.com/adamTrz/agentflows/commit/0393444ca557a85cfc3cd663d68eca53c8ffabbf))
* **agent-review:** stop discarding finished reviews at the turn cap ([#147](https://github.com/adamTrz/agentflows/issues/147)) ([6b47b0e](https://github.com/adamTrz/agentflows/commit/6b47b0ef8d2150a434f4d8f4fdf12ea956527fa0))
* **release:** stage releases with npm stage publish for Adam to approve ([#148](https://github.com/adamTrz/agentflows/issues/148)) ([dd4f6e3](https://github.com/adamTrz/agentflows/commit/dd4f6e34e2c7f98f3faa8ed110d31a8b75c39d0b))

## [0.3.0](https://github.com/adamTrz/agentflows/compare/v0.2.1...v0.3.0) (2026-12-07)


### Features

* **runner:** apply an agent's mode for every runtime mode ([#119](https://github.com/adamTrz/agentflows/issues/119)) ([ac00db2](https://github.com/adamTrz/agentflows/commit/ac00db24333ecb1eac3dd9fd8583d2a1f0c9863b))


### Bug Fixes

* **agent-review:** review both axes inline, never through sub-agents ([#126](https://github.com/adamTrz/agentflows/issues/126)) ([e642929](https://github.com/adamTrz/agentflows/commit/e6429297d6bcd8e71a839ece3d72663b3992e887))
* **serve:** rebuild a stale web/dist in a source checkout ([#105](https://github.com/adamTrz/agentflows/issues/105)) ([cd4afdd](https://github.com/adamTrz/agentflows/commit/cd4afdda5f48639986e48e24dc575f48eb5ad451))

## [0.2.1](https://github.com/adamTrz/agentflows/compare/v0.2.0...v0.2.1) (2026-12-06)


### Bug Fixes

* **web:** don't mention T3 when no T3 is configured ([#102](https://github.com/adamTrz/agentflows/issues/102)) ([c443dd1](https://github.com/adamTrz/agentflows/commit/c443dd1067f88ca2dbfbf5ca3229fe38aefd138f))

## [0.2.0](https://github.com/adamTrz/agentflows/compare/v0.1.0...v0.2.0) (2026-12-06)


### Features

* agent PR review in CI, triggered by the agent-needs-review label ([288961f](https://github.com/adamTrz/agentflows/commit/288961f04f0aa09aec9e6c580f7c0663bcb307c4))
* agentflows init writes the project file ([08fd222](https://github.com/adamTrz/agentflows/commit/08fd222ebb5f71d6204d69cf70d6b170b1fa9ffb))
* agentflows init writes the project file ([c845032](https://github.com/adamTrz/agentflows/commit/c8450324eab8bfe8e15803f142bb4672880edc95)), closes [#33](https://github.com/adamTrz/agentflows/issues/33)
* **copilot:** canvas extension for the GitHub Copilot app ([891f4a3](https://github.com/adamTrz/agentflows/commit/891f4a3c35ca995312297367417475ad0f47cf21))
* **copilot:** canvas extension for the GitHub Copilot app ([a80588d](https://github.com/adamTrz/agentflows/commit/a80588df8a8e0c99e0261265e15f66a5d97fad0b))
* **copilot:** launch canvas flows on real agents via serve's runner ([7f8d9f3](https://github.com/adamTrz/agentflows/commit/7f8d9f3237de9e823056aa30db7dcb933a0c764d))
* **copilot:** launch canvas flows on real agents via serve's runner ([ab78f30](https://github.com/adamTrz/agentflows/commit/ab78f3099280dc56a571f068fa9ffa19aa30de2d)), closes [#63](https://github.com/adamTrz/agentflows/issues/63)
* per-project flows and settings ([cf9f66d](https://github.com/adamTrz/agentflows/commit/cf9f66d478d0cd6b82c7309a76f13185afe27805))
* **runner:** ACP cancel, timeouts, late results and permissions ([327311f](https://github.com/adamTrz/agentflows/commit/327311f14ed86b7df310da6e7f4717eed37f6a05))
* **runner:** agent detection and runner model readiness ([6ccb1ed](https://github.com/adamTrz/agentflows/commit/6ccb1edd4a3a6d4e8ee8eaa0e9188b078b9a2a4f))
* **runner:** ask the Start dialog's substitution question and add the skill readiness note ([12fab91](https://github.com/adamTrz/agentflows/commit/12fab914e62acbd70c4ec50dfe9bba8f3a94d0d4))
* **runner:** detect agents and check step models against them ([7148784](https://github.com/adamTrz/agentflows/commit/7148784c4554980b716b5eed29d0e58bfc80d86b))
* **runner:** honour workspaces and continue sessions on ACP agents ([e3b4fcc](https://github.com/adamTrz/agentflows/commit/e3b4fcc9ffb9838a43701bbe82716fa0a1e82559))
* **runner:** model substitution store, option mapping and the model that ran ([4b49ade](https://github.com/adamTrz/agentflows/commit/4b49adefe373c89284b769185674cd560402a56b))
* **runner:** model substitution store, option mapping and the model that ran ([a691878](https://github.com/adamTrz/agentflows/commit/a69187840cdb99091e11364ee8102b5e0e18abe8)), closes [#38](https://github.com/adamTrz/agentflows/issues/38)
* **runner:** run flows on Claude and Copilot from the CLI ([ba20e85](https://github.com/adamTrz/agentflows/commit/ba20e855862d953a3bff18e195fa29279c405fe1))
* **runner:** run flows on Claude and Copilot from the CLI ([4e4440b](https://github.com/adamTrz/agentflows/commit/4e4440bad840284fc9770ee82489f6eacb24e7ec))
* **runner:** Start dialog substitution question and skill readiness note ([6202502](https://github.com/adamTrz/agentflows/commit/6202502bdd346ec08bada8ed2a18195a61f452fb))
* **runner:** workspaces and continued sessions on ACP agents ([c730c6a](https://github.com/adamTrz/agentflows/commit/c730c6ae69366f45015c383c51ea30f1809f31f2))
* **server:** serve runner runs on real agents behind the run-source seam ([7199d59](https://github.com/adamTrz/agentflows/commit/7199d59d915e7d9ea8b7d540217cd79ad6115a91))
* **server:** serve runner runs on real agents behind the run-source seam ([463080f](https://github.com/adamTrz/agentflows/commit/463080f35e55138f7735835cc746e4ff18bdeec2))
* **web:** canvas for runner runs: engine switch, transcript, Queued, cost n/a ([012b9da](https://github.com/adamTrz/agentflows/commit/012b9da7a5d47d022b3870cf8e6df5925d075a98))
* **web:** canvas for runner runs: engine switch, transcript, Queued, cost n/a ([cfe8b21](https://github.com/adamTrz/agentflows/commit/cfe8b21b440bdd93ee1539a9b0253fc88e73c7da))
* **web:** name the folder to resume a session in, and record the runner pass after [#26](https://github.com/adamTrz/agentflows/issues/26) ([48b1866](https://github.com/adamTrz/agentflows/commit/48b1866fef2a31463e76b767f5bff1b6cb07d1b7))


### Bug Fixes

* address review of agentflows init ([0c7e153](https://github.com/adamTrz/agentflows/commit/0c7e1539b238672d9147d1961035b6453d4e54bf))
* address review of per-project flows ([6018e6f](https://github.com/adamTrz/agentflows/commit/6018e6fe1fbbfb319b5553b17b5552ad7e140dfe))
* **agent-review:** handle skipped runs, the queued-request race and the round cap ([6a231ea](https://github.com/adamTrz/agentflows/commit/6a231ea2708986a7f3374225b489669bdf91c66c))
* **ci:** address review of [#62](https://github.com/adamTrz/agentflows/issues/62) ([50a2009](https://github.com/adamTrz/agentflows/commit/50a200905ab392538d23a4e96f7c24372041b043))
* **ci:** anchor round markers, log full review output, fail stalls sooner ([153cf3d](https://github.com/adamTrz/agentflows/commit/153cf3d8f24d7c3e6b140cdc826830ffc8c5f8b1))
* **ci:** don't mark an incomplete agent review as reviewed ([f5023fb](https://github.com/adamTrz/agentflows/commit/f5023fbcabd36ee373b9bf281735b049e017790b))
* **ci:** never mark an incomplete agent review as reviewed ([ef4e822](https://github.com/adamTrz/agentflows/commit/ef4e822bd7d0e00d9a5544a05de554a6beff2ec7))
* **copilot:** address agent review round 1 on PR [#68](https://github.com/adamTrz/agentflows/issues/68) ([e70b7fb](https://github.com/adamTrz/agentflows/commit/e70b7fb0901c6c75cb16c8d1852ddb67d0c71802)), closes [#63](https://github.com/adamTrz/agentflows/issues/63)
* **copilot:** address agent review round 2 comments on PR [#68](https://github.com/adamTrz/agentflows/issues/68) ([6b92c40](https://github.com/adamTrz/agentflows/commit/6b92c409c5c7b3a2d0693529d4a974bd73a7579c)), closes [#63](https://github.com/adamTrz/agentflows/issues/63)
* **copilot:** address code review on runner launches ([344abf4](https://github.com/adamTrz/agentflows/commit/344abf492d03084488eea6cb41da37d57fbbc94c)), closes [#63](https://github.com/adamTrz/agentflows/issues/63)
* **copilot:** address PR [#60](https://github.com/adamTrz/agentflows/issues/60) review ([8b37c53](https://github.com/adamTrz/agentflows/commit/8b37c53a7abe043f76edeed07cc14dd4d69c3ca8))
* **copilot:** address review of the canvas extension ([394a109](https://github.com/adamTrz/agentflows/commit/394a109b847a3870a25e1887ff89cde41735df8b))
* **flows:** address review on the PR read step ([360ba17](https://github.com/adamTrz/agentflows/commit/360ba172ef6aaf07820abb7877abf9d593197ea9))
* **flows:** read a given PR in a command step, not by the reviewer's choice ([ce07be2](https://github.com/adamTrz/agentflows/commit/ce07be2c030536a00a5b406773af24863cd20063))
* **flows:** read a given PR in a command step, not by the reviewer's choice ([b7ef121](https://github.com/adamTrz/agentflows/commit/b7ef121d18c6c2ed144f1910a887778dfc739086)), closes [#81](https://github.com/adamTrz/agentflows/issues/81)
* **flows:** read a ticket number from the project's tracker ([197c422](https://github.com/adamTrz/agentflows/commit/197c422cfdd7157fefa46316aabd5742a6b5ddc2))
* **flows:** read a ticket number from the project's tracker ([ff0f3cb](https://github.com/adamTrz/agentflows/commit/ff0f3cb8134de661b6441d7a053cad0c49c4c58b)), closes [#80](https://github.com/adamTrz/agentflows/issues/80)
* **flows:** read the tracker from the project folder, never guess ([6950c90](https://github.com/adamTrz/agentflows/commit/6950c9043e0470ef4fad860856ac4158080e3fb0))
* **flows:** tell the two-axis checkers not to read the change any other way ([#96](https://github.com/adamTrz/agentflows/issues/96)) ([29c7070](https://github.com/adamTrz/agentflows/commit/29c7070e427c98e64f4a9887d2e5916526642ed2))
* **flows:** validate the PR read's inputs and mark a cut change ([a634b87](https://github.com/adamTrz/agentflows/commit/a634b877bed8029cad3bdf94239b21f8036baab1))
* **init:** refuse a link with no scheme without printing it ([20016cb](https://github.com/adamTrz/agentflows/commit/20016cbe552e178627247493c8e9eedf19c95c26))
* **runner:** address code review of agent detection ([bc55f54](https://github.com/adamTrz/agentflows/commit/bc55f542e05fcf84ea6d6a88585345ad9891f779))
* **runner:** address PR [#64](https://github.com/adamTrz/agentflows/issues/64) review ([e500ba3](https://github.com/adamTrz/agentflows/commit/e500ba3488179d7a4cbeb5a18e0e4d7842e20c80))
* **runner:** address PR [#65](https://github.com/adamTrz/agentflows/issues/65) review ([dc403be](https://github.com/adamTrz/agentflows/commit/dc403be99b50c69b8eabe217bfe5b0e59af742d1))
* **runner:** address PR [#67](https://github.com/adamTrz/agentflows/issues/67) review ([30c2033](https://github.com/adamTrz/agentflows/commit/30c20338bbd602103a71ee1ff9d783ba264a76c5))
* **runner:** address PR [#69](https://github.com/adamTrz/agentflows/issues/69) review ([88b15a5](https://github.com/adamTrz/agentflows/commit/88b15a57c7f3340d1bd3dfa3493edbd67d8bb99d))
* **runner:** address review of real agents from the CLI ([ee2fb28](https://github.com/adamTrz/agentflows/commit/ee2fb2805dd57569eb5168c108efade924d4da99))
* **runner:** address review of the workspace and continued-session change ([a73dc7c](https://github.com/adamTrz/agentflows/commit/a73dc7ce65f51f51fb11eb5563a6cdfb774f998a))
* **runner:** address the 8c code review ([c72a661](https://github.com/adamTrz/agentflows/commit/c72a661c7ad4ac25b240dc6c853cdfe79ac6d46a))
* **runner:** confirm the asking mode, bound and cancel the check before a run ([ffcf4be](https://github.com/adamTrz/agentflows/commit/ffcf4be63824d49103299485ca7e7b94781ddcb9))
* **runtime:** quote the worktree base as one shell word, refuse multi-line pr and base ([#97](https://github.com/adamTrz/agentflows/issues/97)) ([79295b7](https://github.com/adamTrz/agentflows/commit/79295b79706c68710c11763d392b05233802ac9f))
* **server:** cancel the check before the run when the caller goes away ([d3631ac](https://github.com/adamTrz/agentflows/commit/d3631ac8f1b30fb4835e342f00dd34905b37ea5e))
* **server:** refuse foreign changes, await the checked start, and cover the runner adapter ([b7e3a85](https://github.com/adamTrz/agentflows/commit/b7e3a85039e1db611be654de2b6b711262f38368))
* **web:** address PR [#66](https://github.com/adamTrz/agentflows/issues/66) review ([d89c133](https://github.com/adamTrz/agentflows/commit/d89c13398c169a74594aca91cd0c67f6ab8db6d1))
* **web:** address the review of the runner canvas ([ca8bd57](https://github.com/adamTrz/agentflows/commit/ca8bd57d2c7c3236f5bf0e4a20cb8c32e8debfaf))
* **wizard:** brace APEX_MODEL before the ellipsis so set -u doesn't abort stage 2 ([c9c113c](https://github.com/adamTrz/agentflows/commit/c9c113c5a89e1861b14a84bf6248e233e3242e51))
