import { isLocationCorrection } from "./geocode.js";
import type { Context } from "@earendil-works/pi-ai";
import type { PiHandler } from "../../adapters/pi-catalog.js";

// The user explicitly requested a location lookup, not a fresh selection
// from every enabled capability. Keep the question intact and narrow access.
export function weatherRecovery(context: Context, execute: PiHandler, original: string) {
  let attempted = false;
  const executeTool: PiHandler = async (call, signal) => {
    signal.throwIfAborted();
    const value = call.arguments?.location;
    if (
      attempted ||
      call.name !== "get_weather" ||
      typeof value !== "string" ||
      !isLocationCorrection(original, value)
    ) {
      return {
        isError: true,
        text: "Location unresolved. Ask the user to clarify without further calls.",
      };
    }
    attempted = true;
    return execute(call, signal);
  };
  return {
    context: {
      ...context,
      tools: context.tools?.filter((t) => t.name === "get_weather"),
      systemPrompt: [
        context.systemPrompt,
        "The literal /weather argument returned not_found. Ask for the region or local spelling. Only if the original contains obvious extra request wording may you make one corrected lookup using a verbatim substring. Never drop administrative qualifiers, retry the same name or substitute another place.",
      ].join("\n"),
    },
    executeTool,
    maxToolRounds: 1,
  };
}
