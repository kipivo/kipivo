import { execFileSync } from "node:child_process";
import protocol from "../internal/piworker/protocol.json";

// Exercise the native helper without a system Bun, provider or account.
export function verifyWorker(helper: string) {
  const frames = [
    { type: "policy", op: "ready", args: {} },
    {
      type: "run",
      limit: 1,
      provider: "test",
      model: "fixture",
      window: 1024,
      output: 32,
      instructions: "",
      messages: [{ role: "user", content: "test" }],
      tools: [],
    },
    { type: "turn", step: 1, reason: "stop", text: "ok", calls: [] },
  ];
  const input = frames
    .map((frame, i) => JSON.stringify({ ...frame, protocol: protocol.version, seq: i + 1 }) + "\n")
    .join("");
  const output = execFileSync(helper, [], {
    input,
    encoding: "utf8",
    timeout: 20000,
    env: { LANG: "en_US.UTF-8" },
  });
  const lines = output.trimEnd().split("\n");
  const expected = ["decision", "model", "complete"];
  if (lines.length !== expected.length || !output.endsWith("\n"))
    throw Error("Incomplete Pi smoke test");
  for (const [i, line] of lines.entries()) {
    const frame = JSON.parse(line);
    if (
      frame.protocol !== protocol.version ||
      frame.seq !== i + 1 ||
      frame.type !== expected[i] ||
      (i === 0 ? frame.value !== true : frame.step !== 1)
    )
      throw Error("Invalid Pi smoke test result");
  }
}
