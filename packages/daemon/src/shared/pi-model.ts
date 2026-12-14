import {
  normalizeContext,
  type Context,
  type Model,
  type ProviderResponse,
  type ToolCall,
  type Usage,
} from "@earendil-works/pi-ai";
import { streamSimple as anthropic } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as openai } from "@earendil-works/pi-ai/api/openai-completions";
import { redactSecrets, type ModelProviderProfile } from "@kipivo/core";

const DEFAULT_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function profileToPiModel(
  profile: ModelProviderProfile,
): Model<"openai-completions"> | Model<"anthropic-messages"> {
  if (profile.provider === "anthropic") {
    return {
      id: profile.modelId,
      name: profile.modelId,
      api: "anthropic-messages",
      provider: "anthropic",
      baseUrl: profile.baseUrl ?? "https://api.anthropic.com",
      reasoning: true,
      input: ["text"],
      cost: DEFAULT_COST,
      contextWindow: profile.contextWindow ?? 200_000,
      maxTokens: profile.maxTokens ?? 8192,
    };
  }
  return {
    id: profile.modelId,
    name: profile.modelId,
    api: "openai-completions",
    provider: "openai",
    baseUrl: profile.baseUrl ?? "https://api.openai.com/v1",
    reasoning: true,
    input: ["text"],
    cost: DEFAULT_COST,
    contextWindow: profile.contextWindow ?? 200_000,
    maxTokens: profile.maxTokens ?? 8192,
  };
}

// Some compatible endpoints send a provider error inside a successful HTTP stream.
// Never propagate that text (it can contain credentials or request content).
function modelFailure(status: number, detail = "") {
  if (status === 401 || status === 403) return "BOT_MODEL_AUTH";
  if (
    status === 402 ||
    /insufficient[_ ]quota|quota exceeded|insufficient (balance|credits)|billing_hard_limit/i.test(
      detail,
    )
  )
    return "BOT_MODEL_QUOTA";
  if (/invalid[_ ]api[_ ]key|authentication_error|unauthorized/i.test(detail))
    return "BOT_MODEL_AUTH";
  if (
    status === 404 ||
    /model[_ ]not[_ ]found|unknown model|invalid model id|model .*does not exist/i.test(detail)
  )
    return "BOT_MODEL_ENDPOINT";
  if (status === 408 || status === 504 || /timed? ?out|timeout/i.test(detail))
    return "BOT_MODEL_TIMEOUT";
  if (
    [429, 500, 502, 503, 529].includes(status) ||
    /overload|capacity|unavailable|resource[_ ]exhausted|rate[_ ]limit|too many requests|network_error|ECONNRESET|fetch failed/i.test(
      detail,
    )
  )
    return "BOT_MODEL_BUSY";
  return "BOT_MODEL_FAILED";
}

function addUsage(total: Usage, next: Usage): Usage {
  return {
    input: total.input + next.input,
    output: total.output + next.output,
    cacheRead: total.cacheRead + next.cacheRead,
    cacheWrite: total.cacheWrite + next.cacheWrite,
    totalTokens: total.totalTokens + next.totalTokens,
    cost: {
      input: total.cost.input + next.cost.input,
      output: total.cost.output + next.cost.output,
      cacheRead: total.cost.cacheRead + next.cost.cacheRead,
      cacheWrite: total.cost.cacheWrite + next.cost.cacheWrite,
      total: total.cost.total + next.cost.total,
    },
  };
}

export async function requestBotModel(
  model: ReturnType<typeof profileToPiModel>,
  {
    context,
    apiKey,
    signal,
    onText,
    executeTool,
    maxToolRounds = 4,
  }: {
    context: Context;
    apiKey: string;
    signal: AbortSignal;
    onText?: (text: string) => void;
    executeTool?: (
      call: ToolCall,
      signal: AbortSignal,
    ) => Promise<{ text: string; isError?: boolean }>;
    maxToolRounds?: number;
  },
) {
  let working: Context = {
    ...context,
    messages: [...context.messages],
  };
  let totalUsage: Usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { ...DEFAULT_COST, total: 0 },
  };
  let strippedTools = false;

  for (let round = 0; round <= maxToolRounds; round++) {
    let status = 0;
    let retryBlocked = false;
    const options = {
      apiKey,
      signal,
      maxTokens: Math.min(2048, model.maxTokens),
      // Retry at the metered boundary, never invisibly inside the provider SDK.
      maxRetries: 0,
      onResponse(response: ProviderResponse) {
        status = response.status;
        retryBlocked =
          response.headers["x-should-retry"] === "false" ||
          !!response.headers["retry-after"] ||
          !!response.headers["retry-after-ms"];
      },
    };
    const stream =
      model.api === "anthropic-messages"
        ? anthropic(model, normalizeContext(working), options)
        : openai(model, normalizeContext(working), options);
    let partial = "";
    for await (const event of stream) {
      if (event.type !== "text_delta" || partial.length >= 12000) continue;
      partial = (partial + event.delta).slice(0, 12000);
      if (!onText) continue;
      // Redact complete tokens only. The unfinished suffix is held until the next delimiter.
      const ready = partial.split("-----BEGIN ")[0]!.replace(/[A-Za-z0-9._-]+$/u, "");
      if (ready) onText(redactSecrets(ready));
    }
    const result = await stream.result();
    totalUsage = addUsage(totalUsage, result.usage);

    // Some OpenAI-compatible gateways reject requests carrying tool definitions with HTTP 400.
    if (
      round === 0 &&
      !strippedTools &&
      working.tools?.length &&
      status === 400 &&
      result.content.length === 0 &&
      /tool|function/i.test(result.errorMessage ?? "")
    ) {
      strippedTools = true;
      working = { ...working, tools: undefined };
      round--;
      continue;
    }

    const calls = result.content.filter((c): c is ToolCall => c.type === "toolCall");
    if (
      !signal.aborted &&
      result.stopReason === "toolUse" &&
      calls.length > 0 &&
      executeTool &&
      round < maxToolRounds
    ) {
      working.messages.push(result);
      for (const call of calls) {
        if (signal.aborted) break;
        const outcome = working.tools?.some((tool) => tool.name === call.name)
          ? await executeTool(call, signal)
          : { text: "Tool unavailable for this request.", isError: true };
        working.messages.push({
          role: "toolResult",
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: "text", text: outcome.text }],
          isError: Boolean(outcome.isError),
          timestamp: Date.now(),
        });
      }
      if (!signal.aborted) continue;
    }

    const answer = result.content
      .flatMap((c) => (c.type === "text" ? [c.text] : []))
      .join("\n")
      .trim();
    const error = signal.aborted
      ? "BOT_MODEL_TIMEOUT"
      : answer && ["stop", "length"].includes(result.stopReason)
        ? undefined
        : modelFailure(status, result.errorMessage);
    return {
      usage: totalUsage,
      answer,
      error,
      retry:
        round === 0 &&
        (error === "BOT_MODEL_BUSY" || error === "BOT_MODEL_TIMEOUT") &&
        !signal.aborted &&
        !retryBlocked &&
        !partial &&
        result.content.length === 0 &&
        !result.usage.output,
    };
  }

  return {
    usage: totalUsage,
    answer: "",
    error: "BOT_MODEL_FAILED" as const,
    retry: false,
  };
}
