import { expect } from "bun:test";
import { SQL } from "bun";
import {
  contract,
  runnerMessage,
  serverMessage,
  type RunnerMessage,
  type ServerMessage,
} from "@kipivo/protocol";
import fixtures from "@kipivo/protocol/fixtures/ws-messages.json";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import { createControlPlane } from "../src/app";
import type { AuthOptions } from "../src/auth/auth";
import { connectDb, localDatabaseUrl } from "../src/db";
import { migrateDb } from "../src/db/migrate";
import { defaultRedisUrl } from "../src/realtime";

export const testOrigin = "http://localhost:3000";
const testSecret = "test-api-ZCx01Y1GZVRXKy76-5wPgZmlNJvsjqi6";

export function rpc(url: URL, headers?: HeadersInit) {
  return createORPCClient<ContractRouterClient<typeof contract>>(
    new RPCLink({ url: new URL("/rpc", url).href, headers: new Headers(headers) }),
  );
}

export function post(url: URL, path: string, body: unknown, source?: HeadersInit) {
  const headers = new Headers(source);
  headers.set("content-type", "application/json");
  if (!headers.has("origin")) headers.set("origin", testOrigin);
  return fetch(new URL(path, url), { method: "POST", headers, body: JSON.stringify(body) });
}

export async function login(url: URL) {
  const name = `t-${Bun.randomUUIDv7().slice(-18)}`;
  const response = await post(url, "/api/auth/dev-login", { username: name });
  if (!response.ok) throw new Error(`Dev login ${response.status}: ${await response.text()}`);
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const signedToken = response.headers.get("set-auth-token");
  const client = rpc(url, { cookie });
  const [workspace] = await client.workspaces.list({});
  if (!workspace) throw new Error("No personal workspace");
  return { cookie, client, workspace, signedToken };
}

export async function waitFor<T>(
  get: () => T | Promise<T>,
  condition: (value: T) => boolean,
  label: string,
) {
  const deadline = Date.now() + 3_000;
  do {
    const value = await get();
    if (condition(value)) return value;
    await Bun.sleep(15);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

export async function harness(
  options: {
    lostGraceMs?: number;
    sweepMs?: number;
    dispatchTimeoutMs?: number;
    devLogin?: boolean;
    email?: AuthOptions["email"];
    turnstile?: AuthOptions["turnstile"];
    metricsToken?: string;
    ops?: Parameters<typeof createControlPlane>[0]["ops"];
    telemetry?: Parameters<typeof createControlPlane>[0]["telemetry"];
    billing?: Parameters<typeof createControlPlane>[0]["billing"];
    maxSessions?: number;
    rateLimits?: Parameters<typeof createControlPlane>[0]["rateLimits"];
    skillTransport?: Parameters<typeof createControlPlane>[0]["skillTransport"];
    issueTransport?: Parameters<typeof createControlPlane>[0]["issueTransport"];
    mcpExecute?: Parameters<typeof createControlPlane>[0]["mcpExecute"];
    voice?: Parameters<typeof createControlPlane>[0]["voice"];
    botRuntime?: Parameters<typeof createControlPlane>[0]["botRuntime"];
    github?: AuthOptions["github"];
    push?: Parameters<typeof createControlPlane>[0]["push"];
    telegram?: Parameters<typeof createControlPlane>[0]["telegram"];
    channelAdapters?: Parameters<typeof createControlPlane>[0]["channelAdapters"];
    sandbox?: Parameters<typeof createControlPlane>[0]["sandbox"];
    hostname?: string;
    settingsSecret?: string;
    log?: Parameters<typeof createControlPlane>[0]["log"];
    storage?: Parameters<typeof createControlPlane>[0]["storage"];
  } = {},
) {
  const source = process.env.TEST_DATABASE_URL ?? localDatabaseUrl;
  const name = `kipivo_test_${Bun.randomUUIDv7().replaceAll("-", "")}`;
  const root = new SQL(source);
  await root.unsafe(`create database "${name}"`);
  const url = new URL(source);
  url.pathname = `/${name}`;
  const { db, close } = connectDb(url.href);
  const redisUrl = process.env.TEST_REDIS_URL ?? defaultRedisUrl;
  const start = (sweepMs = options.sweepMs ?? 40) =>
    createControlPlane({
      db,
      redisUrl,
      metricsToken: options.metricsToken,
      billing: options.billing,
      ops: options.ops,
      telemetry: options.telemetry,
      sweepMs,
      rateLimits: options.rateLimits,
      storage: options.storage,
      voice: options.voice,
      settingsSecret: options.settingsSecret,
      log: options.log ?? (() => undefined),
      push: options.push,
      telegram: options.telegram,
      channelAdapters: options.channelAdapters,
      sandbox: options.sandbox,
      botRuntime: options.botRuntime,
      mcpExecute: options.mcpExecute,
      skillTransport: options.skillTransport,
      issueTransport: options.issueTransport,
      hostname: options.hostname,
      lostGraceMs: options.lostGraceMs,
      dispatchTimeoutMs: options.dispatchTimeoutMs,
      auth: {
        baseUrl: testOrigin,
        secret: testSecret,
        devLogin: options.devLogin ?? true,
        github: options.github,
        email: options.email,
        turnstile: options.turnstile,
        maxSessions: options.maxSessions,
      },
    });
  const peers: Awaited<ReturnType<typeof createControlPlane>>[] = [];
  let server: Awaited<ReturnType<typeof createControlPlane>>;
  const cleanup = async () => {
    await close();
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          await root.unsafe(
            attempt < 3
              ? `drop database if exists "${name}"`
              : `drop database if exists "${name}" with (force)`,
          );
          break;
        } catch (error) {
          const errno = (error as { errno?: string } | null)?.errno;
          if ((errno !== "55006" && errno !== "42501") || attempt === 9) throw error;
          await Bun.sleep(50 * (attempt + 1));
        }
      }
    } finally {
      await root.close();
    }
  };
  try {
    await migrateDb(db);
    server = await start();
  } catch (error) {
    await cleanup();
    throw error;
  }
  return {
    ...server,
    db,
    databaseName: name,
    redisUrl,
    async startPeer(sweepMs?: number) {
      const peer = await start(sweepMs);
      peers.push(peer);
      return peer;
    },
    async close() {
      try {
        await Promise.all([server, ...peers].map((instance) => instance.close()));
      } finally {
        await cleanup();
      }
    },
  };
}

