# Create a new flow

This page builds `fix-and-test`: an agent fixes a bug, the tests run, and after three failed test runs the flow gives up.

![Building fix-and-test: blocks dragged onto the canvas, each exit wired to the next block, the agent's prompt and model set, and the badge going from Not ready to Ready before Save](assets/rec-03-new-flow.gif)

([MP4](assets/rec-03-new-flow.mp4))

## 1. Make the flow

On the home page, type an id in the new-flow card (`fix-and-test`: lowercase letters, digits and dashes), choose where it saves, and click **+ New flow**:

- **To project my-app:** into the repo's `.agentflows/flows/`, committed and shared with whoever clones it. You need a project picked first ([Use Flows in your repo](your-repo.md)).
- **To my flows:** into your personal flows in the data folder.

The editor opens with only the **Flow input** pin:

![A new, empty flow: the Flow input pin alone on the canvas, and the flow settings with one input, project](assets/03-new-flow.png)

## 2. Add the blocks

Drag each block from the palette onto the canvas, or double-click one to add it in the middle:

- an **Agent**, named Fix
- a **Command**, named Test, running `npm test`
- a **Condition**, named Attempts, with the rule "from visit 3", which takes the exit **3rd failure**
- two **End** blocks: Fixed, and Gave up

Drag a block by its body to move it. **Auto-arrange** lays the whole flow out for you.

## 3. Wire the exits

Drag from an exit's dot to the next block:

| From | Exit | To |
|---|---|---|
| Flow input | | Fix |
| Fix | Fixed | Test |
| Test | Pass | Fixed (end) |
| Test | Fail | Attempts |
| Attempts | 3rd failure | Gave up |
| Attempts | Otherwise | Fix |

Select a wire or a block and press Backspace to delete it.

## 4. Readiness as you go

The badge in the top bar counts what still stops the flow from running, and each block with a problem shows a number. Click the badge to see the list. Click an item to select its block. Here the Otherwise exit isn't wired yet:

![The editor showing "Not ready · 1": the list says condition_output_unconnected, Wire "Attempts" exit "Otherwise"; a condition must route every case](assets/03-not-ready.png)

You can save a flow that isn't ready, but you can't run it. The rules are in [Readiness and substitutions](readiness.md).

## 5. Set the prompt and the model

Select **Fix** and fill in the inspector:

- **Prompt:** `Fix this bug: {{input.bug}}`, then `Add a test that fails without the fix. If the incoming message holds failing test output, fix that.` For `{{input.bug}}`, add an input called `bug` in the flow settings (click the empty canvas, then **+ Add input**).
- **Model:** pick the agent and model, such as Claude Opus 5.5. The list shows the models of the agents detected on this machine. **Detect agents again** refreshes it after you install one. "Flow default" uses the flow's own model.
- **Exits:** rename the default exit to Fixed, and describe it so the agent knows when to pick it.

![fix-and-test, ready: Flow input to Fix (Opus 5.5) to Test, Pass to Fixed, Fail to Attempts, 3rd failure to Gave up, and Otherwise back to Fix. The Fix agent's settings are open on the right](assets/03-new-flow-done.png)

## 6. Save

Click **Save**. The flow is written to the layer you picked. The top bar shows `project` or `personal`, and the version. Then **Run…** starts it: see [Run a flow](running.md).

The saved file is plain JSON (`<id>.flow.json`, format `agentflows/v1`), so you can review it in a PR or write it by hand. The [Reference](reference.md#block-types) lists every field.
