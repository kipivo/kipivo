import type { ToolCall } from "@earendil-works/pi-ai";
import contract from "../../../internal/piworker/protocol.json";
import type { Policy } from "./pi-policy";
import type { PluginRequest } from "./pi-plugin";

interface Setup {
  type: "run";
  limit: number;
  model: string;
  provider: string;
  window: number;
  output: number;
  instructions: string;
  messages: { role: string; content: string }[];
  tools: { name: string; description: string; parameters: object }[];
}

type Request =
  | Setup
  | Policy
  | { type: "tokens"; tokens: number }
  | { type: "turn"; step: number; text: string; calls: ToolCall[]; reason: string }
  | { type: "results"; step: number; results: string[] };

type Plugin = { type: "plugin"; plugin: PluginRequest };
type Reply =
  | { type: "measure" | "decision"; value: unknown }
  | { type: "model"; step: number; limit: number }
  | { type: "tools"; step: number; calls: { id: string; name: string }[] }
  | { type: "complete" | "limit"; step: number };

function checkFields(frame: object, keys: string[]) {
  if (
    !keys ||
    Object.keys(frame).length !== keys.length + 3 ||
    !keys.every((key) => Object.hasOwn(frame, key) && Reflect.get(frame, key) != null)
  ) {
    throw Error("invalid fields");
  }
}

export function parseRequest(line: string, seq: number): Request | Plugin {
  if (Buffer.byteLength(line) >= contract.maxFrameBytes) throw Error("oversized frame");
  const frame = JSON.parse(line);
  if (
    seq === 1 &&
    frame?.protocol === contract.pluginVersion &&
    frame.plugin &&
    Object.keys(frame).length === 2
  ) {
    return { type: "plugin", plugin: frame.plugin };
  }
  if (
    frame?.protocol !== contract.version ||
    frame.seq !== seq ||
    typeof frame.type !== "string" ||
    !Object.hasOwn(contract.host, frame.type)
  ) {
    throw Error("incompatible frame");
  }
  const request = frame as Request;
  checkFields(request, contract.host[request.type]);
  if (
    (request.type === "turn" || request.type === "results") &&
    (!Number.isSafeInteger(request.step) || request.step < 1 || request.step > contract.maxTurns)
  )
    throw Error("invalid step");
  switch (request.type) {
    case "run":
      if (
        !Number.isSafeInteger(request.limit) ||
        request.limit < 0 ||
        request.limit > contract.maxTurns ||
        typeof request.model !== "string" ||
        typeof request.provider !== "string" ||
        typeof request.instructions !== "string" ||
        !Number.isSafeInteger(request.window) ||
        request.window < 0 ||
        !Number.isSafeInteger(request.output) ||
        request.output < 0 ||
        !Array.isArray(request.messages) ||
        !Array.isArray(request.tools)
      )
        throw Error("invalid setup");
      break;
    case "turn":
      if (
        typeof request.text !== "string" ||
        typeof request.reason !== "string" ||
        !Array.isArray(request.calls)
      )
        throw Error("invalid turn");
      break;
    case "results":
      if (
        !Array.isArray(request.results) ||
        request.results.length === 0 ||
        request.results.length > contract.maxToolBatch ||
        !request.results.every((value) => typeof value === "string")
      )
        throw Error("invalid tool results");
      break;
    case "tokens":
      if (!Number.isSafeInteger(request.tokens) || request.tokens < 0) throw Error("invalid cost");
      break;
  }
  return request;
}

export function encodeReply(reply: Reply, seq: number) {
  const frame = { protocol: contract.version, seq, ...reply };
  checkFields(frame, contract.worker[reply.type]);
  const line = JSON.stringify(frame);
  if (Buffer.byteLength(line) >= contract.maxFrameBytes) throw Error("oversized frame");
  return line + "\n";
}
