import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import viteConfig from "../../vite.config";
import { parseDevOrigin, runDesktopDev, type OwnedViteListener } from "../dev";

function createFakeVite(port = 5173, address = "127.0.0.1") {
  let onClose: (() => void) | undefined;
  const close = vi.fn(async () => {});
  const listener: OwnedViteListener = {
    address: () => ({ address, family: "IPv4", port }),
    onUnexpectedClose(cb) {
      onClose = cb;
      return () => {
        onClose = undefined;
      };
    },
    close,
  };
  return {
    listener,
    close,
    triggerUnexpectedClose() {
      onClose?.();
    },
  };
}

describe("desktop development launcher (R6) and preview loopback config (R7)", () => {
  function configFile(contents: string) {
    const dir = mkdtempSync(join(tmpdir(), "kipivo-config-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "kipivo.dev.yaml");
    writeFileSync(path, contents);
    return path;
  }

  test.each([
    { platform: "darwin", store: "sqlite", flags: ["-background", "-sign", "-"] },
    { platform: "linux", store: "sqlite", flags: ["-background"] },
    { platform: "darwin", store: "system", flags: ["-background"] },
    { platform: "linux", store: "system", flags: ["-background"] },
  ] as const)("launches $platform with $store", async ({ platform, store, flags }) => {
    const vite = createFakeVite();
    const startVite = vi.fn(async () => vite.listener);
    const spawnMyGo = vi.fn(() => ({ exited: Promise.resolve(0), terminate: vi.fn() }));
    const code = await runDesktopDev({
      platform,
      configPath: configFile("credentialStore: " + store),
      args: ["-background"],
      startVite,
      spawnMyGo,
      onSignal: () => () => {},
    });
    expect(code).toBe(0);
    expect(startVite).toHaveBeenCalledWith(expect.objectContaining({ credentialStore: store }));
    expect(spawnMyGo).toHaveBeenCalledWith({
      cwd: expect.any(String),
      args: flags,
      env: { KIPIVO_DEV_STORE: store },
    });
    expect(vite.close).toHaveBeenCalledOnce();
  });

  test.each([
    "",
    "credentialStore: unsupported",
    "credentialStore: sqlite\nextra: fixture",
    "credentialStore: [fixture",
  ])("invalid YAML or settings stop before Vite and MyGo start (%#)", async (contents) => {
    const startVite = vi.fn(),
      spawnMyGo = vi.fn(),
      logError = vi.fn();
    const result = await runDesktopDev({
      configPath: configFile(contents),
      startVite,
      spawnMyGo,
      logError,
    });
    expect(result).toBe(1);
    expect(startVite).not.toHaveBeenCalled();
    expect(spawnMyGo).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(expect.stringContaining("kipivo.dev.yaml"));
    expect(logError).not.toHaveBeenCalledWith(expect.stringContaining("fixture"));
  });

  test("parseDevOrigin accepts loopback HTTP origins with explicit ports and rejects others", () => {
    expect(parseDevOrigin("http://127.0.0.1:5173")).toEqual({
      origin: "http://127.0.0.1:5173",
      host: "127.0.0.1",
      port: 5173,
    });
    expect(parseDevOrigin("http://[::1]:5173")).toEqual({
      origin: "http://[::1]:5173",
      host: "::1",
      port: 5173,
    });
    for (const invalid of [
      "https://127.0.0.1:5173",
      "http://example.com:5173",
      "http://127.0.0.1",
      "http://127.0.0.1:5173/app",
      "http://127.0.0.1:5173?foo=bar",
    ]) {
      expect(() => parseDevOrigin(invalid)).toThrow();
    }
  });

  test("never starts MyGo when Vite fails to bind or binds the wrong port", async () => {
    const errors: string[] = [];
    const spawnMyGo = vi.fn();

    const bindFailureCode = await runDesktopDev({
      devUrl: "http://127.0.0.1:5173",
      startVite: async () => {
        throw new Error("EADDRINUSE");
      },
      spawnMyGo,
      logError: (msg) => errors.push(msg),
    });
    expect(bindFailureCode).toBe(1);
    expect(spawnMyGo).not.toHaveBeenCalled();
    expect(errors[0]).toContain("http://127.0.0.1:5173");

    const wrongPort = createFakeVite(5174);
    const mismatchCode = await runDesktopDev({
      devUrl: "http://127.0.0.1:5173",
      startVite: async () => wrongPort.listener,
      spawnMyGo,
      logError: (msg) => errors.push(msg),
    });
    expect(mismatchCode).toBe(1);
    expect(spawnMyGo).not.toHaveBeenCalled();
    expect(wrongPort.close).toHaveBeenCalledTimes(1);
  });

  test("closes owned Vite when MyGo exits and terminates MyGo if Vite dies unexpectedly", async () => {
    const healthyVite = createFakeVite(5173);
    const terminateHealthy = vi.fn();
    const okCode = await runDesktopDev({
      devUrl: "http://127.0.0.1:5173",
      startVite: async () => healthyVite.listener,
      spawnMyGo: () => ({
        exited: Promise.resolve(0),
        terminate: terminateHealthy,
      }),
      onSignal: () => () => {},
    });
    expect(okCode).toBe(0);
    expect(terminateHealthy).not.toHaveBeenCalled();
    expect(healthyVite.close).toHaveBeenCalledTimes(1);

    const dyingVite = createFakeVite(5173);
    let resolveMyGo!: (code: number) => void;
    const terminateDying = vi.fn(() => resolveMyGo(0));
    const errors: string[] = [];
    const dyingPromise = runDesktopDev({
      devUrl: "http://127.0.0.1:5173",
      startVite: async () => dyingVite.listener,
      spawnMyGo: () => ({
        exited: new Promise<number>((resolve) => {
          resolveMyGo = resolve;
        }),
        terminate: terminateDying,
      }),
      onSignal: () => () => {},
      logError: (msg) => errors.push(msg),
    });

    await Promise.resolve();
    dyingVite.triggerUnexpectedClose();
    expect(await dyingPromise).toBe(1);
    expect(terminateDying).toHaveBeenCalledWith("SIGTERM");
    expect(dyingVite.close).toHaveBeenCalledTimes(1);
    expect(errors[0]).toContain("http://127.0.0.1:5173");
  });

  test("desktop Vite config pins preview.host to 127.0.0.1 and keeps prerender port exception scoped", async () => {
    const serveConfig = await (typeof viteConfig === "function"
      ? viteConfig({ command: "serve", mode: "development", isSsrBuild: false, isPreview: false })
      : viteConfig);
    expect(serveConfig.server?.host).toBe("127.0.0.1");
    expect(serveConfig.preview?.host).toBe("127.0.0.1");

    const previewConfig = await (typeof viteConfig === "function"
      ? viteConfig({ command: "serve", mode: "production", isSsrBuild: false, isPreview: true })
      : viteConfig);
    const hasFixedPort = (cfg: typeof previewConfig) =>
      (cfg.plugins ?? []).some(
        (plugin) =>
          plugin &&
          typeof plugin === "object" &&
          "name" in plugin &&
          plugin.name === "kipivo:fixed-port",
      );
    expect(hasFixedPort(previewConfig)).toBe(true);

    const prev = process.env.TSS_PRERENDERING;
    process.env.TSS_PRERENDERING = "true";
    try {
      const prerenderConfig = await (typeof viteConfig === "function"
        ? viteConfig({ command: "serve", mode: "production", isSsrBuild: false, isPreview: true })
        : viteConfig);
      expect(hasFixedPort(prerenderConfig)).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.TSS_PRERENDERING;
      else process.env.TSS_PRERENDERING = prev;
    }
  });
});
