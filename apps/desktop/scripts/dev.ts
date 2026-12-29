import { randomBytes } from "node:crypto";
import { globSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";
import { GoPurpose, planGo, spawnGo, waitForGoProcess } from "./lib/go.js";
import { developmentEnv } from "./lib/release-site.js";
import { resolveDesktopTarget } from "./lib/target.js";

export async function runDesktopDev({ testing = false } = {}) {
  const target = resolveDesktopTarget();
  const testDir = testing ? await mkdtemp(resolve(".cache/hmr-")) : undefined;
  const ui = testDir ? join(testDir, "apps", "desktop") : resolve(".");
  const nonce = randomBytes(24).toString("base64");
  process.env.NODE_ENV = "development";
  let server;
  try {
    // Mirror the workspace layout so the same relative imports work in the isolated HMR test.
    const catalogs = globSync("*/{common,desktop}.json", { cwd: "../../locales" });
    const inputs = catalogs.map((file) => resolve(ui, "../../locales", file));
    if (testDir) {
      await mkdir(ui, { recursive: true });
      await cp("index.html", join(ui, "index.html"));
      await cp("src", join(ui, "src"), { recursive: true });
      for (const [index, file] of catalogs.entries()) {
        const copy = inputs[index]!;
        await mkdir(dirname(copy), { recursive: true });
        await cp(join("../../locales", file), copy);
      }
    }
    server = await createServer({
      root: ui,
      configFile: false,
      envDir: false,
      html: { cspNonce: nonce },
      plugins: [
        react(),
        {
          name: "local-development-csp",
          transformIndexHtml: {
            order: "pre",
            handler(html) {
              return html
                .replace("script-src 'self'", "script-src 'self' 'nonce-" + nonce + "'")
                .replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:*");
            },
          },
        },
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        // Delayed copy events from the disposable fixture can reload the whole page mid-test.
        watch: testing ? { usePolling: true } : undefined,
        cors: false,
        fs: { allow: [ui, resolve("node_modules"), resolve("../../node_modules"), ...inputs] },
      },
      optimizeDeps: {
        include: [
          "@tanstack/react-hotkeys",
          "@voidmix/intl/format",
          "react",
          "react-dom/client",
          "mygo-runtime",
          "lucide-react",
          "react-markdown",
          "remark-gfm",
          "@xterm/xterm",
          "@xterm/addon-fit",
        ],
      },
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string") throw new Error("Expected a Vite TCP listener");
    const { port } = address;
    const flags = [
      "-ldflags",
      "-X main.devPort=" + port + " -X kipivo/apps/desktop.devPort=" + port,
    ];
    const args = testing
      ? ["test", "-tags=e2e", "-count=1", "-timeout=80s", ...flags, ".", "-run", "^TestHotReload$"]
      : ["run", ...flags, "."];
    const plan = planGo({
      target,
      purpose: testing ? GoPurpose.TEST : GoPurpose.DEV,
      baseEnv: testing ? process.env : developmentEnv(),
      args,
      extraEnv: testDir ? { TEST_UI: ui } : {},
    });
    const proc = spawnGo(plan);
    const interrupt = () => proc.kill("SIGINT");
    process.once("SIGINT", interrupt);
    process.once("SIGTERM", interrupt);
    try {
      const [code, signal] = await waitForGoProcess(proc);
      process.exitCode = code ?? (signal === "SIGINT" ? 0 : 1);
    } finally {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  } finally {
    await server?.close();
    if (testDir) await rm(testDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await runDesktopDev({ testing: process.argv.includes("--test") });
}
