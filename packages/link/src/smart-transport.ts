import type { EncryptedTransportEndpoint } from "./rpc-tunnel.js";

/** Only throw when the endpoint knows that no bytes were delivered. */
export class UnsentFrameError extends Error {}

export type HostRouteKind = "lan_direct" | "tailscale_mesh" | "cloud_relay";

export const ROUTE_PRIORITY_ORDER: readonly HostRouteKind[] = [
  "lan_direct",
  "tailscale_mesh",
  "cloud_relay",
];

export interface HostRouteCandidate {
  kind: HostRouteKind;
  endpointUrl: string;
  /** Whether the underlying transport carries Noise E2EE frames (must be true). */
  e2eeProtected: boolean;
  probe: () => Promise<{ reachable: boolean; rttMs?: number; error?: string }>;
  connect: () => Promise<EncryptedTransportEndpoint>;
}

export interface RouteAttemptRecord {
  kind: HostRouteKind;
  endpointUrl: string;
  reachable: boolean;
  rttMs?: number;
  error?: string;
}

export interface SmartTransportTelemetry {
  activeRoute: HostRouteKind | null;
  activeEndpointUrl: string | null;
  failoverCount: number;
  attempts: RouteAttemptRecord[];
}

/**
 * Phase 7 Direct-First Transport Selector & Automatic Failover:
 * Probes `1. LAN direct -> 2. Tailscale Mesh -> 3. Cloud Noise E2EE Relay`
 * and rejects any route without end-to-end Noise encryption.
 */
export class SmartHostTransport implements EncryptedTransportEndpoint {
  readonly #candidates: HostRouteCandidate[];
  #activeIndex = -1;
  #activeEndpoint: EncryptedTransportEndpoint | null = null;
  #failoverCount = 0;
  #attempts: RouteAttemptRecord[] = [];

  constructor(candidates: readonly HostRouteCandidate[]) {
    const priorityOf = (kind: HostRouteKind): number => ROUTE_PRIORITY_ORDER.indexOf(kind);
    this.#candidates = [...candidates].sort((a, b) => priorityOf(a.kind) - priorityOf(b.kind));
  }

  get telemetry(): SmartTransportTelemetry {
    const active = this.#activeIndex >= 0 ? this.#candidates[this.#activeIndex] : undefined;
    return {
      activeRoute: active?.kind ?? null,
      activeEndpointUrl: active?.endpointUrl ?? null,
      failoverCount: this.#failoverCount,
      attempts: [...this.#attempts],
    };
  }

  async connect(startIndex = 0): Promise<HostRouteKind> {
    for (let i = startIndex; i < this.#candidates.length; i += 1) {
      const candidate = this.#candidates[i]!;
      if (!candidate.e2eeProtected) {
        this.#attempts.push({
          kind: candidate.kind,
          endpointUrl: candidate.endpointUrl,
          reachable: false,
          error: "Rejected non-E2EE route (zero-trust policy requires Noise E2EE on all paths)",
        });
        continue;
      }

      try {
        const probeResult = await candidate.probe();
        this.#attempts.push({
          kind: candidate.kind,
          endpointUrl: candidate.endpointUrl,
          reachable: probeResult.reachable,
          ...(probeResult.rttMs !== undefined ? { rttMs: probeResult.rttMs } : {}),
          ...(probeResult.error ? { error: probeResult.error } : {}),
        });
        if (!probeResult.reachable) continue;

        this.#activeEndpoint = await candidate.connect();
        this.#activeIndex = i;
        return candidate.kind;
      } catch (err) {
        this.#attempts.push({
          kind: candidate.kind,
          endpointUrl: candidate.endpointUrl,
          reachable: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.#activeEndpoint = null;
    this.#activeIndex = -1;
    throw new Error("HOST_OFFLINE: No reachable E2EE route (LAN, Tailscale Mesh, or Cloud Relay)");
  }

  #disconnect() {
    this.#activeEndpoint = null;
    this.#activeIndex = -1;
  }

  async sendCiphertext(ciphertext: Uint8Array): Promise<void> {
    if (!this.#activeEndpoint) await this.connect();
    for (;;) {
      const next = this.#activeIndex + 1;
      try {
        await this.#activeEndpoint!.sendCiphertext(ciphertext);
        return;
      } catch (error) {
        this.#disconnect();
        // An ambiguous write may have reached Core. Never replay it on another path.
        if (!(error instanceof UnsentFrameError)) throw error;
        if (next >= this.#candidates.length)
          throw new Error("HOST_OFFLINE: No fallback routes left", { cause: error });
        await this.connect(next);
        this.#failoverCount++;
      }
    }
  }

  async receiveCiphertext(): Promise<Uint8Array> {
    if (!this.#activeEndpoint) throw new Error("SmartHostTransport is not connected");
    const endpoint = this.#activeEndpoint;
    try {
      return await endpoint.receiveCiphertext();
    } catch (error) {
      if (this.#activeEndpoint === endpoint) this.#disconnect();
      throw error;
    }
  }
}
