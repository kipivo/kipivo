import { DaemonLifetime } from "./daemon-lifetime.js";
import { createDaemonServices } from "./daemon-services.js";
import { createDaemonHttpServer } from "./daemon-http.js";
import { createRpcHandler } from "./daemon-rpc.js";
import { acquireHostLease } from "./host-lease.js";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KipivoCoreEngine, HarnessAdapterPort, RunnerPort } from "@kipivo/core";
import type { LocalFsStorage, SqliteStorage } from "@kipivo/storage";
import type { McpClientRuntime } from "../adapters/mcp-client.js";
import type {
  ProactiveOrchestrator,
  DecisionProvider,
  NotificationPolicyConfig,
} from "../assistant/proactive.js";
import type { RoutineScheduler } from "./routine-scheduler.js";

export interface DaemonRuntimeInfo {
  pid: number;
  hostId: string;
  socketPath: string;
  token: string;
  version: string;
  startedAt: string;
}

export interface StartDaemonOptions {
  stateDir?: string;
  socketPath?: string;
  runnerBinaryPath?: string;
  maxConcurrency?: number;
  approvalTtlMs?: number;
  runner?: RunnerPort;
  harness?: HarnessAdapterPort;
  projectRootForSkills?: string;
  hostId?: string;
  resetOnSchemaMismatch?: boolean;
  decisionProvider?: DecisionProvider;
  notificationPolicy?: NotificationPolicyConfig;
  routineTickIntervalMs?: number;
  mcpFetchImpl?: typeof fetch;
}

export interface RunningDaemon {
  info: DaemonRuntimeInfo;
  engine: KipivoCoreEngine;
  proactive: ProactiveOrchestrator;
  mcpRuntime: McpClientRuntime;
  scheduler: RoutineScheduler;
  storage: SqliteStorage;
  fsStorage: LocalFsStorage;
  stop: (reason?: string) => Promise<void>;
}

const DAEMON_VERSION = "0.0.1-canary.0";

export async function startDaemon(options: StartDaemonOptions = {}): Promise<RunningDaemon> {
  const stateDir = path.resolve(options.stateDir ?? path.join(os.homedir(), ".kipivo"));
  const release = acquireHostLease(stateDir);
  const lifetime = new DaemonLifetime();
  lifetime.defer(release);
  try {
    return await launch(options, fs.realpathSync(stateDir), lifetime);
  } catch (error) {
    await lifetime.stop("startup failure").catch(() => {
      /* Report the original startup error. */
    });
    throw error;
  }
}
async function launch(
  options: StartDaemonOptions,
  stateDir: string,
  lifetime: DaemonLifetime,
): Promise<RunningDaemon> {
  const runDir = path.join(stateDir, "run");
  fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });

  // macOS sockaddr_un has only 104 bytes, often shorter than a scoped state path.
  const socketDir =
    !options.socketPath &&
    process.platform !== "win32" &&
    Buffer.byteLength(path.join(runDir, "core.sock")) >= 103
      ? fs.mkdtempSync("/tmp/kipivo-")
      : undefined;
  if (socketDir) lifetime.defer(() => fs.rmSync(socketDir, { recursive: true, force: true }));
  const socketPath =
    options.socketPath ??
    (process.platform === "win32"
      ? `\\\\.\\pipe\\kipivo-core-${process.pid}`
      : path.join(socketDir ?? runDir, "core.sock"));

  if (process.platform !== "win32" && fs.existsSync(socketPath)) {
    fs.rmSync(socketPath, { force: true });
  }

  const services = await createDaemonServices(options, stateDir, lifetime);
  const { storage, fsStorage, engine, proactive, mcpRuntime, scheduler, ownedRunner, clock } =
    services;
  const hostId = options.hostId ?? `host_${os.hostname()}`;
  const token = randomBytes(24).toString("hex");
  const startedAt = clock.nowIso();

  const rpcHandler = createRpcHandler(services, {
    hostId,
    stateDir,
    version: DAEMON_VERSION,
    fetchImpl: options.mcpFetchImpl,
    stop: lifetime.stop,
  });
  const server = createDaemonHttpServer(services, { rpcHandler, stateDir, token });
  async function resync() {
    engine.retireUnconfirmedDispatches();
    if (ownedRunner) {
      await ownedRunner.resume();
      storage.outbox.confirmReceipts({ keys: ownedRunner.takeReceipts(), at: clock.nowIso() });
    }
    await engine.requestReconcileForActiveRuns();
  }
  await resync();
  ownedRunner?.watch(resync);

  lifetime.defer(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (process.platform !== "win32") {
    lifetime.defer(() => fs.rmSync(socketPath, { force: true }));
    fs.chmodSync(socketPath, 0o600);
  }
  const info: DaemonRuntimeInfo = {
    pid: process.pid,
    hostId,
    socketPath,
    token,
    version: DAEMON_VERSION,
    startedAt,
  };

  const infoPath = path.join(runDir, "core.json");
  const staging = path.join(runDir, randomUUID());

  try {
    fs.writeFileSync(staging, JSON.stringify(info, null, 2), { mode: 0o600, flag: "wx" });
    fs.renameSync(staging, infoPath);
  } finally {
    fs.rmSync(staging, { force: true });
  }
  lifetime.defer(() => fs.rmSync(infoPath, { force: true }));
  lifetime.defer(() => scheduler.stop());
  scheduler.start();
  return {
    info,
    engine,
    proactive,
    mcpRuntime,
    scheduler,
    storage,
    fsStorage,
    stop: lifetime.stop,
  };
}
