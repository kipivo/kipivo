import type { ProactiveOrchestrator, RoutineTriggerResult } from "../assistant/proactive.js";

export type RoutineSchedulerStep =
  | "botPlans"
  | "botJobs"
  | "botAutomations"
  | "botKnowledge"
  | "proactive"
  | "onTriggered"
  | "assistant";

export interface RoutineSchedulerStats {
  running: boolean;
  stopped: boolean;
  inFlight: boolean;
  intervalMs: number;
  tickCount: number;
  errorCount: number;
  lastTickAt: string | null;
  lastTriggeredCount: number;
}

interface BackgroundService {
  tick(nowMs: number, signal: AbortSignal): Promise<void>;
}

export interface RoutineSchedulerOptions {
  proactive: Pick<ProactiveOrchestrator, "evaluateDueRoutines">;
  assistant?: { tick(): void };
  botPlans?: { tick(nowMs: number): void };
  botJobs?: { tick(nowMs: number): void };
  botKnowledge?: BackgroundService;
  botAutomations?: BackgroundService;
  intervalMs?: number;
  nowMs?: () => number;
  /** Optional observer for committed occurrences. Inbox delivery happens in SQLite. */
  onTriggered?: (results: RoutineTriggerResult[]) => void | Promise<void>;
  onError?: (step: RoutineSchedulerStep, error: unknown) => void;
}

/**
 * Single unified background heartbeat scheduler for Daemon subsystems.
 * Drives proactive routines, assistant reminders, bot plans/jobs, and
 * single-flight background lanes (automations, knowledge scans) with strict
 * stop/drain isolation so no callbacks run after shutdown begins.
 */
export class RoutineScheduler {
  readonly #botKnowledge?: RoutineSchedulerOptions["botKnowledge"];
  readonly #botAutomations?: RoutineSchedulerOptions["botAutomations"];
  readonly #botJobs?: RoutineSchedulerOptions["botJobs"];
  readonly #assistant?: RoutineSchedulerOptions["assistant"];
  readonly #botPlans?: RoutineSchedulerOptions["botPlans"];
  readonly #proactive: RoutineSchedulerOptions["proactive"];
  readonly #intervalMs: number;
  readonly #nowMs: () => number;
  readonly #onTriggered?: RoutineSchedulerOptions["onTriggered"];
  readonly #onError?: RoutineSchedulerOptions["onError"];

  #timer: ReturnType<typeof setInterval> | null = null;
  #generation = new AbortController();
  #tickDone: Promise<void> | null = null;
  readonly #lanes = new Map<"botAutomations" | "botKnowledge", Promise<void>>();
  #stopPromise: Promise<void> | null = null;
  #tickCount = 0;
  #errorCount = 0;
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
    this.#onError = options.onError;
  }

  start(): void {
    if (this.#timer || this.#stopPromise) return;
    if (this.#generation.signal.aborted) this.#generation = new AbortController();
    this.#timer = setInterval(() => {
      void this.tickOnce();
    }, this.#intervalMs);
    // Avoid blocking Node process exit if daemon stops abruptly.
    if (typeof this.#timer.unref === "function") {
      this.#timer.unref();
    }
  }

  stop(): Promise<void> {
    this.#generation.abort();
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#stopPromise) return this.#stopPromise;

    const pending = [...this.#lanes.values()];
    if (this.#tickDone) pending.push(this.#tickDone);

    if (pending.length === 0) {
      return Promise.resolve();
    }

    const drain: Promise<void> = Promise.allSettled(pending)
      .then(() => undefined)
      .finally(() => {
        if (this.#stopPromise === drain) {
          this.#stopPromise = null;
        }
      });
    this.#stopPromise = drain;
    return drain;
  }

  async tickOnce(nowMs: number = this.#nowMs()): Promise<RoutineTriggerResult[]> {
    const { signal } = this.#generation;
    if (signal.aborted || this.#tickDone) return [];

    // A synchronous hook can request shutdown before the first await.
    const done = Promise.withResolvers<void>();
    this.#tickDone = done.promise;
    try {
      this.#runSyncStep("botPlans", () => this.#botPlans?.tick(nowMs));
      if (signal.aborted) return [];
      this.#runSyncStep("botJobs", () => this.#botJobs?.tick(nowMs));
      if (signal.aborted) return [];

      // Filesystem scans and external automation probes run in independent
      // single-flight lanes so slow I/O never stalls approvals or routine ticks,
      // while still being tracked and drained on stop().
      this.#launchLane("botAutomations", this.#botAutomations, { nowMs, signal });
      this.#launchLane("botKnowledge", this.#botKnowledge, { nowMs, signal });

      let results: RoutineTriggerResult[] = [];
      try {
        results = await this.#proactive.evaluateDueRoutines(nowMs, {
          signal,
          onError: (error) => this.#reportError("proactive", error),
        });
      } catch (error) {
        this.#reportError("proactive", error);
      }

      if (signal.aborted) return [];

      this.#tickCount += 1;
      this.#lastTickAt = new Date(nowMs).toISOString();
      this.#lastTriggeredCount = results.length;

      if (results.length > 0 && this.#onTriggered && !signal.aborted) {
        try {
          await this.#onTriggered(results);
        } catch (error) {
          this.#reportError("onTriggered", error);
        }
      }

      if (signal.aborted) return [];

      this.#runSyncStep("assistant", () => this.#assistant?.tick());
      return results;
    } finally {
      this.#tickDone = null;
      done.resolve();
    }
  }

  stats(): RoutineSchedulerStats {
    return {
      running: this.#timer !== null,
      stopped: this.#generation.signal.aborted,
      inFlight: Boolean(this.#tickDone || this.#lanes.size),
      intervalMs: this.#intervalMs,
      tickCount: this.#tickCount,
      errorCount: this.#errorCount,
      lastTickAt: this.#lastTickAt,
      lastTriggeredCount: this.#lastTriggeredCount,
    };
  }

  #launchLane(
    step: "botAutomations" | "botKnowledge",
    service: BackgroundService | undefined,
    { nowMs, signal }: { nowMs: number; signal: AbortSignal },
  ): void {
    if (!service || this.#lanes.has(step)) return;
    const task = Promise.resolve()
      .then(() => {
        if (!signal.aborted) return service.tick(nowMs, signal);
      })
      .catch((error) => this.#reportError(step, error))
      .finally(() => this.#lanes.delete(step));
    this.#lanes.set(step, task);
  }

  #runSyncStep(step: RoutineSchedulerStep, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      this.#reportError(step, error);
    }
  }

  #reportError(step: RoutineSchedulerStep, error: unknown): void {
    this.#errorCount += 1;
    try {
      this.#onError?.(step, error);
    } catch {
      /* Never let error reporting break scheduler recovery. */
    }
  }
}
