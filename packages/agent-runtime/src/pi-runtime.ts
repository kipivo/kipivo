import {
  hasReportedUsage,
  toolLoopGuard,
  type ModelRates,
  type UsageReservation,
} from "./metering";
import { Agent, type AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model, UserMessage } from "@earendil-works/pi-ai";
import { streamSimple as streamOpenAi } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as streamAnthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { makeTools } from "./pi-tools";
import {
  botPromptLimit,
  BotRuntimeError,
  type BotDispatchResult,
  type BotRuntime,
  type BotRuntimeEvent,
  type BotTurn,
  type BotTurnHooks,
  type BotTurnInput,
} from "./runtime";

const budget = {
  time: 120_000,
  requestTime: 30_000,
  requests: 6,
  contextCalls: 4,
  steerMessages: 8,
  userText: botPromptLimit,
  systemPrompt: 48_000,
  historyEntry: 8_000,
  historyText: 32_000,
  steeringText: 32_000,
  replyText: 16_000,
};

const zeroCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
type ProviderModel = Model<"openai-completions"> | Model<"anthropic-messages">;
type ErrorCode = BotRuntimeError["code"];

export type DefaultRuntimeConfig = {
  KIPIVO_BOT_API_KEY?: string;
  KIPIVO_BOT_MODEL?: string;
  KIPIVO_BOT_BASE_URL?: string;
  KIPIVO_BOT_INPUT_CENTS_PER_MILLION?: string;
  KIPIVO_BOT_OUTPUT_CENTS_PER_MILLION?: string;
};

export type RuntimeDependencies = {
  createEndpointFetch?: (
    endpoint: URL,
    signal: AbortSignal,
  ) => (input: URL, init?: RequestInit) => Promise<Response>;
  onReleaseError?: () => void;
};

export function createDefaultBotRuntime(
  env: DefaultRuntimeConfig,
  dependencies?: RuntimeDependencies,
): BotRuntime | undefined {
  const apiKey = env.KIPIVO_BOT_API_KEY?.trim();
  const modelId = env.KIPIVO_BOT_MODEL?.trim();
  const endpoint = env.KIPIVO_BOT_BASE_URL?.trim();
  if (!apiKey && !modelId && !endpoint) return;
  if (!apiKey || !modelId)
    throw new Error("Cloud Bot runtime requires a configured key and model.");

  const inputRate = Number(env.KIPIVO_BOT_INPUT_CENTS_PER_MILLION?.trim() || undefined);
  const outputRate = Number(env.KIPIVO_BOT_OUTPUT_CENTS_PER_MILLION?.trim() || undefined);
  const validRate = (rate: number) => Number.isInteger(rate) && rate >= 0 && rate <= 10_000_000;
  return providerRuntime(
    {
      apiKey,
      model: modelId,
      baseUrl: baseUrl(endpoint),
      provider: endpoint ? "kipivo-model-endpoint" : "openai",
      rates:
        validRate(inputRate) && validRate(outputRate)
          ? { inputCentsPerMillion: inputRate, outputCentsPerMillion: outputRate }
          : undefined,
    },
    dependencies,
  );
}

export type ProviderConfiguration = {
  apiKey: string;
  model: string;
  baseUrl?: string;
  provider: string;
  rates?: ModelRates;
  thinking?: "off" | "low" | "medium" | "high" | null;
  pinned?: boolean;
  fetch?: (...args: Parameters<typeof fetch>) => Promise<Response>;
};

export function providerRuntime(
  config: ProviderConfiguration,
  dependencies: RuntimeDependencies = {},
): BotRuntime {
  const anthropic = config.provider === "anthropic";
  const model: ProviderModel = {
    id: config.model,
    name: config.model,
    api: anthropic ? "anthropic-messages" : "openai-completions",
    provider: config.provider,
    baseUrl: baseUrl(config.baseUrl ?? (anthropic ? "https://api.anthropic.com" : undefined)),
    input: ["text"],
    reasoning: !!config.thinking && config.thinking !== "off",
    contextWindow: 64_000,
    maxTokens: 2_048,
    cost: zeroCost,
  };
  return { start: (input, hooks) => startTurn(model, config, input, hooks, dependencies) };
}

function baseUrl(endpoint?: string): string {
  const url = URL.parse(endpoint ?? "https://api.openai.com/v1");
  const loopback = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !url ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Invalid cloud Bot runtime endpoint.");
  }
  return url.href.replace(/\/+$/, "");
}

