import type { Tool } from "@earendil-works/pi-ai";
import { z } from "zod";

export const exchangeRateTool: Tool = {
  name: "get_exchange_rate",
  description:
    "Get the latest published reference exchange rate and optionally convert an amount. Use ISO 4217 codes in the requested order. Cite the returned date and source. Not a live trading or bank quote.",
  parameters: {
    type: "object",
    properties: {
      base: { type: "string", description: "Currency to convert from, e.g. CNY" },
      quote: { type: "string", description: "Currency to convert to, e.g. USD" },
      amount: {
        type: "number",
        minimum: 0,
        description: "Amount in the base currency (default 1)",
      },
    },
    required: ["base", "quote"],
    additionalProperties: false,
  },
};

const aliases = new Map(
  Object.entries({
    人民币: "CNY",
    元: "CNY",
    RMB: "CNY",
    美元: "USD",
    美金: "USD",
    欧元: "EUR",
    日元: "JPY",
    日圆: "JPY",
    英镑: "GBP",
    港币: "HKD",
    港元: "HKD",
    澳元: "AUD",
    加元: "CAD",
    新加坡元: "SGD",
    新币: "SGD",
    韩元: "KRW",
    泰铢: "THB",
    瑞士法郎: "CHF",
  }),
);
const currencies = new Set(Intl.supportedValuesOf("currency"));

function currency(value: unknown) {
  if (typeof value !== "string") return;
  const key = value.trim().toUpperCase();
  const code = aliases.get(key) ?? key;
  return currencies.has(code) ? code : undefined;
}

// Only explicit standalone pairs qualify. Leave historical, bank-specific,
// project and compound questions to the normal chat flow.
export function exchangeRequest(text: string) {
  if (text.length > 160) return;
  const pair = text
    .normalize("NFKC")
    .trim()
    .replace(/[?。!.]$/u, "")
    .trim()
    .replace(/^(?:请)?(?:帮我)?(?:查询|查|看|算)(?:一下|下|看|算)?\s*/u, "")
    .replace(/^(?:今天|今日|现在|当前|最新)(?:的)?\s*/u, "")
    .replace(/^(?:what(?:'s| is) (?:the )?|check |convert )?(?:exchange rate (?:for )?)?/i, "")
    .replace(/\s*(?:的)?(?:今天|今日|现在|当前|最新)?(?:的)?汇率(?:是多少|多少|如何)?$/u, "")
    .replace(/(?: exchange rate)?(?: today)?$/i, "")
    .trim();
  const number = /^(?:\d{1,3}(?:,\d{3}){1,3}|\d{1,12})(?:\.\d{1,6})?\s*/.exec(pair)?.[0];
  const codes = pair
    .slice(number?.length ?? 0)
    .split(/\s*(?:对|兑(?:换)?|能?换(?:成)?|等于|折合|\/|→|\bto\b|\bin\b)\s*(?:多少)?/iu);
  if (codes.length !== 2) return;
  const base = currency(codes[0]);
  const quote = currency(codes[1]);
  if (!base || !quote || base === quote) return;
  const amount = number ? Number(number.replaceAll(",", "")) : 1;
  return { base, quote, amount };
}

const rateResponse = z.object({
  date: z.iso.date(),
  base: z.string(),
  quote: z.string(),
  rate: z.number().positive(),
});

export async function lookupExchangeRate(
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const base = currency(args.base);
  const quote = currency(args.quote);
  const amount = args.amount === undefined ? 1 : args.amount;
  if (
    !base ||
    !quote ||
    base === quote ||
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount < 0
  )
    throw new Error("Expected two distinct currencies and a non-negative amount.");

  // Never include the amount, prompt or workspace context in the external request.
  const url = "https://api.frankfurter.dev/v2/rate/" + base + "/" + quote;
  const response = await fetchImpl(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Reference rate unavailable.");
  const parsed = rateResponse.safeParse(await response.json().catch(() => null));
  signal.throwIfAborted();
  if (!parsed.success || parsed.data.base !== base || parsed.data.quote !== quote)
    throw new Error("Invalid exchange rate response.");
  const { date, rate } = parsed.data;
  const converted = amount * rate;
  if (!Number.isFinite(converted) || !Number.isFinite(1 / rate))
    throw new Error("Exchange rate out of range.");
  return { ok: true, source: "Frankfurter", url, date, base, quote, rate, amount, converted };
}

export function formatExchangeRate(
  data: Awaited<ReturnType<typeof lookupExchangeRate>>,
  zh: boolean,
) {
  const { base, quote, rate, date, amount, converted, url } = data;
  const digits = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
  const unit = `1 ${base} ≈ ${digits.format(rate)} ${quote}`;
  const lines = [];
  if (amount !== 1) {
    const from = amount.toLocaleString("en-US", { maximumFractionDigits: 6 });
    const value =
      converted < 0.01
        ? digits.format(converted)
        : converted.toLocaleString("en-US", { maximumFractionDigits: 2 });
    lines.push(`**${from} ${base} ≈ ${value} ${quote}**`, unit);
  } else {
    const inverse = (1 / rate).toLocaleString("en-US", { maximumSignificantDigits: 5 });
    const label = zh ? "反向估算" : "Inverse estimate";
    lines.push(`**${unit}**`, `${label} · 1 ${quote} ≈ ${inverse} ${base}`);
  }
  const reference = zh ? "参考汇率" : "reference rate";
  lines.push(`${date} ${reference} · [Frankfurter](${url})`);
  return lines.join("\n\n");
}