export async function scenario(url: URL) {
  const actor = await login(url);
  const project = await actor.client.projects.create({
    workspaceId: actor.workspace.id,
    name: "Example",
    repoUrl: "https://example.org/test.git",
    defaultBranch: "main",
  });
  const task = await actor.client.tasks.create({
    projectId: project.id,
    title: "Update",
    prompt: "Add coverage",
  });
  const registration = await actor.client.runners.register({
    workspaceId: actor.workspace.id,
    name: "test machine",
  });
  const headers = { authorization: `Bearer ${registration.runnerToken}` };
  const device = rpc(url, headers);
  await device.binding.link({ projectId: project.id, localPath: "/local/should-never-be-sent" });
  const create = () => actor.client.runs.create({ taskId: task.id, executor: "mock" });
  const read = (runId: string) => actor.client.runs.get({ runId });
  const waitStatus = (runId: string, status: Awaited<ReturnType<typeof read>>["status"]) =>
    waitFor(
      () => read(runId),
      (run) => run.status === status,
      status,
    );
  const online = (want: boolean) =>
    waitFor(
      async () => (await actor.client.runners.list({ workspaceId: actor.workspace.id }))[0],
      (runner) => runner?.online === want,
      `online = ${want}`,
    );
  return {
    ...actor,
    task,
    project,
    device,
    create,
    read,
    waitStatus,
    online,
    registration,
    headers,
  };
}

// Bun supports custom HTTP headers on client WebSocket upgrades.
const BunWebSocket = WebSocket as unknown as new (
  url: URL,
  options: { headers: HeadersInit },
) => WebSocket;

export class FixtureRunner {
  readonly socket: WebSocket;
  readonly ready: Promise<void>;
  private readonly inbox: ServerMessage[] = [];
  private parseError?: Error;

  constructor(url: URL, headers: { authorization: string }) {
    const endpoint = new URL("/ws/runner", url);
    endpoint.protocol = "ws:";
    this.socket = new BunWebSocket(endpoint, { headers });
    this.socket.addEventListener("message", (event) => {
      const message = serverMessage.safeParse(JSON.parse(event.data));
      if (message.success) this.inbox.push(message.data);
      else this.parseError = message.error;
    });
    this.ready = new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve(), { once: true });
      this.socket.addEventListener(
        "error",
        (error) => reject(new Error("WebSocket failed", { cause: error })),
        { once: true },
      );
    });
  }

  send(name: keyof typeof fixtures, overrides: Record<string, unknown> = {}) {
    const parsed: RunnerMessage = runnerMessage.parse({ ...fixtures[name].message, ...overrides });
    this.socket.send(JSON.stringify(parsed));
  }

  async take<T extends ServerMessage["type"]>(type: T, runId?: string) {
    const result = await waitFor(
      () => {
        if (this.parseError) throw this.parseError;
        const index = this.inbox.findIndex(
          (item) => item.type === type && (!runId || ("run_id" in item && item.run_id === runId)),
        );
        return index < 0 ? undefined : this.inbox.splice(index, 1)[0];
      },
      (message) => !!message,
      type,
    );
    return result as Extract<ServerMessage, { type: T }>;
  }

  async next() {
    return waitFor(
      () => {
        if (this.parseError) throw this.parseError;
        return this.inbox.shift();
      },
      (message) => !!message,
      "next runner message",
    );
  }

  async hello(
    activeRuns: { run_id: string; last_acked_seq: number }[] = [],
    capabilities?: Extract<RunnerMessage, { type: "hello" }>["capabilities"],
  ) {
    await this.ready;
    this.send("hello", { active_runs: activeRuns, ...(capabilities && { capabilities }) });
    const welcome = await this.take("welcome");
    expect(welcome.ok).toBe(true);
    if (!welcome.ok) throw new Error("Protocol version rejected");
    return welcome;
  }

  close() {
    this.socket.close();
  }
}
