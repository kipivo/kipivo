import { id } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { ownedRun, requireWorkspaceAccess } from "./access";
import type { Db } from "@kipivo/db/factory";
import type { Realtime, Topic } from "./realtime";

export async function authorizedTopics(db: Db, userId: string, url: URL) {
  const topics = [...new Set(url.searchParams.getAll("topic"))];
  if (topics.length === 0 || topics.length > 32) throw new ORPCError("BAD_REQUEST");
  return Promise.all(
    topics.map(async (topic): Promise<Topic> => {
      const [kind, value, ...extra] = topic.split(":");
      if (extra.length || !id.safeParse(value).success || !value)
        throw new ORPCError("BAD_REQUEST");
      if (kind !== "workspace" && kind !== "run") throw new ORPCError("BAD_REQUEST");
      const valid = `${kind}:${value}` as const;
      await authorizeTopic(db, userId, valid);
      return valid;
    }),
  );
}

export async function authorizeTopic(db: Db, userId: string, topic: Topic) {
  const [kind, value] = topic.split(":") as ["workspace" | "run", string];
  if (kind === "workspace") await requireWorkspaceAccess(db, userId, value);
  else await ownedRun(db, userId, value);
}

export function sseStream(
  realtime: Realtime,
  topics: readonly Topic[],
  signal: AbortSignal,
  authorize: (topic: Topic) => Promise<unknown>,
  onClose?: () => void,
) {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        if (closed) return;
        cleanup();
        controller.close();
      };
      const send = (value: string) => {
        if (closed) return;
        if ((controller.desiredSize ?? 0) < -32) {
          close();
          return;
        }
        controller.enqueue(encoder.encode(value));
      };
      const checking = new Set<Topic>();
      const unsubscribe = realtime.subscribe(topics, (topic) => {
        if (checking.has(topic) || closed) return;
        checking.add(topic);
        void authorize(topic)
          .then(() => send(`event: invalidate\ndata: ${topic}\n\n`), close)
          .finally(() => checking.delete(topic));
      });
      const timer = setInterval(() => send(": heartbeat\n\n"), 15_000);
      cleanup = () => {
        if (closed) return;
        closed = true;
        onClose?.();
        unsubscribe();
        clearInterval(timer);
        signal.removeEventListener("abort", close);
      };
      signal.addEventListener("abort", close, { once: true });
      if (signal.aborted) {
        close();
        return;
      }
      send(": connected\n\n");
    },
    cancel() {
      cleanup();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
