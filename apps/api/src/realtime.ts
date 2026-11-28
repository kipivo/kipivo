import { RedisClient } from "bun";

export const defaultRedisUrl = "redis://127.0.0.1:6379";
const busChannel = "kipivo:invalidate";
export type Topic = `workspace:${string}` | `run:${string}`;
export const workspaceTopic = (id: string): Topic => `workspace:${id}`;
export const runTopic = (id: string): Topic => `run:${id}`;

export class Realtime {
  readonly redis: RedisClient;
  private readonly subscriber: RedisClient;
  private readonly listeners = new Map<Topic, Set<(topic: Topic) => void>>();
  private readonly timers = new Map<Topic, ReturnType<typeof setTimeout>>();

  constructor(url: string) {
    this.redis = new RedisClient(url);
    this.subscriber = new RedisClient(url);
  }

  async start() {
    await this.subscriber.subscribe(busChannel, (message) => {
      const listeners = this.listeners.get(message as Topic);
      if (listeners) for (const listener of listeners) listener(message as Topic);
    });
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
    } catch (error) {
      console.error("Redis invalidation failed", error);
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
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
    this.subscriber.close();
    this.redis.close();
  }
}
