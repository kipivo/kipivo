import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

test("the launcher's SQLite selection controls credential warnings even with NODE_ENV=production", async () => {
  vi.stubEnv("DEV", false);
  vi.stubEnv("KIPIVO_DEV_STORE", "sqlite");
  const { credentialHint } = await import("../../features/auth/client");
  const { formatAppError } = await import("../app-error");
  for (const failure of ["account.session_read_failed", "account.session_save_failed"]) {
    expect(credentialHint(failure)).toContain("SQLite");
  }
  expect(formatAppError("provider.dev_credentials_unavailable", "fallback")).toContain("dev/vault");
  expect(credentialHint("account.invalid_credentials")).toBeUndefined();
});

test.each([undefined, "system"])("system store keeps OS guidance (%s)", async (store) => {
  vi.stubEnv("KIPIVO_DEV_STORE", store);
  const { desktopDev, sqliteDev } = await import("../dev-storage");
  expect(sqliteDev).toBe(false);
  expect(desktopDev).toBe(store === "system");
  const { credentialHint } = await import("../../features/auth/client");
  expect(credentialHint("account.session_read_failed")).toContain("钥匙串");
});
