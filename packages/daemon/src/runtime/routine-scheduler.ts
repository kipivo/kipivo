import type { ProactiveOrchestrator } from "../assistant/proactive.js";

export type RoutineSchedulerStep =
  | "botPlans"
  | "botJobs"
  | "botAutomations"
  | "botKnowledge"
  | "proactive"
  | "onTriggered"
  | "assistant";

export interface RoutineTriggerResult {
  routineId: string;
  workspaceId: string;
  shouldWakeCodingAgent: boolean;
  nextRunAt: string;
}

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

export interface RoutineSchedulerOptions {
  proactive: Pick<ProactiveOrchestrator, "evaluateDueRoutines">;
  assistant?: { tick(): void };
  botPlans?: { tick(nowMs: number): void };
  botJobs?: { tick(nowMs: number): void };
  botKnowledge?: { tick(nowMs: number): Promise<void> };
  botAutomations?: { tick(nowMs: number): Promise<void> };
  intervalMs?: number;
  nowMs?: () => number;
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
  #stopped = false;
  #generation = 0;
  #inFlightPromise: Promise<RoutineTriggerResult[]> | null = null;
  #automationsInFlight: Promise<void> | null = null;
  #knowledgeInFlight: Promise<void> | null = null;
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
    this.#stopped = false;
    this.#generation += 1;
    this.#timer = setInterval(() => {
      void this.tickOnce();
    }, this.#intervalMs);
    // Avoid blocking Node process exit if daemon stops abruptly.
    if (typeof this.#timer.unref === "function") {
      this.#timer.unref();
    }
  }

  stop(): Promise<void> {
    this.#stopped = true;
    this.#generation += 1;
    if (this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    if (this.#stopPromise) return this.#stopPromise;

    const pending: Array<Promise<unknown>> = [];
    if (this.#inFlightPromise) pending.push(this.#inFlightPromise);
    if (this.#automationsInFlight) pending.push(this.#automationsInFlight);
    if (this.#knowledgeInFlight) pending.push(this.#knowledgeInFlight);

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
    if (this.#stopped || this.#inFlightPromise) return [];
    const generation = this.#generation;
    const isActive = () => !this.#stopped && this.#generation === generation;

    const run = (async (): Promise<RoutineTriggerResult[]> => {
      if (!isActive()) return [];
      this.#runSyncStep("botPlans", () => this.#botPlans?.tick(nowMs));
      if (!isActive()) return [];
      this.#runSyncStep("botJobs", () => this.#botJobs?.tick(nowMs));
      if (!isActive()) return [];

      // Filesystem scans and external automation probes run in independent
      // single-flight lanes so slow I/O never stalls approvals or routine ticks,
      // while still being tracked and drained on stop().
      this.#launchAutomationsLane(nowMs);
      this.#launchKnowledgeLane(nowMs);

      let results: RoutineTriggerResult[] = [];
      try {
        results = await this.#proactive.evaluateDueRoutines(nowMs);
      } catch (error) {
        this.#reportError("proactive", error);
      }

      if (!isActive()) return [];

      this.#tickCount += 1;
      this.#lastTickAt = new Date(nowMs).toISOString();
      this.#lastTriggeredCount = results.length;

      if (results.length > 0 && this.#onTriggered && isActive()) {
        try {
          await this.#onTriggered(results);
        } catch (error) {
          this.#reportError("onTriggered", error);
        }
      }

      if (!isActive()) return [];

      this.#runSyncStep("assistant", () => this.#assistant?.tick());
      return results;
    })();

    this.#inFlightPromise = run;
    try {
      return await run;
    } finally {
      if (this.#inFlightPromise === run) {
        this.#inFlightPromise = null;
      }
    }
  }

  stats(): RoutineSchedulerStats {
    return {
      running: this.#timer !== null,
      stopped: this.#stopped,
      inFlight: Boolean(
        this.#inFlightPromise || this.#automationsInFlight || this.#knowledgeInFlight,
      ),
      intervalMs: this.#intervalMs,
      tickCount: this.#tickCount,
      errorCount: this.#errorCount,
      lastTickAt: this.#lastTickAt,
      lastTriggeredCount: this.#lastTriggeredCount,
    };
  }

  #launchAutomationsLane(nowMs: number): void {
    const botAutomations = this.#botAutomations;
    if (!botAutomations || this.#stopped || this.#automationsInFlight) return;
    const task = Promise.resolve()
      .then(() => botAutomations.tick(nowMs))
      .catch((error) => {
        this.#reportError("botAutomations", error);
      })
      .finally(() => {
        if (this.#automationsInFlight === task) {
          this.#automationsInFlight = null;
        }
      });
    this.#automationsInFlight = task;
  }

  #launchKnowledgeLane(nowMs: number): void {
    const botKnowledge = this.#botKnowledge;
    if (!botKnowledge || this.#stopped || this.#knowledgeInFlight) return;
    const task = Promise.resolve()
      .then(() => botKnowledge.tick(nowMs))
      .catch((error) => {
        this.#reportError("botKnowledge", error);
      })
      .finally(() => {
        if (this.#knowledgeInFlight === task) {
          this.#knowledgeInFlight = null;
        }
      });
    this.#knowledgeInFlight = task;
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
