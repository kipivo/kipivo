import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { readDatabaseEnv } from "@kipivo/db/env";
import { readApiEnv } from "./env";

const production = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://postgres:fixture@postgres.railway.internal:5432/railway",
  REDIS_URL: "redis://redis.railway.internal:6379",
  BETTER_AUTH_URL: "https://kipivo.example.test",
  BETTER_AUTH_SECRET: "a".repeat(32),
};

test("the API dev task receives model configuration and the credential encryption secret", () => {
  const vars = {
    KIPIVO_BOT_API_KEY: "fixture-key",
    KIPIVO_BOT_MODEL: "fixture-model",
    KIPIVO_BOT_BASE_URL: "http://127.0.0.1/v1",
    KIPIVO_BOT_INPUT_CENTS_PER_MILLION: "1",
    KIPIVO_BOT_OUTPUT_CENTS_PER_MILLION: "2",
    KIPIVO_CREDENTIALS_SECRET: "fixture-secret",
  };
  const plan = Bun.spawnSync(
    [
      process.execPath,
      "x",
      "--no-install",
      "turbo",
      "run",
      "dev",
      "--filter=@kipivo/api",
      "--dry=json",
    ],
    { cwd: resolve(import.meta.dir, "../../.."), env: { ...process.env, ...vars } },
  );
  expect(plan.exitCode).toBe(0);
  const tasks: { taskId: string; environmentVariables: { passthrough: string[] } }[] = JSON.parse(
    plan.stdout.toString(),
  ).tasks;
  const dev = tasks.find((task) => task.taskId === "@kipivo/api#dev");
  const names = dev?.environmentVariables.passthrough.map((entry) => entry.split("=")[0]);
  expect(names).toEqual(expect.arrayContaining(Object.keys(vars)));
});

test("keeps development defaults and requires the production connections", () => {
  const dev = readApiEnv({});
  expect(dev.databaseUrl).toBe(readDatabaseEnv({ DATABASE_URL: "" }).databaseUrl);
  expect(dev.redisUrl).toBe("redis://127.0.0.1:6379");
  expect(dev.baseUrl).toBe("http://127.0.0.1:3000");
  expect(() => readApiEnv({ NODE_ENV: "production", DATABASE_URL: " " })).toThrow("DATABASE_URL");
  expect(() => readApiEnv({ ...production, BETTER_AUTH_SECRET: "", REDIS_URL: "" })).toThrow(
    "BETTER_AUTH_SECRET, REDIS_URL",
  );
  expect(() => readApiEnv({ PORT: "" })).toThrow("PORT");
  expect(readApiEnv({ ...production, HOST: "::", PORT: "3000" }).env.HOST).toBe("::");
});

test("supports Compose-style optional variables and registration settings", () => {
  const { env, runtime } = readApiEnv({
    ...production,
    KIPIVO_TRUST_PROXY: "1",
    KIPIVO_ALLOW_SIGNUP: " False ",
    KIPIVO_ALLOWED_EMAILS: " Admin@Example.test, ",
    GITHUB_CLIENT_ID: "",
    GITHUB_CLIENT_SECRET: "",
    KIPIVO_STRIPE_SECRET_KEY: "",
    KIPIVO_STRIPE_WEBHOOK_SECRET: "",
    KIPIVO_BILLING_CATALOG: "",
  });
  expect(env.KIPIVO_TRUST_PROXY).toBe(true);
  expect(runtime).toMatchObject({
    production: true,
    allowSignup: false,
    allowedEmails: ["admin@example.test"],
  });
  expect(env.KIPIVO_BILLING_CATALOG).toBeUndefined();
  expect(() => readApiEnv({ ...production, GITHUB_CLIENT_SECRET: "fixture" })).toThrow(
    "GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET",
  );
});

test("redacts invalid credential-bearing settings", () => {
  expect(() =>
    readApiEnv({ ...production, BETTER_AUTH_URL: "https://private:secret@kipivo.example.test" }),
  ).toThrow("Invalid environment variables: BETTER_AUTH_URL.");
  expect(() =>
    readDatabaseEnv({ ...production, DATABASE_URL: "postgres://private:secret@/" }),
  ).toThrow("Invalid environment variables: DATABASE_URL.");
  expect(() =>
    readApiEnv({ ...production, KIPIVO_BILLING_CATALOG: "private malformed JSON" }),
  ).toThrow("Invalid environment variables: KIPIVO_BILLING_CATALOG.");
});