function createTransport(
  model: ProviderModel,
  config: ProviderConfiguration,
  signal: AbortSignal,
  createEndpointFetch: RuntimeDependencies["createEndpointFetch"],
): typeof fetch {
  const anthropic = model.api === "anthropic-messages";
  const endpoint = new URL(`${model.baseUrl}${anthropic ? "/v1/messages" : "/chat/completions"}`);
  const endpointFetch = config.pinned ? createEndpointFetch?.(endpoint, signal) : undefined;
  if (config.pinned && !endpointFetch) {
    throw new Error("Pinned cloud Bot runtime requires an endpoint transport.");
  }
  async function transport(
    request: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) {
    const url = new URL(request instanceof Request ? request.url : request);
    if (url.href !== endpoint.href) throw new Error("Unexpected cloud Bot runtime destination.");
    const headers = new Headers(
      init?.headers ?? (request instanceof Request ? request.headers : {}),
    );
    if (anthropic) {
      headers.delete("authorization");
      headers.set("x-api-key", config.apiKey);
      headers.set("anthropic-version", "2023-06-01");
    } else {
      headers.set("Authorization", `Bearer ${config.apiKey}`);
    }
    const response = endpointFetch
      ? await endpointFetch(url, { ...init, headers, redirect: "error" })
      : await (config.fetch ?? fetch)(request, { ...init, headers, redirect: "error" });
    if (!response.ok) await response.body?.cancel();
    // The SDK can log error bodies and arbitrary headers when HTTP debug logging is enabled.
    return new Response(response.ok ? response.body : null, {
      status: response.status,
      headers: { "Content-Type": "text/event-stream" },
    });
  }
  return Object.assign(transport, { preconnect: fetch.preconnect });
}

function userMessage(content: string): UserMessage {
  return { role: "user", content, timestamp: Date.now() };
}

