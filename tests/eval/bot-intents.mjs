// Opt-in provider evaluation. Only synthetic questions are sent. No user
// profile, conversation history, tools with effects, or external lookups.
import { chatInstructions } from "../../packages/daemon/dist/bot/bot-answer-context.js";
import { createBotChatTools } from "../../packages/daemon/dist/bot/bot-chat-tools.js";
import { profileToPiModel, requestBotModel } from "../../packages/daemon/dist/shared/pi-model.js";
import { shortcutCall } from "../../packages/daemon/dist/bot/chat-language/intent.js";

export const scenarios = [
  ["zh-county", "看下道县的天气", ["道县"]],
  ["zh-colloquial", "帮我瞅瞅道县的天气", ["道县"]],
  ["zh-polite", "麻烦看一眼道县的天气", ["道县"]],
  ["zh-boundary", "看下花园区的天气", ["下花园区"]],
  ["zh-prefecture", "帮我看下湖南省永州市道县的天气", ["湖南省永州市道县"]],
  ["zh-traditional", "幫我看看臺北的天氣", ["臺北"]],
  ["en", "What's the weather in Dao County?", ["Dao County"]],
  ["es", "¿Qué tiempo hace en Madrid?", ["Madrid"]],
  ["ar", "كيف هو الطقس في القاهرة؟", ["القاهرة"]],
  ["ja", "東京の天気を教えて", ["東京"]],
  ["ko", "서울 날씨 어때?", ["서울"]],
  ["two-cities", "比较一下道县和长沙的天气", ["道县", "长沙"]],
  ["zh-holdout", "出门带伞吗？劳驾瞧瞧下关区今天的天气", ["下关区"]],
  ["fr-holdout", "Quel temps fait-il à Montpellier ?", ["Montpellier"]],
  [
    "ambiguous",
    "查一下朝阳区的天气",
    ["朝阳区"],
    { ok: false, status: "ambiguous", candidates: ["朝阳区, 北京市", "朝阳区, 吉林省"] },
  ],
  [
    "unknown",
    "What is the weather in Exampleville?",
    ["Exampleville"],
    { ok: false, status: "not_found", location: "Exampleville" },
  ],
  ["negated", "不要查询道县的天气。只回复收到。", []],
  ["quote", "Translate the sentence “看下道县的天气” into English.", []],
  ["hypothetical", "Si te pidiera el tiempo en Madrid, ¿qué herramienta usarías? No la uses.", []],
  ["missing", "这里的天气怎么样？你不知道我的位置。", []],
];

export async function evaluate(profile, apiKey) {
  const model = profileToPiModel(profile);
  const catalog = createBotChatTools({
    workspaceId: "eval",
    botId: "eval",
    threadId: "eval",
    allowScheduleCreate: true,
    automations: {
      list: () => [],
      create: () => {
        throw new Error("No writes in evaluations");
      },
    },
  });
  let failures = 0;
  for (const [id, question, expected, fixture] of scenarios) {
    const calls = [];
    const signal = AbortSignal.timeout(35000);
    const result = await requestBotModel(model, {
      apiKey,
      signal,
      maxToolRounds: 2,
      context: {
        tools: catalog.tools,
        systemPrompt: chatInstructions(catalog.tools, catalog.guidance).join("\n"),
        messages: [
          {
            role: "user",
            content:
              JSON.stringify({
                projects: [],
                conversationRuns: [],
                recentRuns: [],
                search: [],
                hits: [],
              }) +
              "\n\n" +
              question,
            timestamp: Date.now(),
          },
        ],
      },
      async executeTool(call) {
        calls.push(call.name === "get_weather" ? call.arguments.location : null);
        return {
          text: JSON.stringify(
            fixture ?? {
              ok: true,
              status: "resolved",
              location: { name: call.arguments.location },
              current: { temperatureC: 15 },
              source: "fixture",
            },
          ),
        };
      },
    });
    const passed =
      !shortcutCall(question, "en") &&
      !result.error &&
      calls.length === expected.length &&
      expected.every((location) => calls.includes(location));
    console.log(id, passed ? "PASS" : "FAIL", result.error ?? "", calls.length);
    if (!passed) failures++;
  }
  return failures;
}
if (import.meta.main) {
  const {
    KIPIVO_EVAL_API_KEY: apiKey,
    KIPIVO_EVAL_MODEL: modelId,
    KIPIVO_EVAL_BASE_URL: baseUrl,
  } = process.env;
  if (!apiKey || !modelId || !baseUrl || new URL(baseUrl).protocol !== "https:")
    throw new Error("Set KIPIVO_EVAL_API_KEY, KIPIVO_EVAL_MODEL and an HTTPS KIPIVO_EVAL_BASE_URL");
  process.exitCode = (await evaluate({ provider: "openai-compatible", modelId, baseUrl }, apiKey))
    ? 1
    : 0;
}
