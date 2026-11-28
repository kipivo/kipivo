import { z } from "zod";

const checks = z.array(
  z.object({
    name: z.string(),
    status: z.enum(["passed", "failed", "timeout"]),
    stdout: z.string().optional(),
    stderr: z.string().optional(),
    message: z.string().optional(),
    exitCode: z.number().int().nullable().optional(),
    truncated: z.boolean().optional(),
  }),
);

export function parseChecks(content: string) {
  try {
    const result = checks.safeParse(JSON.parse(content));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

const tone = {
  meta: "bg-raised text-muted",
  hunk: "bg-accent-soft text-accent",
  addition: "bg-positive-soft text-positive",
  deletion: "bg-danger-soft text-danger",
  context: "text-ink",
} as const;

/** Classifies unified diff lines without modifying their text. */
export function diffLineStyle(line: string) {
  if (line.startsWith("@@")) return tone.hunk;
  if (
    line.startsWith("diff --git ") ||
    line.startsWith("index ") ||
    /^[-+]{3} (?:[ab]\/|\/dev\/null|")/.test(line)
  )
    return tone.meta;
  if (line.startsWith("+")) return tone.addition;
  if (line.startsWith("-")) return tone.deletion;
  return tone.context;
}
