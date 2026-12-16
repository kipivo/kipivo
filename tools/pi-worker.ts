// One isolated Pi loop per Run. Only Go can call providers, grant permissions
// or dispatch a tool. No extensions from the host filesystem are loaded.
import { decide, type Policy } from "./pi-policy";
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
async function read<T>(): Promise<T> {
  const line = await lines.next();
  if (line.done || line.value.length > 16 * 1024 * 1024) throw Error("invalid frame");
  return JSON.parse(line.value) as T;
}
function send(data: object) {
  process.stdout.write(JSON.stringify(data) + "\n");
}
interface Setup {
  plugin?: import("./pi-plugin").PluginRequest;
  protocol: number;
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
// Between model turns the host can request a projection on the same pipe.
// A policy probe can never become a tool, plugin or model invocation.
let sequence = 0;
async function next<T>(): Promise<T> {
  for (;;) {
    const frame = await read<Policy | { type?: undefined } | Setup>();
    if (frame.type !== "policy") return frame as T;
    if (frame.protocol !== 2 || frame.seq !== ++sequence) throw Error("invalid sequence");
    const value = await decide(frame, async (query) => {
      send({ type: "measure", seq: frame.seq, value: query });
      const reply = await read<{ type: string; seq: number; tokens: number }>();
      if (
        reply.type !== "tokens" ||
        reply.seq !== frame.seq ||
        !Number.isSafeInteger(reply.tokens) ||
        reply.tokens < 0
      )
        throw Error("invalid cost");
      return reply.tokens;
    });
    send({ type: "decision", seq: frame.seq, value });
  }
}
async function main() {
  const setup = await next<Setup>();
  if (setup.protocol === 1 && setup.plugin && sequence === 0) {
    const { runPlugin } = await import("./pi-plugin");
    send({ type: "plugin", result: await runPlugin(setup.plugin) });
    return;
  }
  if (
    setup.protocol !== 2 ||
    setup.type !== "run" ||
    !Number.isSafeInteger(setup.limit) ||
    setup.limit < 0
  )
    throw Error("incompatible worker");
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
              if (batch.length === 1) {
                const call = batch[0]!;
                send({ type: "tool", id: call.id, name: call.name });
                call.resolve((await read<{ text: string }>()).text);
              } else {
                send({ type: "tools", calls: batch.map(({ id, name }) => ({ id, name })) });
                const { results } = await read<{ results: string[] }>();
                if (results.length !== batch.length) throw Error("invalid tool batch");
                batch.forEach((c, i) => c.resolve(results[i]!));
              }
            }
          } catch (error) {
            for (const entry of entries) entry.reject(error);
            throw error;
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
    const turn = await next<{ text: string; calls: ToolCall[]; reason: string }>();
    finished = turn.reason !== "tool_calls";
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
  send({ type: "complete" });
}
main()
  .catch(() => {
    send({ type: "error" });
    process.exitCode = 1;
  })
  .finally(() => input.close());
