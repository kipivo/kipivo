import { expect, test } from "vitest";
import contract from "../../../internal/piworker/protocol.json";
import { encodeReply, parseRequest } from "./pi-protocol";

const header = { protocol: contract.version, seq: 2 };
const costs = { ...header, type: "tokens", tokens: 42 };

test("the manifest describes both directions of every agent exchange", () => {
  expect(parseRequest(JSON.stringify(costs), 2)).toEqual(costs);
  const tools = { type: "tools" as const, step: 1, calls: [{ id: "one", name: "echo" }] };
  const line = encodeReply(tools, 2);
  expect(line.endsWith("\n")).toBe(true);
  expect(JSON.parse(line)).toEqual({ ...header, ...tools });
});

test.each([
  ["outdated version", { ...costs, protocol: contract.version - 1 }],
  ["missing version", { ...costs, protocol: undefined }],
  ["repeated sequence", { ...costs, seq: 1 }],
  ["skipped sequence", { ...costs, seq: 3 }],
  ["unknown kind", { ...costs, type: "dispatch" }],
  ["invalid kind", { ...costs, type: ["tokens"] }],
  ["extra action", { ...costs, calls: [] }],
  ["invalid count", { ...costs, tokens: -1 }],
  ["invalid results", { ...header, type: "results", step: 1, results: [{}] }],
  ["empty batch", { ...header, type: "results", step: 1, results: [] }],
  ["invalid step", { ...header, type: "results", step: 0, results: ["ok"] }],
  [
    "oversized batch",
    { ...header, type: "results", step: 1, results: Array(contract.maxToolBatch + 1).fill("ok") },
  ],
  ["missing step", { ...header, type: "turn", text: "", reason: "stop", calls: [] }],
  ["plugin during a run", { protocol: contract.pluginVersion, plugin: { source: "test" } }],
])("rejects %s", (_name, input) => {
  expect(() => parseRequest(JSON.stringify(input), 2)).toThrow();
});

test("size bound counts UTF-8 bytes before parsing", () => {
  const text = "界".repeat(Math.ceil(contract.maxFrameBytes / 3));
  expect(() => parseRequest(text, 1)).toThrow("oversized frame");
});
