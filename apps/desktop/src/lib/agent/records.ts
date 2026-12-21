export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Never include the offending input or a parser diagnostic in a public error.
export function parseRecord(line: string) {
  try {
    const value: unknown = JSON.parse(line);
    if (isRecord(value)) return value;
  } catch {
    // The caller closes the affected process using a provider-specific error.
  }
  return undefined;
}
