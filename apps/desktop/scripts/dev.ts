import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { createServer } from "vite";
import { readDevCredentialStore, type DevCredentialStore } from "../../../tools/desktop-dev-config";
import mygo from "../mygo.json" with { type: "json" };

export interface DevOrigin {
  origin: string;
  host: string;
  port: number;
}

export interface OwnedViteListener {
  address(): string | AddressInfo | null;
  onUnexpectedClose(listener: () => void): () => void;
  close(): Promise<void>;
}

export interface MyGoProcess {
  exited: Promise<number>;
  terminate(signal?: NodeJS.Signals): void;
}

export interface RunDesktopDevOptions {
  devUrl?: string;
  desktopDir?: string;
  args?: string[];
  platform?: NodeJS.Platform;
  configPath?: string;
  startVite?: (target: ViteLaunch) => Promise<OwnedViteListener>;
  spawnMyGo?: (target: MyGoLaunch) => MyGoProcess;
  onSignal?: (signal: NodeJS.Signals, handler: () => void) => () => void;
  logError?: (message: string) => void;
}

interface ViteLaunch {
  host: string;
  port: number;
  root: string;
  credentialStore: DevCredentialStore;
}

interface MyGoLaunch {
  cwd: string;
  args: string[];
  env: { KIPIVO_DEV_STORE: DevCredentialStore };
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function parseDevOrigin(devUrl: string): DevOrigin {
  const url = URL.parse(devUrl);
  if (
    !url ||
    url.protocol !== "http:" ||
    !LOOPBACK_HOSTS.has(url.hostname) ||
    !url.port ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error(`Invalid loopback devUrl in mygo.json: ${devUrl}`);
  }
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port in mygo.json devUrl: ${devUrl}`);
  }
  const host = url.hostname === "[::1]" ? "::1" : url.hostname;
  return { origin: url.origin, host, port };
}

function isMatchingBoundAddress(
  address: string | AddressInfo | null,
  expectedHost: string,
  expectedPort: number,
) {
  if (!address || typeof address !== "object") return false;
  if (address.port !== expectedPort) return false;
  if (expectedHost === "localhost") {
    return address.address === "127.0.0.1" || address.address === "::1";
  }
  return address.address === expectedHost;
}

async function defaultStartVite({
  host,
  port,
  root,
  credentialStore,
}: ViteLaunch): Promise<OwnedViteListener> {
  const server = await createServer({
    configFile: resolve(root, "vite.config.ts"),
    root,
    define: { "import.meta.env.KIPIVO_DEV_STORE": JSON.stringify(credentialStore) },
    server: { host, port, strictPort: true },
  });
  try {
    await server.listen(port);
  } catch (error) {
    await server.close().catch(() => {});
    throw error;
  }

  return {
    address: () => server.httpServer?.address() ?? null,
    onUnexpectedClose(listener) {
      const httpServer = server.httpServer;
      if (!httpServer) return () => {};
      httpServer.on("close", listener);
      httpServer.on("error", listener);
      return () => {
        httpServer.off("close", listener);
        httpServer.off("error", listener);
      };
    },
    close: () => server.close(),
  };
}

function defaultSpawnMyGo({ cwd, args, env }: MyGoLaunch): MyGoProcess {
  const child = spawn("go", ["tool", "mygo", "dev", "-skip-dev-command", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  const exited = new Promise<number>((resolveExit) => {
    child.once("error", () => resolveExit(1));
    child.once("exit", (code, signal) => {
      resolveExit(code ?? (signal ? 1 : 0));
    });
  });
  return {
    exited,
    terminate(signal = "SIGTERM") {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
    },
  };
}

function defaultOnSignal(signal: NodeJS.Signals, handler: () => void) {
  process.on(signal, handler);
  return () => {
    process.off(signal, handler);
  };
}

export async function runDesktopDev(options: RunDesktopDevOptions = {}): Promise<number> {
  const desktopDir = options.desktopDir ?? resolve(import.meta.dirname, "..");
  const { origin, host, port } = parseDevOrigin(options.devUrl ?? mygo.devUrl);
  const startVite = options.startVite ?? defaultStartVite;
  const spawnMyGo = options.spawnMyGo ?? defaultSpawnMyGo;
  const onSignal = options.onSignal ?? defaultOnSignal;
  const logError = options.logError ?? ((message) => console.error(message));
  const platform = options.platform ?? process.platform;
  const args = [...(options.args ?? [])];

  let vite: OwnedViteListener;
  let credentialStore: DevCredentialStore;
  try {
    credentialStore = readDevCredentialStore(options.configPath);
    if (credentialStore === "system" && platform !== "darwin" && platform !== "linux") {
      throw new Error("The system credential store requires macOS or Linux.");
    }
    if (platform === "darwin" && credentialStore === "sqlite") args.push("-sign", "-");
    vite = await startVite({ host, port, root: desktopDir, credentialStore });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logError(`Failed to start Vite dev server at ${origin}: ${detail}`);
    return 1;
  }

  if (!isMatchingBoundAddress(vite.address(), host, port)) {
    await vite.close().catch(() => {});
    logError(`Vite dev server did not bind the expected loopback origin ${origin}.`);
    return 1;
  }

  let shuttingDown = false;
  let listenerDied = false;
  let mygoProcess: MyGoProcess | null = null;

  const offUnexpectedClose = vite.onUnexpectedClose(() => {
    if (shuttingDown) return;
    listenerDied = true;
    logError(`Vite dev server at ${origin} stopped unexpectedly; stopping native session.`);
    mygoProcess?.terminate("SIGTERM");
  });

  const handleSignal = (signal: NodeJS.Signals) => {
    shuttingDown = true;
    mygoProcess?.terminate(signal);
  };
  const offSigint = onSignal("SIGINT", () => handleSignal("SIGINT"));
  const offSigterm = onSignal("SIGTERM", () => handleSignal("SIGTERM"));

  try {
    mygoProcess = spawnMyGo({
      cwd: desktopDir,
      args,
      env: { KIPIVO_DEV_STORE: credentialStore },
    });
    const exitCode = await mygoProcess.exited;
    return listenerDied ? 1 : exitCode;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    logError(`Failed to start MyGo native session for ${origin}: ${detail}`);
    return 1;
  } finally {
    shuttingDown = true;
    offUnexpectedClose();
    offSigint();
    offSigterm();
    await vite.close().catch(() => {});
  }
}

if (import.meta.main) {
  const code = await runDesktopDev({ args: process.argv.slice(2) });
  process.exit(code);
}
