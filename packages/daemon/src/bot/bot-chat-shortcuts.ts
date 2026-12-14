import { executeBotChatTool, type BotChatToolContext } from "./bot-chat-tools.js";
import { exchangeRequest, formatExchangeRate, lookupExchangeRate } from "./bot-exchange-rate.js";

// Match only standalone requests. Never inspect history, files, model output or
// tool results to decide which locations or messages the user asked for.
function delayedMessage(text: string) {
  const zh =
    /^(?:请)?(\d{1,5})\s*(分钟|小时|天)(?:以|之)?后[，, ]*(?:给我发(?:送)?(?:一?个|一?条)?(?:消息)?|提醒我|发给我|发我)[：: ]*(.+)$/u.exec(
      text,
    );
  const en =
    /^(?:please )?(?:send me|remind me(?: to)?) (.+?) in (\d{1,5}) (minutes?|hours?|days?)$/i.exec(
      text,
    );
  if (!zh && !en) return;
  const unit = zh?.[2] ?? en![3]!;
  const minutes =
    Number(zh?.[1] ?? en![2]) * (/小时|hour/i.test(unit) ? 60 : /天|day/i.test(unit) ? 1440 : 1);
  const message = (zh?.[3] ?? en![1]!).trim().replace(/^(?:"(.+)"|“(.+)”|「(.+)」)$/u, "$1$2$3");
  if (!message || !minutes || minutes > 44640 || message.length > 2000) return;
  return { minutes, message, chinese: !!zh };
}