function initialHistory(history: BotTurnInput["history"], model: ProviderModel): AgentMessage[] {
  const messages: AgentMessage[] = [];
  let remaining = budget.historyText;
  for (const row of history.slice(-40).reverse()) {
    if (!remaining) break;
    const content = row.content.slice(0, Math.min(budget.historyEntry, remaining));
    if (!content) continue;
    remaining -= content.length;
    messages.push(
      row.role === "user"
        ? userMessage(content)
        : {
            role: "assistant",
            content: [{ type: "text", text: content }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            stopReason: "stop",
            timestamp: Date.now(),
            usage: { ...zeroCost, totalTokens: 0, cost: { ...zeroCost, total: 0 } },
          },
    );
  }
  return messages.reverse();
}

function shouldRetry(status: number | undefined): boolean {
  return status === undefined || status < 400 || status === 408 || status === 429 || status >= 500;
}

function startTurn(
  model: ProviderModel,
  config: ProviderConfiguration,
  input: BotTurnInput,
  hooks: BotTurnHooks,
  { createEndpointFetch, onReleaseError }: RuntimeDependencies,
): BotTurn {
  const deadline = AbortSignal.timeout(budget.time);
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  const steering: UserMessage[] = [];
  const pending = new Set<UserMessage>();
  let activeAgent: Agent | undefined;
  let finished = false;
  let dispatched = false;
  let externalRequested = false;
  let subagentRequested = false;
  let catalogCalls = 0;
  let dispatch: BotDispatchResult | undefined;
  let failure: ErrorCode | undefined;
  let requests = 0;
  let contextCalls = 0;
  let steeringLength = 0;
  let text = "";
  const transport = createTransport(model, config, signal, createEndpointFetch);
  const guard = hooks.reserveUsage ? toolLoopGuard() : undefined;

  function releaseReservation(reservation: UsageReservation) {
    return reservation.release().catch(() => onReleaseError?.());
  }

  async function dispatchRun(prompt: string): Promise<BotDispatchResult> {
    if (dispatched || signal.aborted || failure || pending.size) return { status: "rejected" };
    // A rejected or interrupted callback can still have committed its transaction.
    dispatched = true;
    try {
      dispatch = await hooks.dispatchRun({ prompt, idempotencyKey: input.turnId }, signal);
      return dispatch;
    } catch {
      failure = "dispatch_failed";
      activeAgent?.abort();
      throw new BotRuntimeError(failure);
    }
  }

  async function emit(event: BotRuntimeEvent) {
    try {
      await hooks.onEvent(event);
    } catch {
      failure = "event_delivery_failed";
      activeAgent?.abort();
      throw new BotRuntimeError(failure, dispatch);
    }
  }

  async function attempt(): Promise<number | undefined> {
    let status: number | undefined;
    let hadDelta = false;
    pending.clear();
    let reservation: UsageReservation | undefined;
    const agent = new Agent({
      initialState: {
        systemPrompt: input.systemPrompt.slice(0, budget.systemPrompt),
        messages: initialHistory(input.history, model),
        model,
        tools: input.readOnly ? [] : makeTools(hooks, signal, dispatchRun),
        thinkingLevel: config.thinking ?? "off",
      },
      toolExecution: "sequential",
      steeringMode: "all",
      identity: { attribution: null },
      async streamFn(_model, context, options) {
        if (failure) throw new BotRuntimeError(failure, dispatch);
        if (requests >= budget.requests) {
          failure = "budget_exhausted";
          throw new BotRuntimeError(failure, dispatch);
        }
        if (hooks.reserveUsage) {
          try {
            reservation = await hooks.reserveUsage({
              provider: model.provider,
              model: model.id,
              maxInput: model.contextWindow,
              maxOutput: model.maxTokens,
              rates: config.rates,
            });
          } catch (error) {
            if (error instanceof BotRuntimeError) failure = error.code;
            throw error;
          }
        }
        requests++;
        status = undefined;
        hadDelta = false;
        const streamOptions = {
          ...options,
          apiKey: "kipivo-transport",
          timeoutMs: budget.requestTime,
          maxRetries: 0,
          cacheRetention: "none" as const,
          onResponse: (response: { status: number }) => void (status = response.status),
          fetch: transport,
        };
        return model.api === "anthropic-messages"
          ? streamAnthropic(model, context, streamOptions)
          : streamOpenAi(model, context, streamOptions);
      },
      async beforeToolCall({ toolCall }) {
        if (signal.aborted || failure) return { block: true, reason: "The turn has ended." };
        if (pending.size) return { block: true, reason: "The user sent a new instruction." };
        const loop = guard?.(toolCall.name, toolCall.arguments);
        if (loop) {
          failure = loop;
          activeAgent?.abort();
          return { block: true, reason: "The repeated tool call limit has been reached." };
        }
        if (toolCall.name === "dispatch_run" && dispatched) {
          return { block: true, reason: "A Run request was already submitted this turn." };
        }
        if (toolCall.name === "spawn_subagent") subagentRequested = true;
        if (toolCall.name === "mcp_catalog" && ++catalogCalls > 4)
          return { block: true, reason: "The MCP discovery limit has been reached." };
        if (toolCall.name === "mcp_call") {
          if (externalRequested)
            return { block: true, reason: "An MCP request was already submitted this turn." };
          externalRequested = true;
        }
        if (toolCall.name === "workspace_context" && ++contextCalls > budget.contextCalls) {
          return { block: true, reason: "The context read limit has been reached." };
        }
      },
    });
    activeAgent = agent;
    failure = undefined;
    const onAbort = () => agent.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const unsubscribe = agent.subscribe(async (event) => {
      if (event.type === "message_start" && event.message.role === "user") {
        pending.delete(event.message);
      }
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta" &&
        !failure &&
        !signal.aborted
      ) {
        const separator = !hadDelta && text ? "\n\n" : "";
        const delta = `${separator}${event.assistantMessageEvent.delta}`.slice(
          0,
          budget.replyText - text.length,
        );
        hadDelta = true;
        if (delta) {
          text += delta;
          await emit({ type: "text_delta", delta });
        }
        if (text.length >= budget.replyText) {
          failure = "budget_exhausted";
          agent.abort();
        }
      }
      if (event.type === "message_end" && event.message.role === "assistant" && reservation) {
        const current = reservation;
        reservation = undefined;
        const usage = {
          input:
            event.message.usage.input +
            event.message.usage.cacheRead +
            event.message.usage.cacheWrite,
          output: event.message.usage.output,
          ...(event.message.usage.cacheRead && { cacheRead: event.message.usage.cacheRead }),
          ...(event.message.usage.cacheWrite && { cacheWrite: event.message.usage.cacheWrite }),
          ...(event.message.usage.reasoning != null && {
            reasoning: event.message.usage.reasoning,
          }),
        };
        const { stopReason } = event.message;
        if ((stopReason === "error" || stopReason === "aborted") && !hasReportedUsage(usage)) {
          await releaseReservation(current);
        } else {
          await current.settle(stopReason === "error" ? { ...usage, failed: true } : usage);
        }
      }
      if (event.type === "turn_end" && event.message.role === "assistant") {
        if (event.message.stopReason === "length") failure ??= "budget_exhausted";
        if (event.message.stopReason === "error" || event.message.stopReason === "aborted") {
          failure ??= "provider_failed";
        }
      }
    });
    try {
      if (!signal.aborted) {
        await agent.prompt([userMessage(input.prompt.slice(0, budget.userText)), ...steering]);
        // Steering can arrive after the agent's final queue check and before it becomes idle.
        while (pending.size && !failure && !signal.aborted) await agent.continue();
      }
      return status;
    } catch {
      failure ??= "provider_failed";
      return status;
    } finally {
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      activeAgent = undefined;
      if (reservation) await releaseReservation(reservation);
    }
  }

  function checkAbort() {
    if (signal.aborted) {
      throw new BotRuntimeError(input.signal?.aborted ? "aborted" : "timed_out", dispatch);
    }
  }

  async function run() {
    checkAbort();
    const status = await attempt();
    checkAbort();
    if (
      failure === "provider_failed" &&
      !dispatched &&
      !externalRequested &&
      !subagentRequested &&
      shouldRetry(status)
    ) {
      if (text) await emit({ type: "text_reset" });
      text = "";
      await attempt();
      checkAbort();
    }
    if (failure) throw new BotRuntimeError(failure, dispatch);
    return { text, dispatch };
  }

  return {
    result: run().finally(() => void (finished = true)),
    steer(content) {
      if (finished || signal.aborted || steering.length >= budget.steerMessages) return false;
      const text = content.trim();
      if (!text || steeringLength + text.length > budget.steeringText) return false;
      steeringLength += text.length;
      const message = userMessage(text);
      steering.push(message);
      if (activeAgent) {
        pending.add(message);
        activeAgent.steer(message);
      }
      return true;
    },
  };
}
