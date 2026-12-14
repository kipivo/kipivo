const currencies = new Set(Intl.supportedValuesOf("currency"));
export function currency(value: unknown) {
  if (typeof value !== "string") return;
  const code = value.trim().toUpperCase();
  return code === "RMB" ? "CNY" : currencies.has(code) ? code : undefined;
}
