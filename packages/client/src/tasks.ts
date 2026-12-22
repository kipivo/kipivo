import {
  maxPrompt,
  maxTitle,
  responseSchema,
  type Action,
  type Detail,
  type Reason,
  type Response,
  type Task,
} from "@kipivo/protocol/tasks";

export { maxPrompt, maxTitle };
export type { Action, Detail, Reason, Response, Task };
export type TaskList = { cursor: string; tasks: Task[] };

export class TaskError extends Error {
  readonly reason: Reason | "offline";
  constructor(reason: Reason | "offline") {
    super(reason);
    this.reason = reason;
  }
}

// A new service instance or an expired cursor always supplies a replacement snapshot.
export function mergeTasks(previous: TaskList | undefined, response: Response): TaskList {
  if (response.type === "snapshot") return { cursor: response.cursor, tasks: response.tasks };
  if (!previous || response.type !== "changes") throw new TaskError("invalid");
  if (!response.changes.length && response.cursor === previous.cursor) return previous;
  const items = new Map(previous.tasks.map((task) => [task.id, task]));
  for (const change of response.changes) {
    if (change.task) items.set(change.id, change.task);
    else items.delete(change.id);
  }
  return {
    cursor: response.cursor,
    tasks: [...items.values()].sort((a, b) => b.createdAt - a.createdAt),
  };
}

export function taskClient(exchange: (action: Action) => Promise<unknown>) {
  async function request(action: Action) {
    const decoded = responseSchema.safeParse(await exchange(action));
    if (!decoded.success) throw new TaskError("unavailable");
    const result = decoded.data;
    if (result.type === "error") throw new TaskError(result.reason);
    if (result.type === "offline") throw new TaskError("offline");
    return result;
  }
  return {
    async sync(previous?: TaskList) {
      return mergeTasks(
        previous,
        await request({ type: "sync", cursor: previous?.cursor ?? null }),
      );
    },
    async get(id: string): Promise<Detail> {
      const result = await request({ type: "get", id });
      if (result.type !== "detail" || result.task.id !== id) throw new TaskError("invalid");
      return result;
    },
    async change(action: Exclude<Action, { type: "sync" | "get" }>) {
      const result = await request(action);
      if (result.type !== "ok") throw new TaskError("invalid");
    },
  };
}
