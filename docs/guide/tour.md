# A tour of a flow

Open **Implement chain** from the home page. It takes an agreed ticket or plan, builds it, verifies it, reviews it and drafts the PR text, and it asks you before building and before any commit.

![The editor on implement-chain: the Blocks palette on the left, the canvas in the middle with Build, Verify, Fix attempts, the Two-axis review subflow, Draft PR text and Build is stuck, and the Flow panel on the right with the name, description, project and five inputs](assets/02-editor.png)

## The editor

- **Blocks** (left): the seven kinds of step. Drag one onto the canvas, or double-click it to add it in the middle.
- **Canvas** (middle): each box is a step. Each row at the bottom of a box is one of its **exits**, and each line is a wire from an exit to the next step. The run follows the exit the step picks.
- **Inspector** (right): with nothing selected, the flow's own settings: name, description, the project folder agents work in, and the **inputs** a run asks for. Select a step to edit it.
- **Top bar:** the layer badge (`built-in`), the version, the **Ready** badge, the project, Undo and Redo, Auto-arrange, where Save writes, Save, and Run.

## Blocks

| Block | Does | Exits |
|---|---|---|
| **Agent** | An agent works in its own session on the prompt, then picks an exit | the exits you list |
| **Human** | Asks a person; the run waits for the answer | the choices you list |
| **Command** | Runs a shell command | `Pass` (exit code 0) and `Fail` |
| **Condition** | Routes by visit count or by the incoming message; bounds loops | its rules, then `Otherwise` |
| **Join** | Waits for every incoming branch, then passes their messages on together | `output` |
| **Subflow** | Runs another flow as a child run | that flow's endings |
| **End** | A named ending of the flow | none |

Every step passes a **message** on along the exit it picks. The next step reads it as the incoming message, and prompts can quote any step's latest output with `{{nodes.<id>.message}}`. The [Reference](reference.md#templates) lists the templates.

A **Subflow** runs another flow as a child run, and that flow's endings become its exits. `implement-chain` reviews its own work with `two-axis-review` this way:

![The implement-chain editor with the Two-axis review subflow selected: the inspector shows its name, id and the flow it runs, Two-axis code review, whose end nodes become this node's exits](assets/02-subflow.png)

In `implement-chain`, a failed **Verify** goes to **Fix attempts**, a condition that sends the build back to **Build** twice and to **Build is stuck** on the third failure. That's how a flow bounds a loop: every wire back to an earlier step has to pass a Condition or a Human step.

## Step settings

Click **Build**:

![The Build agent selected, with its settings in the inspector: name, id, prompt, model (Flow default), mode, runtime mode (full-access) and workspace](assets/02-step-settings.png)

- **Prompt:** what the agent is asked. `{{input.ticket}}` is a run input, and `{{nodes.plan.message}}` is the Plan step's output.
- **Model:** which agent and model run the step. "Flow default" uses the flow's model. The model names its agent: Claude, Copilot or Codex.
- **Mode:** `Plan mode` asks the agent to plan only. Only T3 applies it; the Flows runner ignores it for now.
- **Continue session of:** reuse an earlier step's session. Build continues its own, so each fix lands in the same conversation.
- **Exits:** the outcomes the agent may pick, each with a name and an id. The agent must finish with one of them and a message.

A **Command** step has its command, a working folder and a timeout. A failed or timed-out command takes `Fail`. Verify runs `{{input.verify|raw}}`: a template in a command must say `|raw` (run the value as shell code) or `|sh` (pass it as one quoted word):

![The Verify command's settings: name, id, the command {{input.verify|raw}}, a working folder, and a timeout](assets/02-command-settings.png)

You can edit a built-in flow, but saving it makes your own copy, in your personal flows or in the project. The built-in one stays as it was.

Next: [create a new flow](new-flow.md).
