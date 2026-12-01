import type { z } from "zod";

export type RuntimeEnv = Readonly<Record<string, string | undefined>>;

export class EnvError extends Error {
  constructor(keys: readonly string[] = []) {
    super(
      keys.length ? `Invalid environment variables: ${keys.join(", ")}.` : "Invalid environment.",
    );
    this.name = "EnvError";
  }
}

export function defineEnv<Schema extends z.ZodObject>({
  schema,
  runtimeEnv,
}: {
  schema: Schema;
  runtimeEnv: RuntimeEnv;
}): z.output<Schema> {
  const keys = Object.keys(schema.shape);
  const fields = new Set<unknown>();
  try {
    const input = Object.fromEntries(keys.map((key) => [key, runtimeEnv[key]]));
    const result = schema.safeParse(input);
    if (result.success) return result.data;
    for (const issue of result.error.issues) fields.add(issue.path[0]);
  } catch {
    // Custom schema callbacks may throw errors containing the supplied value.
    throw new EnvError();
  }
  throw new EnvError(keys.filter((key) => fields.has(key)));
}
