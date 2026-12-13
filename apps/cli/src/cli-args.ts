import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import type { CoreRpcClient } from "@kipivo/client";
import type { ClientKind, CommandBody } from "@kipivo/protocol/client";
import type { CliAuthHooks } from "./commands/auth.js";

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  stdin?: Readable & { isTTY?: boolean; setRawMode?: (raw: boolean) => void };
  signal?: AbortSignal;
  authHooks?: CliAuthHooks;
  createClient?: (options: {
    stateDir?: string;
    hostUrl?: string;
    hostPublicKeyBase64?: string;
    relayToken?: string;
    deviceId: string;
  }) => Promise<{ client: CoreRpcClient; clientKind: ClientKind; close?: () => Promise<void> }>;
}

export interface ConnectedCliContext {
  client: CoreRpcClient;
  clientKind: ClientKind;
  deviceId: string;
  stateDir: string;
  hostUrl?: string;
  ndjson: boolean;
  io: CliIo;
  print: (value: unknown) => void;
}

export function parseFlag(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  return args[idx + 1];
}

export function hasFlag(args: readonly string[], flag: string): boolean {
  return args.includes(flag);
}

export function parseIntFlag(
  args: readonly string[],
  flag: string,
  fallback?: number,
): number | undefined {
  const raw = parseFlag(args, flag);
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid integer for ${flag}: ${raw}`);
  }
  return parsed;
}

export function parseRepeatedMapFlags(
  args: readonly string[],
  flag: string,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== flag) continue;
    const entry = args[i + 1];
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq > 0 && eq < entry.length - 1) {
      result[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
  }
  return result;
}

export function formatOutput(value: unknown, ndjson: boolean): string {
  if (ndjson) {
    if (Array.isArray(value)) {
      return value.map((item) => JSON.stringify(item)).join("\n");
    }
    return JSON.stringify(value);
  }
  return JSON.stringify(value, null, 2);
}

export function buildEnvelope(input: {
  clientKind: ClientKind;
  deviceId: string;
  workspaceId: string;
  expectedVersion?: number;
  body: CommandBody;
}) {
  const now = Date.now();
  return {
    v: 1 as const,
    commandId: `cmd_${randomUUID()}`,
    clientKind: input.clientKind,
    deviceId: input.deviceId,
    workspaceId: input.workspaceId,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 60_000).toISOString(),
    nonce: `nonce_${randomUUID()}`,
    ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    body: input.body,
  };
}
