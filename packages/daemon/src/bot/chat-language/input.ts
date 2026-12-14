import type { BotChatLocale } from "@kipivo/protocol/domain";
export type Locale = BotChatLocale;

// Only for choosing a display language for language-neutral commands. Never
// use this hint to extract arguments or decide whether a tool should run.
function hint(text: string): Locale | undefined {
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return "ja";
  if (/\p{Script=Hangul}/u.test(text)) return "ko";
  if (/\p{Script=Arabic}/u.test(text)) return "ar";
  if (/[氣匯兌幣臺縣區幾點間單務鐘]/u.test(text)) return "zh-TW";
  if (/\p{Script=Han}/u.test(text)) return "zh-CN";
  if (/[¿¡ñáéíóú]|\b(?:tiempo|clima|hora|gracias|recordatorios)\b/iu.test(text)) return "es";
  if (/\b(?:what|today|exchange|time|weather|please|the|remind)\b/i.test(text)) return "en";
}

export function replyLocale(
  question: string,
  history: readonly { question: string }[],
  uiLocale?: Locale,
): Locale {
  const current = question.startsWith("/") ? undefined : hint(question);
  if (current) return current;
  for (const turn of history.slice(-6).reverse()) {
    const previous = hint(turn.question);
    if (previous) return previous;
  }
  return uiLocale ?? "en";
}

export function isolated(locale: Locale, value: string) {
  return locale === "ar" ? "\u2066" + value + "\u2069" : value;
}
