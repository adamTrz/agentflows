// An agent step's transcript (runs/<runId>/steps/<step>.jsonl) as the inspector shows it, and how to resume its session.
import { isRuntimeMode } from "../../src/model/flow.ts";
import { BY_FOLDERS, BY_PERSON, BY_RUNNER, BY_STEP_APPROVAL } from "../../src/model/permission.ts";
import type { Usage } from "../../src/model/run.ts";
import type { Transcript } from "../../src/runs/run-source.ts";

export type Entry = { who: "prompt" | "agent" | "thought" | "tool" | "note"; text: string; at: string };

/** The session updates a session/load replay sends again. */
const REPLAYED = new Set(["user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan", "usage_update"]);

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Folds the journal's lines into what a person reads: streamed chunks joined, each tool call once with its last status. */
export function transcriptEntries(lines: Transcript["lines"]): Entry[] {
  const out: Entry[] = [];
  const tools = new Map<string, Entry & { title: string }>();
  const add = (e: Entry) => (out.push(e), e);
  // session/load replays the whole earlier session; it is already shown above, so it is skipped up to the next prompt.
  let replaying = false;
  for (const l of lines) {
    if (l.kind === "resuming") {
      replaying = l.method === "session/load";
      add({ who: "note", text: `Resuming session ${text(l.sessionId)}${replaying ? " (its history replayed, not shown again)" : ""}`, at: l.at });
      continue;
    }
    if (replaying && REPLAYED.has(l.kind)) continue;
    if (l.kind === "prompt") replaying = false;
    const chunk = (l.content as { type?: string; text?: string } | undefined)?.type === "text" ? text((l.content as { text: string }).text) : "";
    switch (l.kind) {
      case "prompt":
        add({ who: "prompt", text: text(l.text), at: l.at });
        break;
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const who = l.kind === "agent_message_chunk" ? "agent" : "thought";
        const last = out.at(-1);
        if (last?.who === who) last.text += chunk;
        else add({ who, text: chunk, at: l.at });
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        const id = text(l.toolCallId);
        const known = tools.get(id);
        const title = text(l.title) || known?.title || "tool call";
        const status = text(l.status);
        if (known) {
          known.title = title;
          known.text = status ? `${title} (${status})` : title;
        } else tools.set(id, Object.assign(add({ who: "tool", text: status ? `${title} (${status})` : title, at: l.at }), { title }));
        break;
      }
      case "session":
        add({ who: "note", text: `${l.resumed ? "Resumed" : "Opened"} session ${text(l.sessionId)} (${text(l.runtimeMode)}, from the ${text(l.runtimeModeFrom)})`, at: l.at });
        break;
      case "model":
        add({ who: "note", text: `Model: ${text(l.reported) || text(l.requested) || "agent default"}${l.requested && l.reported !== l.requested ? ` (asked for ${text(l.requested)})` : ""}`, at: l.at });
        break;
      case "submitted":
        add({ who: "note", text: `Submitted a result${l.exit ? ` with exit ${text(l.exit)}` : ""}`, at: l.at });
        break;
      case "cancel_sent":
        add({ who: "note", text: `Cancel sent${l.reason ? `: ${text(l.reason)}` : ""}`, at: l.at });
        break;
      case "permission_requested":
        add({ who: "note", text: `Asked for permission: ${text((l.toolCall as { title?: string } | null)?.title) || "a tool call"}`, at: l.at });
        break;
      case "permission_answered": {
        const title = text(l.title) || "a tool call";
        const answer = l.allowed ? "Allowed" : "Denied";
        // `by` is who answered: the runner for its own tool (#273), for a read inside its folders or a call like one a
        // person approved for this step (#478), a person for a question, or the step's runtime mode.
        const by = text(l.by);
        const said =
          by === BY_RUNNER
            ? `${BY_RUNNER} ${answer.toLowerCase()} its own tool without asking: ${title}`
            : by === BY_PERSON
              ? `${answer}${l.always ? " for this step" : ""} when asked: ${title}`
              : by === BY_FOLDERS
                ? `Allowed without asking, as it only reads inside the step's folder or the run's files: ${title}`
                : by === BY_STEP_APPROVAL
                  ? `Allowed without asking, like a call approved for this step: ${title}`
                  : isRuntimeMode(by)
                    ? `${answer} by the ${by} mode: ${title}`
                    : `${answer}: ${title}`;
        add({ who: "note", text: said, at: l.at });
        break;
      }
      // A T3 agent step's thread messages (#380): T3 gives whole messages, a user's as the prompt.
      case "t3_message":
        add({ who: l.role === "user" ? "prompt" : "agent", text: text(l.text), at: l.at });
        break;
      case "t3_error":
        add({ who: "note", text: `T3 reported: ${text(l.text)}`, at: l.at });
        break;
      case "resume_failed":
        add({ who: "note", text: `Could not resume session ${text(l.sessionId)}: ${text(l.error)}`, at: l.at });
        break;
      case "usage_update":
      case "user_message_chunk":
      case "plan":
      case "current_mode_update":
      case "available_commands_update":
      case "agent":
      case "mode":
        break;
      default:
        add({ who: "note", text: l.kind.replace(/_/g, " "), at: l.at });
    }
  }
  return out.filter((e) => e.text.trim());
}

/**
 * The command that opens a step's last session in the agent's own CLI, or null for an agent without a known one or an
 * id that is not a plain token: the agent picks the id, so it must never read as an option or need quoting.
 * shortcut: resuming an ACP adapter's session in the agent's CLI is not verified live; check it in #28.
 */
export function resumeCommand(agent: string | null, sessionId: string | undefined): string | null {
  if (!sessionId || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(sessionId)) return null;
  if (agent === "claude") return `claude --resume ${sessionId}`;
  if (agent === "copilot") return `copilot --resume ${sessionId}`;
  // shortcut: that the ACP session id is the Codex thread id is not verified; check it in #116.
  if (agent === "codex") return `codex resume ${sessionId}`;
  return null;
}

/** A step's cost as the agent reported it, or "n/a" where it reports none (docs/guide/running.md). */
export const costLabel = (cost: Usage["cost"] | null | undefined) => (cost ? `${cost.currency === "USD" ? "$" : `${cost.currency} `}${cost.amount.toFixed(cost.amount < 1 ? 3 : 2)}` : "n/a");
