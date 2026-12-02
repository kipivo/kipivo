import { isTerminal, type RpcOutput } from "@kipivo/protocol";

export type ActivityRun = RpcOutput["runs"]["get"];
export type Binding = { accountId: string; workspaceId: string; runId: string; activityId: string };
export type ActivityContent = { status: string; synced: string; started: number };
type Instance = {
  getId(): string;
  update(content: ActivityContent): Promise<void>;
  end(policy: "immediate"): Promise<void>;
};
type Factory = {
  getInstances(): Instance[];
  start(content: ActivityContent, url: string): Instance;
};

export function createRunActivity(
  getFactory: () => Promise<Factory>,
  save: (binding: Binding | null) => void,
) {
  let current: Binding | null = null;
  let tail = Promise.resolve();
  const listeners = new Set<() => void>();

  // Serialize native operations, including logout while a start/update is pending.
  function enqueue(action: (factory: Factory) => Promise<void>) {
    const next = tail.then(async () => action(await getFactory()));
    tail = next.catch(() => {});
    return next;
  }
  function set(binding: Binding | null) {
    save(binding);
    current = binding;
    listeners.forEach((listener) => listener());
  }
  async function clear(factory: Factory) {
    await Promise.all(factory.getInstances().map((instance) => instance.end("immediate")));
    set(null);
  }
  return {
    snapshot: () => current,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    restore(load: () => Binding | null) {
      return enqueue(async (factory) => {
        const saved = load();
        const instances = factory.getInstances();
        await Promise.all(
          instances
            .filter((item) => item.getId() !== saved?.activityId)
            .map((item) => item.end("immediate")),
        );
        set(instances.some((item) => item.getId() === saved?.activityId) ? saved : null);
      });
    },
    start(accountId: string, workspaceId: string, run: ActivityRun, content: ActivityContent) {
      return enqueue(async (factory) => {
        if (isTerminal(run.status)) return;
        if (
          current?.runId === run.id &&
          current.accountId === accountId &&
          factory.getInstances().some((item) => item.getId() === current?.activityId)
        )
          return;
        await clear(factory);
        const url = `kipivo-mobile:///runs/${run.id}?taskId=${run.taskId}&workspaceId=${workspaceId}`;
        const activity = factory.start(content, url);
        try {
          set({ accountId, workspaceId, runId: run.id, activityId: activity.getId() });
        } catch (error) {
          await activity.end("immediate");
          throw error;
        }
      });
    },
    sync(binding: Binding, content: ActivityContent | null) {
      return enqueue(async (factory) => {
        if (current?.activityId !== binding.activityId) return;
        const activity = factory.getInstances().find((item) => item.getId() === binding.activityId);
        if (activity && content) return activity.update(content);
        await activity?.end("immediate");
        set(null);
      });
    },
    end: () => enqueue(clear),
  };
}
