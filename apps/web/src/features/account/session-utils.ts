export function isDesktopSession(userAgent: string | null) {
  const cleaned = userAgent?.trim();
  if (!cleaned) return false;
  return /^Kipivo-Desktop\/\S+$/i.test(cleaned);
}

export function summarizeClient(userAgent: string | null) {
  const cleaned = userAgent?.trim();
  if (!cleaned) return null;
  if (isDesktopSession(cleaned)) return "Kipivo Desktop";
  return cleaned.length > 64 ? cleaned.slice(0, 61) + "…" : cleaned;
}

export function normalizeDeviceCode(value: string) {
  return value.replace(/[\s-]/g, "").toUpperCase();
}

export function isValidDeviceCode(code: string) {
  return /^[A-HJ-NP-Z2-9]{8}$/.test(code);
}

export function formatSessionDate(iso: string, locale: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
