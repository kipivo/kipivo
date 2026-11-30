export type DiagnosticFrame = { line: number; column: number };
export type DiagnosticEvent = {
  platform: "web" | "desktop" | "mobile" | "tauri";
  version: string;
  kind: "error" | "rejection" | "panic";
  frames: DiagnosticFrame[];
};

export function diagnosticFrames(error: unknown): DiagnosticFrame[] {
  if (!(error instanceof Error) || typeof error.stack !== "string") return [];
  return error.stack
    .split("\n")
    .slice(1, 13)
    .flatMap((line) => {
      const location = /:(\d{1,7}):(\d{1,7})\)?$/.exec(line.trim());
      return location
        ? [{ line: Math.max(1, Number(location[1])), column: Number(location[2]) }]
        : [];
    });
}

export function traceParent() {
  const hex = () => Math.random().toString(16).slice(2).padEnd(16, "0").slice(0, 16);
  return `00-${hex()}${hex()}-${hex()}-00`;
}
