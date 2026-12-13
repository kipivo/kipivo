import type { StartDaemonOptions } from "./server.js";
import type { DaemonLifetime } from "./daemon-lifetime.js";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { type ClockPort, type HashPort, type IdGeneratorPort, type RunnerPort } from "@kipivo/core";
import { LocalFsStorage, SqliteStorage } from "@kipivo/storage";
import { LocalRunnerClient } from "../adapters/runner-process.js";

export interface HostConfig {
  options: StartDaemonOptions;
  stateDir: string;
  lifetime: DaemonLifetime;
}
function openStorage({ options, stateDir, lifetime }: HostConfig) {
  const storage = new SqliteStorage({
    dbPath: path.join(stateDir, "core.db"),
    resetOnSchemaMismatch: options.resetOnSchemaMismatch ?? false,
  });
  lifetime.defer(() => storage.close());
  const fsStorage = new LocalFsStorage(path.join(stateDir, "fs"));
  fsStorage.recoverImports((id) => !!storage.workspaces.get(id));
  fsStorage.gcOrphanedStaging();

  return { storage, fsStorage };
}

async function startRunner({ options, stateDir, lifetime }: HostConfig) {
  let ownedRunner: LocalRunnerClient | null = null;
  let runnerPort: RunnerPort;
  if (options.runner) {
    runnerPort = options.runner;
  } else if (options.runnerBinaryPath) {
    ownedRunner = new LocalRunnerClient({
      binaryPath: options.runnerBinaryPath,
      ...(options.maxConcurrency ? { maxConcurrency: options.maxConcurrency } : {}),
      stateDir: path.join(stateDir, "runner"),
    });
    await ownedRunner.start();
    lifetime.defer((reason) => ownedRunner?.shutdown(reason));
    runnerPort = ownedRunner;
  } else {
    runnerPort = createNoopRunnerPort();
  }
  const runnerConnected = () => (ownedRunner ? ownedRunner.connected : Boolean(options.runner));

  const runnerCapacity = () => ownedRunner?.maxConcurrency ?? options.maxConcurrency ?? 4;
  return { runnerPort, ownedRunner, runnerConnected, runnerCapacity };
}
function platformPorts() {
  const clock: ClockPort = {
    schedule(ms, cb) {
      const timer = setTimeout(cb, ms);
      return () => clearTimeout(timer);
    },
    nowMs: () => Date.now(),
    nowIso: () => new Date().toISOString(),
  };
  const ids: IdGeneratorPort = {
    next: (prefix) => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
  };
  const hash: HashPort = {
    sha256Hex: (input) => createHash("sha256").update(input).digest("hex"),
  };

  return { clock, ids, hash };
}
export async function startHost(config: HostConfig) {
  const storage = openStorage(config);
  const runner = await startRunner(config);
  return { ...storage, ...runner, ...platformPorts() };
}
export type DaemonHost = Awaited<ReturnType<typeof startHost>>;
function createNoopRunnerPort(): RunnerPort {
  return {
    async send() {},
    onMessage() {
      return () => {};
    },
  };
}
