// One isolated Pi loop per Run. Only Go can call providers, grant permissions
// or dispatch a tool. No extensions from the host filesystem are loaded.
import { decide, memoryTool, nextStepsTool } from "./pi-policy";
import { proposalTool } from "./pi-schedule";
import { parseRequest, encodeReply } from "./pi-protocol";
import { createInterface } from "node:readline";
import { toolGroups } from "./pi-parallel";
import { runAgentLoopContinue, type AgentTool, type StreamFn } from "@earendil-works/pi-agent-core";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Message,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
let sequence = 0;
let failed = false;
async function read() {
  const line = await lines.next();
  if (line.done) throw Error("closed pipe");
  return parseRequest(line.value, ++sequence);
}
function send(reply: Parameters<typeof encodeReply>[0]) {
  if (failed) throw Error("closed exchange");
  process.stdout.write(encodeReply(reply, sequence));
}

// Only the host can initiate policy probes, before setup or a model reply.
async function next() {
  for (;;) {
    const frame = await read();
    if (frame.type !== "policy") return frame;
    const value = await decide(frame, async (query) => {
      send({ type: "measure", value: query });
      const reply = await read();
      if (reply.type !== "tokens") throw Error("expected tokens");
      return reply.tokens;
    });
    send({ type: "decision", value });
  }
}
async function main() {
  const setup = await next();
  if (setup.type === "plugin") {
    const { runPlugin } = await import("./pi-plugin");
    process.stdout.write(
      JSON.stringify({ type: "plugin", result: await runPlugin(setup.plugin) }) + "\n",
    );
    return;
  }
  if (setup.type !== "run") throw Error("expected run");
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const model: Model<"openai-completions"> = {
    id: setup.model,
    name: setup.model,
    api: "openai-completions",
    provider: setup.provider,
    baseUrl: "",
    reasoning: false,
    input: ["text"],
    cost,
    contextWindow: setup.window,
    maxTokens: setup.output,
  };
  function answer(text: string, calls: ToolCall[] = []): AssistantMessage {
    return {
      role: "assistant",
      model: model.id,
      api: model.api,
      provider: model.provider,
      timestamp: Date.now(),
      usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
      stopReason: calls.length ? "toolUse" : "stop",
      content: [{ type: "text", text }, ...calls],
    };
  }
  const messages: Message[] = setup.messages.map((m) =>
    m.role === "assistant"
      ? answer(m.content)
      : { role: "user", timestamp: Date.now(), content: m.content },
  );
  if (setup.instructions)
    messages.unshift({ role: "system", content: setup.instructions, timestamp: Date.now() });
  // Pi starts validated tools in parallel. Batch siblings from the same
  // microtask, with one writer and one reader on the private host pipe.
  type Entry = {
    id: string;
    name: string;
    resolve: (text: string) => void;
    reject: (e: unknown) => void;
  };
  const queue: Entry[] = [];
  let tail = Promise.resolve();
  function dispatch(id: string, name: string) {
    return new Promise<string>((resolve, reject) => {
      queue.push({ id, name, resolve, reject });
      if (queue.length !== 1) return;
      queueMicrotask(() => {
        const entries = queue.splice(0);
        tail = tail.then(async () => {
          try {
            for (const batch of toolGroups(entries)) {
              send({ type: "tools", step, calls: batch.map(({ id, name }) => ({ id, name })) });
              const reply = await read();
              if (
                reply.type !== "results" ||
                reply.step !== step ||
                reply.results.length !== batch.length
              )
                throw Error("invalid tool batch");
              batch.forEach((c, i) => c.resolve(reply.results[i]!));
            }
          } catch (error) {
            // Pi may translate tool exceptions into model feedback. A broken
            // pipe must instead stop the loop, including queued siblings.
            failed = true;
            for (const entry of entries) entry.reject(error);
          }
        });
      });
    });
  }
  const tools: AgentTool[] = setup.tools.map((t) => ({
    ...t,
    label: t.name,
    execute: async (id) => {
      const text = await dispatch(id, t.name);
      return { content: [{ type: "text", text }], details: {} };
    },
  }));
  let finished = false;
  let step = 0;
  const limit = setup.limit || 6;
  const stream: StreamFn = async () => {
    if (step >= limit) {
      send({ type: "limit", step });
      throw Error("turn limit");
    }
    send({ type: "model", step: ++step, limit });
    const turn = await next();
    if (turn.type !== "turn" || turn.step !== step) throw Error("invalid turn");
    // A draft ends this turn after Pi validates the tool. Go already has
    // the original arguments. Never retry a malformed draft via the model.
    const proposal = turn.calls.some((c) => c.name === proposalTool);
    const uiProposal = (name: string) =>
      name === proposalTool || name === memoryTool || name === nextStepsTool;
    if (
      proposal &&
      (step !== 1 ||
        turn.reason !== "tool_calls" ||
        !setup.tools.some((t) => t.name === proposalTool) ||
        turn.calls.some((c) => !uiProposal(c.name)))
    )
      throw Error("invalid schedule proposal");
    const memory = turn.calls.some((c) => c.name === memoryTool);
    if (memory && (turn.reason !== "tool_calls" || !setup.tools.some((t) => t.name === memoryTool)))
      throw Error("invalid memory proposal");
    const nextSteps = turn.calls.some((c) => c.name === nextStepsTool);
    if (
      nextSteps &&
      (turn.reason !== "tool_calls" || !setup.tools.some((t) => t.name === nextStepsTool))
    )
      throw Error("invalid next steps proposal");
    // Only this model response counts. Commentary before a search cannot
    // substitute for the answer that should follow it.
    const uiOnly = turn.calls.length > 0 && turn.calls.every((c) => uiProposal(c.name));
    finished =
      (proposal && step === 1 && uiOnly) ||
      turn.reason !== "tool_calls" ||
      (uiOnly && /\P{White_Space}/u.test(turn.text));
    const message = answer(turn.text, turn.calls);
    const events = createAssistantMessageEventStream();
    events.push({ type: "done", reason: turn.calls.length ? "toolUse" : "stop", message });
    return events;
  };
  await runAgentLoopContinue(
    { messages, tools },
    {
      model,
      toolExecution: "parallel",
      convertToLlm: (m) => m,
      finishTurn: () => (finished ? { action: "end" } : undefined),
    },
    () => {},
    undefined,
    stream,
  );
  send({ type: "complete", step });
}
main()
  .catch(() => {
    process.exitCode = 1;
  })
  .finally(() => input.close());
