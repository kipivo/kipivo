import type { Response, Task } from "@kipivo/protocol/tasks";
import type { TaskStore } from "./ports/tasks.js";

type Change = { id: string; task: Task | null };
const capacity = 256;

// Cursors and histories are independent across accounts. A delete also evicts
// old metadata from the replay buffer, forcing a fresh snapshot for slow readers.
export function feed(epoch: string, store: TaskStore) {
  const feeds = new Map<string, { revision: number; events: Change[] }>();
  function state(owner: string) {
    let entry = feeds.get(owner);
    if (!entry) {
      entry = { revision: 0, events: [] };
      feeds.set(owner, entry);
    }
    return entry;
  }
  return {
    publish(owner: string, change: Change) {
      const { events } = state(owner);
      state(owner).revision++;
      if (change.task === null) events.length = 0;
      events.push(change);
      if (events.length > capacity) events.shift();
    },
    sync(owner: string, after: string | null): Response {
      const { revision, events } = state(owner);
      const cursor = epoch + ":" + revision;
      if (after?.startsWith(epoch + ":")) {
        const count = revision - Number(after.slice(epoch.length + 1));
        if (count >= 0 && count <= events.length)
          return { type: "changes", cursor, changes: events.slice(events.length - count) };
      }
      return { type: "snapshot", cursor, tasks: store.list(owner) };
    },
  };
}
