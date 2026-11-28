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
