import { condition } from "../chat-language/conditions.js";
import { messages, translate } from "../chat-language/messages.js";
import type { Locale } from "../chat-language/input.js";
import { z } from "zod";
import { geocode, type Place } from "./geocode.js";
import {
  defineChatTool,
  type BotChatToolContext,
  type ChatTool,
  type DirectReply,
} from "./types.js";

const values = z.array(z.number().nullable()).max(5).optional();
const forecastSchema = z.object({
  timezone: z
    .string()
    .regex(/^[\w/+-]{1,80}$/)
    .optional(),
  current: z
    .object({
      time: z.iso.datetime({ local: true }).optional(),
      temperature_2m: z.number().nullish(),
      apparent_temperature: z.number().nullish(),
      relative_humidity_2m: z.number().nullish(),
      precipitation: z.number().nullish(),
      weather_code: z.number().int().nullish(),
      wind_speed_10m: z.number().nullish(),
    })
    .optional(),
  daily: z
    .object({
      time: z.array(z.iso.date()).max(5),
      weather_code: values,
      temperature_2m_max: values,
      temperature_2m_min: values,
      precipitation_probability_max: values,
    })
    .optional(),
});
type ForecastResponse = z.infer<typeof forecastSchema>;

async function runGetWeather(
  args: Record<string, unknown>,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
) {
  const rawLocation = typeof args.location === "string" ? args.location.trim() : "";
  if (!rawLocation || rawLocation.length > 80 || /\p{Cc}/u.test(rawLocation)) {
    throw new Error("Please provide a valid city or location name.");
  }
  const rawDays = typeof args.days === "number" ? Math.round(args.days) : 3;
  const days = Math.min(5, Math.max(1, Number.isFinite(rawDays) ? rawDays : 3));
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  const result = await geocode(rawLocation, fetchImpl, requestSignal);
  if (result.status === "not_found")
    return { ok: false, status: result.status, location: rawLocation };
  if (result.status === "ambiguous")
    return {
      ok: false,
      status: result.status,
      candidates: result.candidates.map(({ name, admin1, admin2, country }) =>
        [name, admin2, admin1, country].filter(Boolean).join(", "),
      ),
    };
  const place = result.value;
  const forecastUrl =
    "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${encodeURIComponent(String(place.latitude))}` +
    `&longitude=${encodeURIComponent(String(place.longitude))}` +
    "&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    `&timezone=auto&forecast_days=${days}`;
  const forecastRes = await fetchImpl(forecastUrl, { signal: requestSignal, redirect: "error" });
  if (!forecastRes.ok) {
    throw new Error(`Weather forecast failed (${forecastRes.status}).`);
  }
  const parsed = forecastSchema.safeParse(await forecastRes.json());
  if (!parsed.success) throw new Error("Invalid forecast response.");
  const forecast = parsed.data;
  if (
    !Number.isFinite(forecast.current?.temperature_2m) &&
    !forecast.daily?.time.some(
      (_, i) =>
        Number.isFinite(forecast.daily?.temperature_2m_min?.[i]) &&
        Number.isFinite(forecast.daily?.temperature_2m_max?.[i]),
    )
  ) {
    throw new Error("No weather observations returned.");
  }
  return weatherReport(forecast, place, days);
}

function weatherReport(forecast: ForecastResponse, place: Place, days: number) {
  const current = forecast.current;
  const dailyTimes = forecast.daily?.time ?? [];
  const daily = dailyTimes.slice(0, days).map((date, idx) => {
    return {
      date,
      code: forecast.daily?.weather_code?.[idx],
      condition: condition(forecast.daily?.weather_code?.[idx], "en"),
      tempMinC: forecast.daily?.temperature_2m_min?.[idx],
      tempMaxC: forecast.daily?.temperature_2m_max?.[idx],
      precipitationProbabilityMaxPct: forecast.daily?.precipitation_probability_max?.[idx],
    };
  });
  return {
    ok: true,
    status: "resolved" as const,
    source: "open-meteo.com",
    location: {
      name: place.name,
      geocoder: place.geocoder,
      admin1: place.admin1,
      admin2: place.admin2,
      country: place.country,
      timeZone: forecast.timezone ?? place.timezone,
    },
    current: current
      ? {
          observedAt: current.time,
          code: current.weather_code,
          condition: condition(current.weather_code, "en"),
          temperatureC: current.temperature_2m,
          apparentTemperatureC: current.apparent_temperature,
          humidityPct: current.relative_humidity_2m,
          precipitationMm: current.precipitation,
          windSpeedKmh: current.wind_speed_10m,
        }
      : null,
    daily,
  };
}

