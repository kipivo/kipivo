import {
  normalizeContext,
  type Context,
  type Model,
  type ProviderResponse,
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

export async function requestBotModel(
  model: ReturnType<typeof profileToPiModel>,
  {
    context,
    apiKey,
    signal,
    onText,
  }: { context: Context; apiKey: string; signal: AbortSignal; onText?: (text: string) => void },
) {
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
      ? anthropic(model, normalizeContext(context), options)
      : openai(model, normalizeContext(context), options);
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
    usage: result.usage,
    answer,
    error,
    retry:
      (error === "BOT_MODEL_BUSY" || error === "BOT_MODEL_TIMEOUT") &&
      !signal.aborted &&
      !retryBlocked &&
      !partial &&
      result.content.length === 0 &&
      !result.usage.output,
  };
}