function weatherCity(text: string) {
  const zh =
    /^(?:请)?(?:帮我)?(?:查询(?:一下)?|查(?:一下|下)?|看看)?\s*(?:(?:今天|今日|现在|当前)(?:的)?)?\s*([\p{Script=Han}]{2,10}?|[a-zA-Z][a-zA-Z -]{1,39}?)\s*(?:的)?(?:今天|今日|现在|当前|实时)?(?:的)?天气(?:怎么样|如何|预报)?[？?。！!]?$/u.exec(
      text,
    );
  const en =
    /^(?:(?:what(?:'s| is) (?:the )?)|(?:check (?:the )?))?weather (?:in|for) ([a-zA-Z][a-zA-Z -]{1,39}?)(?: today)?[?.!]?$/i.exec(
      text,
    );
  const location = (zh?.[1] ?? en?.[1])?.trim();
  if (
    !location ||
    /(?:今天|现在|今日|当前|这里|当地|明天|后天|下周|未来|怎么|查询|看看|一下|我的|附近|代码|项目)/u.test(
      location,
    )
  )
    return;
  return { location, chinese: !!zh };
}

export async function answerChatShortcut(
  question: string,
  ctx: BotChatToolContext,
  signal: AbortSignal,
) {
  const text = question.trim();
  signal.throwIfAborted();
  const delay = delayedMessage(text);
  if (delay && ctx.threadId && ctx.automations && ctx.allowScheduleCreate) {
    const { minutes, message, chinese } = delay;
    const result = await executeBotChatTool(
      {
        type: "toolCall",
        id: "reminder",
        name: "create_scheduled_task",
        arguments: {
          scheduleKind: "once",
          intervalMinutes: minutes,
          name: chinese ? "单次提醒" : "One-time reminder",
          prompt: message,
        },
      },
      ctx,
      signal,
    );
    if (result.isError)
      return chinese
        ? "未能保存提醒，请检查登录状态后重试。"
        : "Could not save the reminder. Check your sign-in and try again.";
    return chinese
      ? "已保存单次提醒草稿。请在主窗口确认启用，确认后 " +
          minutes +
          " 分钟会在本对话发送「" +
          message +
          "」。请保持 Kipivo 运行并登录。"
      : "Saved a one-time reminder draft. Confirm in the main window to send “" +
          message +
          "” here in " +
          minutes +
          " minutes. Keep Kipivo running and signed in.";
  }
  if (
    /^(?:现在几点(?:了|钟)?|现在的?时间|今天(?:是)?(?:几月几号|几号|星期几|周几)|what(?:'s| is) the (?:time|date)|what time is it)[？?。]?$/iu.test(
      text,
    )
  ) {
    const date = new Date(ctx.nowMs?.() ?? Date.now());
    return new Intl.DateTimeFormat(/\p{Script=Han}/u.test(text) ? "zh-CN" : "en-GB", {
      dateStyle: "full",
      timeStyle: "long",
    }).format(date);
  }
  if (
    ctx.automations &&
    /^(?:我的提醒|(?:查看|查询|列出)?(?:我的)?(?:定时任务|主动任务|提醒列表)|(?:show|list) (?:my )?(?:reminders|scheduled tasks))[？?。]?$/iu.test(
      text,
    )
  ) {
    const zh = /\p{Script=Han}/u.test(text);
    const items = ctx.automations.list({ workspaceId: ctx.workspaceId, botId: ctx.botId });
    if (!items.length) return zh ? "这个 Bot 暂无主动任务。" : "This Bot has no scheduled tasks.";
    const status = {
      draft: "待确认",
      enabled: "已启用",
      paused: "已暂停",
      exhausted: "已结束",
      removed: "已移除",
    };
    return items
      .slice(0, 20)
      .map((item) => {
        const at =
          item.status === "enabled"
            ? " · " + new Date(item.nextAt).toLocaleString(zh ? "zh-CN" : "en-GB")
            : "";
        return "- " + item.name + " · " + (zh ? status[item.status] : item.status) + at;
      })
      .join("\n");
  }
  const exchange = exchangeRequest(text);
  if (exchange) {
    const zh = /\p{Script=Han}/u.test(text);
    try {
      const rate = await lookupExchangeRate(exchange, ctx.fetchImpl ?? fetch, signal);
      return formatExchangeRate(rate, zh);
    } catch {
      signal.throwIfAborted();
      const pair = exchange.base + "/" + exchange.quote;
      return zh
        ? "暂时查不到 " + pair + " 的参考汇率，请稍后重试。"
        : "Could not get the " + pair + " reference rate. Please try again later.";
    }
  }
  const city = weatherCity(text);
  if (!city) return;
  const { location, chinese } = city;
  const result = await executeBotChatTool(
    { type: "toolCall", id: "weather", name: "get_weather", arguments: { location, days: 3 } },
    ctx,
    signal,
  );
  signal.throwIfAborted();
  if (result.isError)
    return chinese
      ? "暂时查不到「" + location + "」的天气。请检查城市名称或稍后重试。"
      : "Could not look up the weather in " +
          location +
          ". Check the city name or try again later.";
  const data = JSON.parse(result.text) as {
    location: { name: string; timeZone?: string };
    current?: {
      observedAt?: string;
      temperatureC?: number;
      conditionZh: string;
      conditionEn: string;
    };
    daily: {
      date: string;
      tempMinC?: number;
      tempMaxC?: number;
      conditionZh: string;
      conditionEn: string;
    }[];
  };
  const current = data.current;
  const lines = [data.location.name + (chinese ? "天气" : " weather")];
  if (current && Number.isFinite(current.temperatureC)) {
    lines.push(
      (chinese ? current.conditionZh : current.conditionEn) +
        " · " +
        current.temperatureC +
        " °C" +
        (current.observedAt ? " · " + current.observedAt.replace("T", " ") : ""),
    );
  }
  for (const day of data.daily) {
    if (Number.isFinite(day.tempMinC) && Number.isFinite(day.tempMaxC))
      lines.push(
        "- " +
          day.date +
          " · " +
          (chinese ? day.conditionZh : day.conditionEn) +
          " · " +
          day.tempMinC +
          "–" +
          day.tempMaxC +
          " °C",
      );
  }
  lines.push(
    (chinese ? "数据来源" : "Source") +
      " · [Open-Meteo](https://open-meteo.com/)" +
      (data.location.timeZone ? " · " + data.location.timeZone : ""),
  );
  return lines.join("\n\n");
}
