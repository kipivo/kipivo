import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

type PiRequest = { id: string; type: "abort" } | { id: string; type: "prompt"; message: string };

const args = process.argv.slice(2);
const emit = (data: Record<string, unknown>) => process.stdout.write(JSON.stringify(data) + "\n");
const flags = (...list: string[]) => list.forEach((value) => assert.ok(args.includes(value)));
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
assert.ok(!args.some((arg) => arg.includes("fixture prompt")));
if (args[0] === "exec") {
  flags("--json", "--sandbox", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check");
  assert.equal(args.at(-1), "-");
  let body = "";
  for await (const line of input) body += line + "\n";
  if (body.startsWith("resume") || body.startsWith("stop") || body.includes("bad id")) {
    flags("resume", "ab-1234");
  } else assert.ok(!args.includes("resume"));
  if (body.includes("workspace")) flags("workspace-write");
  else flags("read-only");
  if (body.includes("bad id")) {
    emit({ type: "thread.started", thread_id: "--unexpected" });
    process.exit(0);
  }
  emit({ type: "thread.started", thread_id: "ab-1234" });
  emit({
    type: "item.started",
    item: { id: "a", type: "command_execution", command: "private command" },
  });
  if (body.startsWith("stop")) await new Promise((resolve) => setTimeout(resolve, 25000));
  emit({
    type: "item.completed",
    item: {
      id: "a",
      type: "command_execution",
      aggregated_output: "private output",
      status: "completed",
    },
  });
  emit({
    type: "item.completed",
    item: { id: "b", type: "agent_message", text: "Codex fixture ready" },
  });
  if (!body.includes("break")) emit({ type: "turn.completed" });
} else {
  flags(
    "--mode",
    "rpc",
    "--offline",
    "--no-extensions",
    "--no-mcp",
    "--no-context-files",
    "--no-session",
    "--no-approve",
    "--no-skills",
    "--no-themes",
    "--no-prompt-templates",
  );
  const writable = args.includes("--extension");
  if (writable) {
    flags("read,grep,find,ls,project_edit,project_write");
    const extension = args[args.indexOf("--extension") + 1];
    assert.ok(extension && extension.endsWith(".ts"));
    assert.match(readFileSync(extension, "utf8"), /workspaceOperations/);
  } else flags("read,grep,find,ls");
  for await (const line of input) {
    const request: PiRequest = JSON.parse(line);
    emit({ type: "response", command: request.type, success: true, id: request.id });
    if (request.type === "abort") {
      emit({ type: "agent_settled", aborted: true });
      continue;
    }
    assert.equal(request.type, "prompt");
    assert.ok(typeof request.message === "string");
    assert.equal(request.message.includes("workspace"), writable);
    emit({ type: "message_end", message: { role: "user", content: "private input" } });
    emit({
      type: "tool_execution_start",
      toolName: "read",
      toolCallId: "one",
      args: { path: "private" },
    });
    if (request.message.startsWith("stop")) continue;
    emit({ type: "tool_execution_end", toolName: "read", toolCallId: "one", result: "private" });
    emit({
      type: "message_end",
      message: { role: "assistant", stopReason: "error", errorMessage: "private failure" },
    });
    emit({ type: "agent_end" });
    emit({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "streamed partial" },
    });
    emit({
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "private" },
          { type: "text", text: "Pi fixture ready" },
        ],
        stopReason: "stop",
      },
    });
    emit({ type: "agent_settled", aborted: false });
  }
}
