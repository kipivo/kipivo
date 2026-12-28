// Disposable ACP v1 peer. The Go test supplies a pinned Bun shebang.
import { createInterface } from "node:readline";

type RequestId = string | number;
type Capabilities = {
  terminal?: boolean;
  fs?: { readTextFile?: boolean; writeTextFile?: boolean };
};
type ClientResult = {
  outcome?: { outcome: string; optionId?: string };
  content?: string;
  terminalId?: string;
  exitCode?: number | null;
  output?: string;
};
type HostFrame =
  | {
      method: "initialize";
      id: RequestId;
      params: { protocolVersion: number; clientCapabilities?: Capabilities };
    }
  | { method: "session/new"; id: RequestId; params: { cwd: string; mcpServers: unknown[] } }
  | {
      method: "session/prompt";
      id: RequestId;
      params: { sessionId: string; prompt: { type: string; text: string }[] };
    }
  | { method: "session/cancel"; id?: never; params: { sessionId: string } }
  | {
      method?: never;
      id: number;
      params?: never;
      result?: ClientResult;
      error?: { message?: string };
    };

type ClientCalls = {
  "session/request_permission": {
    toolCall: { toolCallId: string; title: string; kind: string };
    options: { kind: string; name: string; optionId: string }[];
  };
  "fs/read_text_file": { path: string };
  "fs/write_text_file": { path: string; content: string };
  "terminal/create": { command: string; args: string[]; outputByteLimit: number };
  "terminal/wait_for_exit": { terminalId: string };
  "terminal/output": { terminalId: string };
  "terminal/release": { terminalId: string };
};

const write = (packet: Record<string, unknown>) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n");
const done = (id: RequestId, result: Record<string, unknown>) => write({ id, result });
function update(update: Record<string, unknown>, sessionId = "one") {
  write({ method: "session/update", params: { sessionId, update } });
}
function message(text: string, sessionId = "one") {
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } }, sessionId);
}

let turn = 0;
let pending: RequestId | undefined;
let next = 100;
const waiting = new Map<number, PromiseWithResolvers<ClientResult>>();
// Keep consuming stdin while the host handles a tool request.
function call<M extends keyof ClientCalls>(
  method: M,
  params: ClientCalls[M] & { sessionId: string },
) {
  const id = next++;
  const reply = Promise.withResolvers<ClientResult>();
  waiting.set(id, reply);
  write({ method, id, params });
  return reply.promise;
}

function finish(text: string) {
  message(text);
  if (pending !== undefined) done(pending, { stopReason: "end_turn" });
  pending = undefined;
}
function fail(error: unknown) {
  finish("fixture failure: " + (error instanceof Error ? error.message : "request failed"));
}

// The first turn proves the host answers only what the user approved: one
// permission request, then a write and a read through the client.
async function firstTurn() {
  const { outcome } = await call("session/request_permission", {
    sessionId: "one",
    toolCall: { toolCallId: "t", title: "Write the fixture note", kind: "edit" },
    options: [
      { kind: "allow_once", name: "Allow once", optionId: "yes" },
      { kind: "reject_once", name: "Reject", optionId: "no" },
    ],
  });
  if (outcome?.outcome !== "selected" || outcome.optionId !== "yes") throw new Error("permission");
  const file = { sessionId: "one", path: process.cwd() + "/acp-note.txt" };
  await call("fs/write_text_file", { ...file, content: "written by acp" });
  const { content } = await call("fs/read_text_file", file);
  if (content !== "written by acp") throw new Error("read");
  update({ sessionUpdate: "tool_call_update", toolCallId: "t", status: "completed" });
  message("Hello ");
  finish("ACP");
}

async function terminal(command: string, args: string[]) {
  const { terminalId } = await call("terminal/create", {
    sessionId: "one",
    command,
    args,
    outputByteLimit: 4096,
  });
  if (!terminalId) throw new Error("terminal");
  const params = { sessionId: "one", terminalId };
  const { exitCode } = await call("terminal/wait_for_exit", params);
  const { output } = await call("terminal/output", params);
  await call("terminal/release", params);
  return { exitCode, output };
}

async function toolsTurn() {
  const { content } = await call("fs/read_text_file", {
    sessionId: "one",
    path: process.cwd() + "/sample.txt",
  });
  if (!content?.includes("original fixture")) throw new Error("read");
  const { exitCode, output } = await terminal("/bin/sh", ["-c", "printf acp-terminal"]);
  if (exitCode !== 0) throw new Error("exit");
  if (!output?.includes("acp-terminal")) throw new Error("output");
  finish("tools ok");
}

// Verify that approved terminal commands cannot read secrets outside the project root.
async function sandboxTurn(secretPath: string) {
  const { exitCode, output } = await terminal("/bin/cat", [secretPath]);
  if (exitCode === 0) throw new Error("sandbox-escape");
  if (output?.includes("OUTSIDE_SECRET_TOKEN")) throw new Error("secret-leaked");
  finish("sandbox blocked");
}

for await (const line of createInterface({ input: process.stdin })) {
  const frame: HostFrame = JSON.parse(line);
  const { method, id, params } = frame;
  if (method === "initialize") {
    const caps = params.clientCapabilities ?? {};
    if (
      params.protocolVersion !== 1 ||
      caps.terminal !== true ||
      caps.fs?.readTextFile !== true ||
      caps.fs?.writeTextFile !== true
    )
      process.exit(3);
    done(id, { protocolVersion: 1, agentCapabilities: {} });
  } else if (method === "session/new") {
    if (params.cwd !== process.cwd() || params.mcpServers.length) process.exit(3);
    done(id, { sessionId: "one" });
  } else if (method === "session/prompt") {
    if (
      params.sessionId !== "one" ||
      params.prompt.length !== 1 ||
      params.prompt[0]?.type !== "text"
    )
      process.exit(4);
    const request = params.prompt[0].text;
    if (request.endsWith("fixture-die")) {
      message("incomplete fixture");
      process.stdout.write("", () => process.exit(6));
      continue;
    }
    if (request.endsWith("fixture-restore")) {
      if (!request.includes("Assistant: Hello ACP") || request.includes("incomplete fixture"))
        process.exit(7);
      message("resumed");
      done(id, { stopReason: "end_turn" });
      continue;
    }
    if (request.endsWith("fixture-stall")) {
      message("stalling");
      continue;
    }
    if (request.endsWith("fixture-tools")) {
      pending = id;
      void toolsTurn().catch(fail);
      continue;
    }
    if (request.startsWith("fixture-sandbox:")) {
      pending = id;
      void sandboxTurn(request.slice("fixture-sandbox:".length)).catch(fail);
      continue;
    }
    turn++;
    pending = id;
    if (turn === 1) {
      message("wrong session", "other");
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "private" } });
      update({
        sessionUpdate: "tool_call",
        toolCallId: "t",
        title: "private",
        status: "in_progress",
      });
      void firstTurn().catch(fail);
    } else if (turn === 2) {
      message("interrupt");
    } else {
      message("after cancel");
      done(id, { stopReason: "end_turn" });
      pending = undefined;
    }
  } else if (method === "session/cancel") {
    if (pending === undefined) continue;
    done(pending, { stopReason: "cancelled" });
    pending = undefined;
  } else if (!method) {
    const waitingFor = waiting.get(id);
    if (!waitingFor) continue;
    waiting.delete(id);
    if (frame.error) waitingFor.reject(new Error(frame.error.message ?? "request failed"));
    else waitingFor.resolve(frame.result ?? {});
  }
}
