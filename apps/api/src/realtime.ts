import { log } from "./observability";
import { RedisClient } from "bun";

export const defaultRedisUrl = "redis://127.0.0.1:6379";
const busChannel = "kipivo:invalidate";
const runnerChannel = "kipivo:runner:signal";
const cloudChannel = "kipivo:cloud:steer";
type CloudSteering = { database: string; botId: string; turnId: string; action?: "stop" };
export type RunnerSignal =
  | { type: "wake" | "revoke"; runnerId: string }
  | { type: "cleanup"; runnerId: string; runId: string }
  | { type: "approval"; runnerId: string; approvalId: string };
export type Topic = `workspace:${string}` | `run:${string}`;
export const workspaceTopic = (id: string): Topic => `workspace:${id}`;
export const runTopic = (id: string): Topic => `run:${id}`;

export class Realtime {
  readonly redis: RedisClient;
  private subscriber?: RedisClient;
  private retry?: ReturnType<typeof setTimeout>;
  private closed = false;
  private readonly listeners = new Map<Topic, Set<(topic: Topic) => void>>();
  private readonly timers = new Map<Topic, ReturnType<typeof setTimeout>>();

  private readonly runnerListeners = new Set<(signal: RunnerSignal) => void>();
  private readonly cloudListeners = new Set<(signal: CloudSteering) => void>();
  private readonly recoveryListeners = new Set<() => void>();

  constructor(private readonly url: string) {
    this.redis = new RedisClient(url);
  }

  async start() {
    const subscriber = new RedisClient(this.url, { autoReconnect: false });
    this.subscriber = subscriber;
    try {
      await subscriber.subscribe([busChannel, runnerChannel, cloudChannel], (message, channel) => {
        if (channel === busChannel) {
          const listeners = this.listeners.get(message as Topic);
          if (listeners) for (const listener of listeners) listener(message as Topic);
          return;
        }
        if (channel === cloudChannel) {
          const [database, botId, turnId, action] = message.split("\n");
          if (database && botId && turnId && (action === undefined || action === "stop"))
            for (const listener of this.cloudListeners)
              listener({ database, botId, turnId, action });
          return;
        }
        const [type, runnerId, subjectId] = message.split(" ");
        if (!runnerId) return;
        const signal: RunnerSignal | undefined =
          type === "wake" || type === "revoke"
            ? { type, runnerId }
            : type === "cleanup" && subjectId
              ? { type, runnerId, runId: subjectId }
              : type === "approval" && subjectId
                ? { type, runnerId, approvalId: subjectId }
                : undefined;
        if (signal) for (const listener of this.runnerListeners) listener(signal);
      });
      subscriber.onclose = () => this.reconnect();
    } catch (error) {
      subscriber.close();
      throw error;
    }
  }

  private reconnect() {
    if (this.closed || this.retry) return;
    // Bun reconnects the transport but does not restore its Redis subscriptions.
    this.retry = setTimeout(() => {
      this.retry = undefined;
      void this.start()
        .then(() => {
          for (const listener of this.recoveryListeners) listener();
        })
        .catch(() => this.reconnect());
    }, 1_000);
  }

  onSubscriptionRecovery(listener: () => void) {
    this.recoveryListeners.add(listener);
    return () => this.recoveryListeners.delete(listener);
  }

  onRunnerSignal(listener: (signal: RunnerSignal) => void) {
    this.runnerListeners.add(listener);
    return () => this.runnerListeners.delete(listener);
  }

  onCloudSteering(listener: (signal: CloudSteering) => void) {
    this.cloudListeners.add(listener);
    return () => this.cloudListeners.delete(listener);
  }

  async signalCloudSteering({ database, botId, turnId, action }: CloudSteering) {
    await this.redis.publish(
      cloudChannel,
      [database, botId, turnId, ...(action ? [action] : [])].join("\n"),
    );
  }

  async signalRunner(signal: RunnerSignal) {
    const { type, runnerId } = signal;
    const subject =
      type === "cleanup" ? signal.runId : type === "approval" ? signal.approvalId : null;
    try {
      await this.redis.publish(
        runnerChannel,
        subject ? `${type} ${runnerId} ${subject}` : `${type} ${runnerId}`,
      );
    } catch {
      log("error", "redis_runner_signal_failed");
    }
  }

  subscribe(topics: readonly Topic[], listener: (topic: Topic) => void) {
    for (const topic of topics) {
      const set = this.listeners.get(topic) ?? new Set();
      set.add(listener);
      this.listeners.set(topic, set);
    }
    return () => {
      for (const topic of topics) {
        const set = this.listeners.get(topic);
        set?.delete(listener);
        if (set?.size === 0) this.listeners.delete(topic);
      }
    };
  }

  private async publish(topic: Topic) {
    try {
      await this.redis.publish(busChannel, topic);
    } catch {
      log("error", "redis_invalidation_failed");
    }
  }

  async changed(workspaceId: string, runId?: string) {
    const pending = runId ? this.timers.get(runTopic(runId)) : undefined;
    if (pending && runId) {
      clearTimeout(pending);
      this.timers.delete(runTopic(runId));
    }
    await Promise.all([
      this.publish(workspaceTopic(workspaceId)),
      ...(runId ? [this.publish(runTopic(runId))] : []),
    ]);
  }

  event(runId: string) {
    const topic = runTopic(runId);
    if (this.timers.has(topic)) return;
    this.timers.set(
      topic,
      setTimeout(() => {
        this.timers.delete(topic);
        void this.publish(topic);
      }, 250),
    );
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
    this.runnerListeners.clear();
    this.recoveryListeners.clear();
    this.subscriber?.close();
    this.redis.close();
  }
}
