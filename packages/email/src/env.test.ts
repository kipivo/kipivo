import { defineEnv, EnvError } from "@voidmix/env";
import { afterEach, expect, test, vi } from "vitest";
import { emailEnv, envs, loadEmailEnv } from "./env";

const settings = {
  RESEND_API_KEY: crypto.randomUUID(),
  RESEND_FROM: "accounts@example.invalid",
};
const smtp = { SMTP_FROM: settings.RESEND_FROM, SMTP_HOST: "smtp.example.invalid" };

afterEach(() => vi.unstubAllEnvs());

test("explicit input never falls back to credentials in the host process", () => {
  vi.stubEnv("RESEND_API_KEY", settings.RESEND_API_KEY);
  vi.stubEnv("RESEND_FROM", settings.RESEND_FROM);
  expect(loadEmailEnv({})).toEqual({ provider: "disabled" });
  expect(loadEmailEnv({ RESEND_API_KEY: "  ", SMTP_PORT: "" })).toEqual({ provider: "disabled" });
  expect(loadEmailEnv(smtp).provider).toBe("smtp");
});

test("the email preset defers validation until envs is called", () => {
  for (const key of Object.keys(emailEnv.server)) vi.stubEnv(key, undefined);
  vi.stubEnv("RESEND_API_KEY", settings.RESEND_API_KEY);
  expect(Object.keys(emailEnv.server)).toContain("RESEND_FROM");
  expect(envs().RESEND_FROM).toBeUndefined();
  expect(() => loadEmailEnv()).toThrow("RESEND_FROM");
  vi.stubEnv("RESEND_FROM", settings.RESEND_FROM);
  expect(envs().RESEND_FROM).toBe(settings.RESEND_FROM);
  expect(loadEmailEnv().provider).toBe("resend");
  vi.stubEnv("SMTP_PORT", "invalid");
  expect(envs).toThrow("SMTP_PORT");
});

test("the preset keeps provider credentials server-only", () => {
  const client = defineEnv({ extends: [emailEnv], isServer: false, runtimeEnv: settings });
  expect(Object.keys(client)).toEqual([]);
  expect(() => client.RESEND_API_KEY).toThrow(EnvError);
  expect(() => client.SMTP_PASSWORD).toThrow(EnvError);
});

test("Resend needs a complete, unambiguous server configuration", () => {
  expect(() => loadEmailEnv({ RESEND_FROM: settings.RESEND_FROM })).toThrow("RESEND_API_KEY");
  expect(() => loadEmailEnv({ RESEND_API_KEY: settings.RESEND_API_KEY })).toThrow("RESEND_FROM");
  expect(() => loadEmailEnv({ ...settings, SMTP_PORT: "587" })).toThrow("only one");
  expect(() =>
    loadEmailEnv({
      ...settings,
      SMTP_HOST: "smtp.example.invalid",
      SMTP_FROM: settings.RESEND_FROM,
    }),
  ).toThrow("only one");
});

test("invalid senders and keys are reported by name without values", () => {
  const invalid = { RESEND_API_KEY: settings.RESEND_API_KEY + " invalid", RESEND_FROM: "invalid" };
  const load = () => loadEmailEnv(invalid);
  expect(load).toThrow("RESEND_FROM");
  expect(load).toThrow("RESEND_API_KEY");
  expect(load).not.toThrow(settings.RESEND_API_KEY);
  expect(() => loadEmailEnv({ ...smtp, SMTP_FROM: "invalid" })).toThrow("SMTP_FROM");
});

test("SMTP parses the port and defaults to an unauthenticated relay on port 587", () => {
  expect(loadEmailEnv(smtp)).toEqual({
    provider: "smtp",
    host: smtp.SMTP_HOST,
    from: smtp.SMTP_FROM,
    port: 587,
    requireTLS: true,
    auth: undefined,
  });
  expect(loadEmailEnv({ ...smtp, SMTP_PORT: "465" })).toMatchObject({ port: 465 });
});

test.each(["0", "65536", "1e3", "587.1"])("SMTP rejects invalid port %s", (port) => {
  expect(() => loadEmailEnv({ ...smtp, SMTP_PORT: port })).toThrow("SMTP_PORT");
});

test("SMTP requires both sender and host, with paired optional credentials", () => {
  const password = crypto.randomUUID();
  expect(() => loadEmailEnv({ SMTP_FROM: smtp.SMTP_FROM })).toThrow("SMTP_HOST");
  expect(() => loadEmailEnv({ SMTP_HOST: smtp.SMTP_HOST })).toThrow("SMTP_FROM");
  expect(() => loadEmailEnv({ ...smtp, SMTP_USER: "test" })).toThrow("SMTP_PASSWORD");
  expect(() => loadEmailEnv({ ...smtp, SMTP_PASSWORD: password })).toThrow("SMTP_USER");
  expect(() => loadEmailEnv({ ...smtp, SMTP_PASSWORD: password })).not.toThrow(password);
  const config = loadEmailEnv({ ...smtp, SMTP_USER: "test", SMTP_PASSWORD: password });
  expect(
    config.provider === "smtp" && config.auth?.user === "test" && config.auth.pass === password,
  ).toBe(true);
});
