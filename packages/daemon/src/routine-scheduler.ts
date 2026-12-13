import type { ProactiveOrchestrator } from "./proactive.js";

export interface RoutineSchedulerStats {
  running: boolean;
  intervalMs: number;
  tickCount: number;
  lastTickAt: string | null;
  lastTriggeredCount: number;
}

export interface RoutineSchedulerOptions {
  proactive: ProactiveOrchestrator;
  assistant?: { tick(): void };
  botPlans?: { tick(nowMs: number): void };
  botJobs?: { tick(nowMs: number): void };
  botKnowledge?: { tick(nowMs: number): Promise<void> };
  botAutomations?: { tick(nowMs: number): Promise<void> };
  intervalMs?: number;
  nowMs?: () => number;
  onTriggered?: (
    results: Array<{
      routineId: string;
      workspaceId: string;
      shouldWakeCodingAgent: boolean;
      nextRunAt: string;
    }>,
  ) => void | Promise<void>;
}

/**
 * Background heartbeat scheduler for proactive routines.
 * Scans due routines via `ProactiveOrchestrator.tickDueRoutines` with single-flight protection
 * and stops cleanly on daemon shutdown.
 */
export class RoutineScheduler {
  readonly #botKnowledge?: RoutineSchedulerOptions["botKnowledge"];
  readonly #botAutomations?: RoutineSchedulerOptions["botAutomations"];
  readonly #botJobs?: RoutineSchedulerOptions["botJobs"];
  readonly #assistant?: RoutineSchedulerOptions["assistant"];
  readonly #botPlans?: RoutineSchedulerOptions["botPlans"];
  readonly #proactive: ProactiveOrchestrator;
  readonly #intervalMs: number;
  readonly #nowMs: () => number;
  readonly #onTriggered?: RoutineSchedulerOptions["onTriggered"];
  #timer: ReturnType<typeof setInterval> | null = null;
  #inFlight = false;
  #tickCount = 0;
  #lastTickAt: string | null = null;
  #lastTriggeredCount = 0;

  constructor(options: RoutineSchedulerOptions) {
    this.#proactive = options.proactive;
    this.#assistant = options.assistant;
    this.#botPlans = options.botPlans;
    this.#botJobs = options.botJobs;
    this.#botKnowledge = options.botKnowledge;
    this.#botAutomations = options.botAutomations;
    this.#intervalMs = Math.max(50, options.intervalMs ?? 30_000);
    this.#nowMs = options.nowMs ?? (() => Date.now());
    this.#onTriggered = options.onTriggered;
  }

  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => {
      void this.tickOnce();
    }, this.#intervalMs);
    // Avoid blocking Node process exit if daemon stops abruptly
    if (typeof this.#timer.unref === "function") {
      this.#timer.unref();
    }
  }

  stop(): void {
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  async tickOnce(nowMs: number = this.#nowMs()): Promise<
    Array<{
      routineId: string;
      workspaceId: string;
      shouldWakeCodingAgent: boolean;
      nextRunAt: string;
    }>
  > {
    if (this.#inFlight) return [];
    this.#inFlight = true;
    try {
      this.#botPlans?.tick(nowMs);
      this.#botJobs?.tick(nowMs);
      void this.#botAutomations?.tick(nowMs).catch(() => {
        /* Retry on the next heartbeat. */
      });
      // Filesystem scans must not delay approval handling or other routine ticks.
      void this.#botKnowledge?.tick(nowMs).catch(() => {
        /* Retry on the next heartbeat. */
      });
      const results = await this.#proactive.evaluateDueRoutines(nowMs);
      this.#tickCount += 1;
      this.#lastTickAt = new Date(nowMs).toISOString();
      this.#lastTriggeredCount = results.length;
      if (results.length > 0 && this.#onTriggered) {
        await this.#onTriggered(results);
      }
      this.#assistant?.tick();
      return results;
    } finally {
      this.#inFlight = false;
    }
  }

  stats(): RoutineSchedulerStats {
    return {
      running: this.#timer !== null,
      intervalMs: this.#intervalMs,
      tickCount: this.#tickCount,
      lastTickAt: this.#lastTickAt,
      lastTriggeredCount: this.#lastTriggeredCount,
    };
  }
}
