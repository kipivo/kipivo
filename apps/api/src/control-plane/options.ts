import type { TelemetryOptions } from "../telemetry/transport";
import type { OpsOptions } from "../ops/routes";
import type { BillingOptions } from "../billing/stripe";
import type { RateLimits } from "./rate-limit";
import type { VoiceOptions } from "../agent/transcription";
import type { BotRuntime } from "../agent";
import type { AuthOptions } from "../auth/auth";
import type { TelegramOptions } from "../channels/telegram";
import type { ChannelAdapters } from "../channels/adapter";
import type { Db } from "../db";
import type { IntegrationTransport } from "../integrations/network";
import type { integrationRegistry } from "../integrations/registry";
import type { LogSink } from "../observability";
import type { createRunPush } from "../push";
import type { ComputerServiceOptions } from "../sandbox/computers";
import type { StorageOptions } from "../storage/routes";

export interface ServerOptions {
  log?: LogSink;
  telemetry?: TelemetryOptions;
  ops?: OpsOptions;
  billing?: BillingOptions;
  metricsToken?: string;
  db: Db;
  redisUrl: string;
  auth: AuthOptions;
  storage?: StorageOptions;
  push?: Parameters<typeof createRunPush>[1];
  telegram?: TelegramOptions;
  channelAdapters?: ChannelAdapters;
  botRuntime?: BotRuntime;
  voice?: VoiceOptions;
  settingsSecret?: string;
  skillTransport?: IntegrationTransport;
  issueTransport?: IntegrationTransport;
  mcpExecute?: ReturnType<typeof integrationRegistry>["call"];
  sandbox?: Omit<ComputerServiceOptions, "onRunnerReady" | "onError" | "meter"> & {
    maintenanceMs?: number;
  };
  routineIntervalMs?: number;
  hostname?: string;
  port?: number;
  lostGraceMs?: number;
  sweepMs?: number;
  dispatchTimeoutMs?: number;
  rateLimits?: RateLimits;
  trustProxy?: boolean;
}
