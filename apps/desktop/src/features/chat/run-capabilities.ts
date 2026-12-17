import type { RunCapabilitiesQuery, ToolAccess } from "../../mygo.gen";
import { chatClient } from "./bridge";

export function canRequestTool(access?: ToolAccess) {
  return access === "requires_approval" || access === "granted";
}

// Both the debounced read and a fast submission use the same local query.
// Neither path sends the draft or any grant to the capability resolver.
export async function readRunCapabilities(input: RunCapabilitiesQuery, signal: AbortSignal) {
  const result = await chatClient.query("run.capabilities", input, signal);
  if (result.model.providerId !== input.providerId || result.model.modelId !== input.modelId)
    throw new Error("Mismatched model capabilities");
  return result;
}
