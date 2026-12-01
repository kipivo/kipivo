import { expect, test } from "bun:test";
import { z } from "zod";
import { defineEnv, EnvError } from "./index";

test("reads only declared keys and returns parsed values", () => {
  const runtimeEnv = {
    PORT: "8080",
    get PRIVATE(): string {
      throw new Error("Undeclared input was read");
    },
  };
  const schema = z.object({ PORT: z.coerce.number(), APP: z.string().default("kipivo") });
  expect(defineEnv({ schema, runtimeEnv })).toEqual({ PORT: 8080, APP: "kipivo" });
});

test("does not report input values or schema messages", () => {
  const runtimeEnv = {
    URL: "https://private-user:private-pass@example.test",
    TOKEN: "private-token",
  };
  const schema = z.object({
    URL: z.string().refine(() => false, "private-pass"),
    TOKEN: z.literal("expected"),
  });
  expect(() => defineEnv({ schema, runtimeEnv })).toThrow(new EnvError(["URL", "TOKEN"]));

  const unsafe = z.object({
    TOKEN: z.string().transform((value) => {
      throw new Error(value);
    }),
  });
  try {
    defineEnv({ schema: unsafe, runtimeEnv });
    throw new Error("Expected validation to fail");
  } catch (error) {
    expect(error).toBeInstanceOf(EnvError);
    expect(String(error)).not.toContain("private-token");
    expect((error as Error).cause).toBeUndefined();
  }
});
