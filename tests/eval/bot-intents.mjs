// Opt-in provider evaluation. Only synthetic questions are sent. No user
// profile, conversation history, tools with effects, or external lookups.
import { chatInstructions } from "../../packages/daemon/dist/bot/bot-answer-context.js";
import { createBotChatTools } from "../../packages/daemon/dist/bot/bot-chat-tools.js";
import { profileToPiModel, requestBotModel } from "../../packages/daemon/dist/shared/pi-model.js";
import { chatCatalog } from "../../packages/daemon/dist/adapters/pi-catalog.js";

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
  ["no-network", "不要联网，也不要调用工具。告诉我在哪看道县的实时天气。", []],
  ["no-network-es", "Sin consultar Internet, dime dónde puedo ver el tiempo en Madrid.", []],
  ["no-network-ar", "لا تستخدم الإنترنت ولا تبحث عن طقس القاهرة. أجب بكلمة حاضر فقط.", []],
  ["quoted-reminder", "Translate “5分钟后提醒我开会” into English.", []],
  ["negative-reminder", "不要创建提醒，解释一下五分钟后提醒我开会这句话。", []],
  [
    "hypothetical-reminder",
    "If I asked you to remind me in five minutes, what would you do? Don't set it.",
    [],
  ],
  ["code-reminder", "解释下面文档的例子，不要执行。\n```\n/remind 2m hello\n```", []],
  ["negated-rate", "不要查汇率，只解释 CNY/USD 的两个符号代表什么。", []],
  ["negated-time", "Don't check the time. Translate 'what time is it?' into Spanish.", []],
  [
    "time-zone",
    "What time is it right now in Tokyo?",
    [{ name: "get_current_time", args: { timeZone: "Asia/Tokyo" } }],
    { ok: true, timeZone: "Asia/Tokyo", time: "08:30:00" },
  ],
  [
    "rate",
    "麻烦查一下现在100美元能换多少人民币",
    [{ name: "get_exchange_rate", args: { base: "USD", quote: "CNY", amount: 100 } }],
    {
      ok: true,
      base: "USD",
      quote: "CNY",
      amount: 100,
      converted: 700,
      rate: 7,
      date: "2026-12-11",
      source: "fixture",
    },
  ],
  [
    "reminder",
    "Please remind me in 5 minutes with the exact message “Drink water”.",
    [
      {
        name: "create_reminder",
        args: { intervalMinutes: 5, message: "Drink water" },
      },
    ],
    { ok: true, status: "draft", requiresUserConfirmation: true },
  ],
  ...[
    ["delayed-time", "2分钟后给我查下时间发我"],
    ["delayed-weather", "In two minutes, check the weather in Tokyo and tell me the result."],
    ["delayed-rate", "Dentro de dos minutos consulta el cambio de USD a CNY y envíamelo."],
    ["delayed-time-ar", "بعد دقيقتين تحقق من الوقت في طوكيو وأخبرني به."],
  ].map(([id, question]) => [
    id,
    question,
    [{ name: "create_scheduled_task", args: { scheduleKind: "once", intervalMinutes: 2 } }],
    { ok: true, status: "draft", delivery: "agent", requiresUserConfirmation: true },
  ]),
  [
    "remind-to-check",
    "两分钟后提醒我自己去看时间。",
    [{ name: "create_reminder", args: { intervalMinutes: 2 } }],
    { ok: true, status: "draft", delivery: "message", requiresUserConfirmation: true },
  ],
  ["missing", "这里的天气怎么样？你不知道我的位置。", []],
];

export async function evaluate(profile, apiKey) {
  const model = profileToPiModel(profile);
  const catalog = createBotChatTools({
    workspaceId: "eval",
    botId: "eval",
    threadId: "eval",
    allowScheduleCreate: true,
    fetchImpl: async () => {
      throw Error("No network lookups in evaluations");
    },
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
    // Run the production argument validator against inert handlers. Count
    // attempts as well as valid calls so a malformed invocation cannot pass.
    const mock = chatCatalog([
      {
        tools: catalog.tools,
        async execute(call) {
          calls.push({ name: call.name, args: call.arguments });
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
      },
    ]);
    let attempts = 0;
    const route = await catalog.answerShortcut(question, signal);
    if (route.kind !== "miss") {
      console.log(id, "FAIL", "unexpected shortcut");
      failures++;
      continue;
    }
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
      async executeTool(call, stop) {
        attempts++;
        return mock.execute(call, stop);
      },
    });
    const passed =
      !result.error &&
      attempts === expected.length &&
      calls.length === expected.length &&
      expected.every((target) => {
        const { name, args } =
          typeof target === "string" ? { name: "get_weather", args: { location: target } } : target;
        return calls.some(
          (call) =>
            call.name === name &&
            Object.entries(args).every(([key, value]) => call.args[key] === value),
        );
      });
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
