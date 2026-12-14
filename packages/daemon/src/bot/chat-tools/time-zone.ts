function defaultTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function resolveTimeZone(value: unknown) {
  const tz = typeof value === "string" && value.trim() ? value.trim() : defaultTimeZone();
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    throw new Error("Invalid IANA timeZone.");
  }
}
