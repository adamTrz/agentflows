# Changelog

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
