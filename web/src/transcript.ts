// An agent step's transcript (runs/<runId>/steps/<step>.jsonl) as the inspector shows it, and how to resume its session.
import type { Usage } from "../../src/model/run.ts";
import type { Transcript } from "../../src/server/run-source.ts";

export type Entry = { who: "prompt" | "agent" | "thought" | "tool" | "note"; text: string; at: string };

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Folds the journal's lines into what a person reads: streamed chunks joined, each tool call once with its last status. */
export function transcriptEntries(lines: Transcript["lines"]): Entry[] {
  const out: Entry[] = [];
  const tools = new Map<string, Entry & { title: string }>();
  const add = (e: Entry) => (out.push(e), e);
  for (const l of lines) {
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
      case "resume_failed":
        add({ who: "note", text: `Could not resume session ${text(l.sessionId)}: ${text(l.error)}`, at: l.at });
        break;
      case "usage_update":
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
 * The command that opens a step's last session in the agent's own CLI, or null for an agent without a known one.
 * shortcut: resuming an ACP adapter's session in the agent's CLI is not verified live (decisions.md, still open); check it in #28.
 */
export function resumeCommand(agent: string | null, sessionId: string | undefined): string | null {
  if (!sessionId) return null;
  const quoted = /^[\w.-]+$/.test(sessionId) ? sessionId : `'${sessionId.replace(/'/g, `'\\''`)}'`;
  if (agent === "claude") return `claude --resume ${quoted}`;
  if (agent === "copilot") return `copilot --resume ${quoted}`;
  return null;
}

/** A step's cost as the agent reported it, or "n/a" where it reports none (decision 10). */
export const costLabel = (cost: Usage["cost"] | null | undefined) => (cost ? `${cost.currency === "USD" ? "$" : `${cost.currency} `}${cost.amount.toFixed(cost.amount < 1 ? 3 : 2)}` : "n/a");
