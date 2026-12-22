import { methods, type AnyMessage } from "@agentclientprotocol/sdk";
import { fail } from "./errors.js";
import { isRecord, parseRecord } from "./records.js";

// Keep diagnostics, tool arguments and private reasoning out of the SDK's
// notification handlers. The SDK validates and correlates the responses.
export function decodeMessage(
  line: string,
  sessionId?: string,
  onTool?: (event: Record<string, unknown>) => void,
): AnyMessage | undefined {
  const record = parseRecord(line);
  if (!record || record.jsonrpc !== "2.0") fail("ACP_FAILED");
  const { method, id, params } = record;
  if (typeof method === "string") {
    if ("id" in record) {
      if (!(
        typeof id === "string" ||
        (typeof id === "number" && Number.isSafeInteger(id)) ||
        id === null
      ))
        fail("ACP_FAILED");
      // Reject all requests. Only the active session may update the public
      // status of a tool call. Its permission options never leave this decoder.
      if (
        method === methods.client.session.requestPermission &&
        sessionId &&
        isRecord(params) &&
        params.sessionId === sessionId &&
        isRecord(params.toolCall)
      ) {
        onTool?.({ sessionUpdate: "permission_denied", toolCallId: params.toolCall.toolCallId });
      }
      return { jsonrpc: "2.0", id, method };
    }
    if (
      method !== methods.client.session.update ||
      !sessionId ||
      !isRecord(params) ||
      params.sessionId !== sessionId
    )
      return;
    const { update } = params;
    if (!isRecord(update)) return;
    const { sessionUpdate, content } = update;
    if (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update") {
      onTool?.(update);
      return;
    }
    if (sessionUpdate !== "agent_message_chunk" || !isRecord(content) || content.type !== "text")
      return;
    if (typeof content.text !== "string") fail("ACP_FAILED");
    return {
      jsonrpc: "2.0",
      method,
      params: {
        sessionId,
        update: { sessionUpdate, content: { type: "text", text: content.text } },
      },
    };
  }
  // The SDK generates numeric request IDs. Never forward an arbitrary string
  // where an unmatched response ID could appear in its diagnostics.
  if (
    "method" in record ||
    typeof id !== "number" ||
    !Number.isSafeInteger(id) ||
    Object.hasOwn(record, "error") === Object.hasOwn(record, "result")
  )
    fail("ACP_FAILED");
  if ("error" in record)
    return { jsonrpc: "2.0", id, error: { code: -32603, message: "ACP_FAILED" } };
  return { jsonrpc: "2.0", id, result: record.result };
}
