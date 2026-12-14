import { currency } from "./currency.js";
import { messages } from "../chat-language/messages.js";
import { isolated, type Locale } from "../chat-language/input.js";
import { defineChatTool, type BotChatToolContext, type ChatTool } from "./types.js";
import type { Tool } from "@earendil-works/pi-ai";
import { z } from "zod";

const definition: Tool = {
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

const rateResponse = z.object({
  date: z.iso.date(),
  base: z.string(),
  quote: z.string(),
  rate: z.number().positive(),
});

async function lookupExchangeRate(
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

function formatExchangeRate(data: Awaited<ReturnType<typeof lookupExchangeRate>>, locale: Locale) {
  const { base, quote, rate, date, amount, converted, url } = data;
  const digits = new Intl.NumberFormat(locale, { maximumSignificantDigits: 8 });
  const unit = isolated(
    locale,
    digits.format(1) + " " + base + " ≈ " + digits.format(rate) + " " + quote,
  );
  const lines = [];
  if (amount !== 1) {
    const from = amount.toLocaleString(locale, { maximumFractionDigits: 6 });
    const value =
      converted < 0.01
        ? digits.format(converted)
        : converted.toLocaleString(locale, { maximumFractionDigits: 2 });
    lines.push(
      "**" + isolated(locale, from + " " + base + " ≈ " + value + " " + quote) + "**",
      unit,
    );
  } else {
    const inverse = (1 / rate).toLocaleString(locale, { maximumSignificantDigits: 5 });
    const label = messages[locale].inverse;
    lines.push(
      "**" + unit + "**",
      label +
        " · " +
        isolated(locale, digits.format(1) + " " + quote + " ≈ " + inverse + " " + base),
    );
  }
  const reference = messages[locale].reference;
  lines.push(`${date} ${reference} · [Frankfurter](${url})`);
  return lines.join("\n\n");
}

export function exchangeRateTool(ctx: BotChatToolContext): ChatTool {
  const lookup = (args: Record<string, unknown>, signal: AbortSignal) =>
    lookupExchangeRate(args, ctx.fetchImpl ?? fetch, signal);
  return defineChatTool({
    definition,
    guidance:
      "Use get_exchange_rate for current currency conversions. Include the actual reference date and source. Never invent a quote or present a reference rate as a bank or trading price.",
    lookupKey: ({ base, quote, amount }) =>
      JSON.stringify([currency(base), currency(quote), amount ?? 1]),
    execute: lookup,
    render: formatExchangeRate,
  });
}