function formatWeather(
  data: Awaited<ReturnType<typeof runGetWeather>>,
  locale: Locale,
): DirectReply | string {
  if (data.status === "not_found") return { kind: "not_found", location: data.location };
  if (data.status === "ambiguous")
    return {
      kind: "clarify",
      answer: messages[locale].ambiguous + "\n\n" + data.candidates.map((c) => "- " + c).join("\n"),
    };
  const { location, current } = data;
  const place =
    location.geocoder === "Photon" && location.admin1
      ? location.name + " (" + location.admin1 + ")"
      : location.name;
  const lines = [translate(locale, "weather", { place })];
  const digits = new Intl.NumberFormat(locale);
  if (
    current &&
    typeof current.temperatureC === "number" &&
    Number.isFinite(current.temperatureC)
  ) {
    const observed = current.observedAt ? " · " + current.observedAt.replace("T", " ") : "";
    lines.push(
      condition(current.code, locale) +
        " · " +
        digits.format(current.temperatureC) +
        " °C" +
        observed,
    );
  }
  for (const day of data.daily) {
    if (typeof day.tempMinC === "number" && typeof day.tempMaxC === "number") {
      lines.push(
        "- " +
          day.date +
          " · " +
          condition(day.code, locale) +
          " · " +
          digits.format(day.tempMinC) +
          "–" +
          digits.format(day.tempMaxC) +
          " °C",
      );
    }
  }
  const credits = [messages[locale].source, "[Open-Meteo](https://open-meteo.com/)"];
  if (location.geocoder === "Photon")
    credits.push(
      "[Photon](https://photon.komoot.io/) · [© OpenStreetMap](https://www.openstreetmap.org/copyright)",
    );
  if (location.timeZone) credits.push(location.timeZone);
  lines.push(credits.join(" · "));
  return lines.join("\n\n");
}

export function weatherTool(ctx: BotChatToolContext): ChatTool {
  return defineChatTool({
    definition: {
      name: "get_weather",
      description:
        "Look up live current weather and a 1-5 day forecast for any city or location worldwide.",
      parameters: {
        type: "object",
        properties: {
          location: {
            type: "string",
            minLength: 1,
            maxLength: 80,
            description:
              "Copy the complete place name verbatim from the user, including any region, without translating, abbreviating or adding a country.",
          },
          days: {
            type: "integer",
            minimum: 1,
            maximum: 5,
            description: "Number of forecast days (1 to 5, default 3).",
          },
        },
        required: ["location"],
        additionalProperties: false,
      },
    },
    guidance:
      "Use get_weather for actual weather requests in any language unless the user forbids network access. For an explicit but unfamiliar name, look it up once and let the geocoder determine whether it exists. Never repeat a failed lookup. Pass only the locality, preserving the original script, complete name (including initial characters) and region. Use an exact substring, never translate a name (keep Dao County in English). Respect place boundaries: 看下道县 names 道县, but 看下花园区 names 下花园区. Keep every supplied administrative level together. Never pass verbs or guess coordinates. For tomorrow request at least 2 days. Compare multiple places with separate calls. For ambiguous results list candidates and ask the user to choose. For not_found ask for a region, never substitute a similar name. Cite the data sources including OpenStreetMap for Photon.",
    lookupKey: ({ location, days }) =>
      JSON.stringify([String(location).trim().normalize("NFC").toLowerCase(), days ?? 3]),
    execute: (args, signal) => runGetWeather(args, ctx.fetchImpl ?? fetch, signal),
    render: formatWeather,
  });
}
