import { fail } from "./errors.js";
import { maxReplyLength } from "./interactive.js";
import { isRecord } from "./records.js";
import type { Receive } from "./session.js";
import { activity } from "./steps.js";

// A prompt can span tool calls and automatic retries. Only the final assistant
// message determines whether the settled run produced a complete answer.
export function piReply(receive: Receive) {
  const steps = activity(receive);
  let length = 0;
  let partial = "";
  let result: string | undefined = "REPLY_INCOMPLETE";

  function account(size: number) {
    length += size;
    if (length > maxReplyLength) fail("EVENT_TOO_LARGE");
  }

  function update(record: Record<string, unknown>) {
    const { type, message, assistantMessageEvent: event } = record;
    if (type === "tool_execution_start" || type === "tool_execution_end") return steps.tool(record);
    if ("message" in record && (!isRecord(message) || message.role !== "assistant")) return;
    if (type === "message_start") result = "REPLY_INCOMPLETE";
    if (type === "message_update") {
      // Pi's wire format omits the cumulative message on delta events.
      if (!isRecord(event) || event.type !== "text_delta") return;
      if (typeof event.delta !== "string") fail("PI_FAILED");
      if (!event.delta) return;
      result = "REPLY_INCOMPLETE";
      account(event.delta.length);
      receive({ type: partial ? "delta" : "message", text: event.delta });
      partial += event.delta;
      return;
    }
    if (type !== "message_end" || !isRecord(message)) return;
    const { stopReason, content } = message;
    if (stopReason === "error" || stopReason === "aborted") {
      result = stopReason === "error" ? "PI_FAILED" : "STOPPED";
      partial = "";
      return;
    }
    if (!Array.isArray(content)) fail("PI_FAILED");
    let text = "";
    for (const part of content) {
      if (!isRecord(part) || part.type !== "text") continue;
      if (typeof part.text !== "string") fail("PI_FAILED");
      text += part.text;
    }
    // The final message is authoritative, including when the model sent no deltas.
    account(Math.max(0, text.length - partial.length));
    if (text !== partial) receive({ type: partial ? "replace" : "message", text });
    partial = "";
    result = stopReason === "stop" && text.trim() ? undefined : "REPLY_INCOMPLETE";
  }
  return { update, result: () => result };
}
