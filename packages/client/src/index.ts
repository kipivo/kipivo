import type { CoreContract } from "@kipivo/contract/core";
import {
  createEncryptedLinkFetch,
  decodePairingUri,
  encodePairingUri,
  fromBase64,
  generateStaticKeyPair,
  NoiseIKInitiator,
  NoiseXXInitiator,
  toBase64,
  type EncryptedTransportEndpoint,
  type HandshakeCompleted,
  type PairingTicketPayload,
  type RelayEnvelope,
  type StaticKeyPair,
} from "@kipivo/link";
import {
  CLIENT_PROTOCOL_VERSION,
  type Capability,
  type ClientKind,
  type CommandBody,
  type CommandEnvelope,
  type HelloResponse,
  type WorkspaceEvent,
} from "@kipivo/protocol/client";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";

export {
  createEncryptedLinkFetch,
  decodePairingUri,
  encodePairingUri,
  fromBase64,
  generateStaticKeyPair,
  NoiseIKInitiator,
  NoiseXXInitiator,
  toBase64,
  type EncryptedTransportEndpoint,
  type HandshakeCompleted,
  type PairingTicketPayload,
  type RelayEnvelope,
  type StaticKeyPair,
};
export type CoreRpcClient = ContractRouterClient<CoreContract>;

export interface TauriBridgeInvoke {
  (
    command: "kipivo_rpc",
    args: {
      method: string;
      path: string;
      headers: Record<string, string>;
      bodyBase64?: string;
    },
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    bodyBase64: string;
  }>;
}

export function createTauriBridgeFetch(invokeFn: TauriBridgeInvoke): typeof fetch {
  return async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key] = value;
    });

    let bodyBase64: string | undefined;
    if (req.method !== "GET" && req.method !== "HEAD") {
      const bytes = new Uint8Array(await req.arrayBuffer());
      if (bytes.byteLength > 0) {
        bodyBase64 = encodeBase64(bytes);
      }
    }

    const res = await invokeFn("kipivo_rpc", {
      method: req.method,
      path: `${url.pathname}${url.search}`,
      headers,
      ...(bodyBase64 ? { bodyBase64 } : {}),
    });

    const responseBytes = res.bodyBase64 ? decodeBase64(res.bodyBase64) : new Uint8Array();
    return new Response(new Uint8Array(responseBytes), {
      status: res.status,
      headers: res.headers,
    });
  };
}

export interface KipivoClientOptions {
  rpcOrigin?: string;
  rpcPath?: `/${string}`;
  fetchImpl: typeof fetch;
  clientKind: ClientKind;
  clientName: string;
  clientVersion: string;
  deviceId: string;
  commandTtlMs?: number;
  nowMs?: () => number;
  generateId?: () => string;
}

export class WorkspaceCursorSync {
  readonly #cursors = new Map<string, number>();

  getCursor(workspaceId: string): number {
    return this.#cursors.get(workspaceId) ?? 0;
  }

  advance(workspaceId: string, events: readonly WorkspaceEvent[]): WorkspaceEvent[] {
    let current = this.getCursor(workspaceId);
    const fresh: WorkspaceEvent[] = [];
    for (const event of events) {
      if (event.workspaceId !== workspaceId) continue;
      if (event.workspaceSeq > current) {
        current = event.workspaceSeq;
        fresh.push(event);
      }
    }
    this.#cursors.set(workspaceId, current);
    return fresh;
  }

  reset(workspaceId: string, snapshotSeq = 0): void {
    this.#cursors.set(workspaceId, snapshotSeq);
  }

  hasGap(workspaceId: string, incomingSeq: number): boolean {
    const current = this.getCursor(workspaceId);
    return current > 0 && incomingSeq > current + 1;
  }
}

export class KipivoClient {
  readonly rpc: CoreRpcClient;
  readonly cursors = new WorkspaceCursorSync();
  readonly #options: Required<
    Pick<
      KipivoClientOptions,
      "clientKind" | "clientName" | "clientVersion" | "deviceId" | "commandTtlMs"
    >
  >;
  readonly #nowMs: () => number;
  readonly #generateId: () => string;
  #hello: HelloResponse | null = null;

  constructor(options: KipivoClientOptions) {
    const link = new RPCLink({
      origin: options.rpcOrigin ?? "http://kipivo.local",
      url: options.rpcPath ?? "/rpc",
      fetch: (url, init) => options.fetchImpl(url, init),
    });
    this.rpc = createORPCClient<CoreRpcClient>(link);
    this.#options = {
      clientKind: options.clientKind,
      clientName: options.clientName,
      clientVersion: options.clientVersion,
      deviceId: options.deviceId,
      commandTtlMs: options.commandTtlMs ?? 60_000,
    };
    this.#nowMs = options.nowMs ?? (() => Date.now());
    this.#generateId = options.generateId ?? (() => crypto.randomUUID());
  }

  async connect(): Promise<HelloResponse> {
    this.#hello = await this.rpc.hello({
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      minSupportedVersion: 1,
      clientKind: this.#options.clientKind,
      clientName: this.#options.clientName,
      clientVersion: this.#options.clientVersion,
    });
    return this.#hello;
  }

  hasCapability(capability: Capability): boolean {
    return this.#hello?.capabilities.includes(capability) ?? false;
  }

  buildCommandEnvelope(input: {
    workspaceId: string;
    body: CommandBody;
    commandId?: string;
    expectedVersion?: number;
  }): CommandEnvelope {
    const now = this.#nowMs();
    return {
      v: CLIENT_PROTOCOL_VERSION,
      commandId: input.commandId ?? `cmd_${this.#generateId()}`,
      clientKind: this.#options.clientKind,
      deviceId: this.#options.deviceId,
      workspaceId: input.workspaceId,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + this.#options.commandTtlMs).toISOString(),
      nonce: `nonce_${this.#generateId()}`,
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      body: input.body,
    };
  }

  async sendCommand(input: {
    workspaceId: string;
    body: CommandBody;
    commandId?: string;
    expectedVersion?: number;
  }) {
    const envelope = this.buildCommandEnvelope(input);
    return this.rpc.commands.execute(envelope);
  }

  async catchUpWorkspace(
    workspaceId: string,
    pageSize = 200,
    maxPages = 20,
  ): Promise<WorkspaceEvent[]> {
    const collected: WorkspaceEvent[] = [];
    for (let page = 0; page < maxPages; page += 1) {
      const afterSeq = this.cursors.getCursor(workspaceId);
      const events = await this.rpc.events.list({ workspaceId, afterSeq, limit: pageSize });
      if (events.length === 0) break;
      const fresh = this.cursors.advance(workspaceId, events);
      collected.push(...fresh);
      if (events.length < pageSize || fresh.length === 0) break;
    }
    return collected;
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export { sessionValid, refreshLocalSession } from "./session.js";

export { automationTemplate, planTemplate } from "./bot-plan-template.js";
export { jobBoard, jobReport, canReviseJob, editableJobStep } from "./bot-job-board.js";

export { verifyMobilePairing, type MobileTicket } from "./mobile-pairing.js";
