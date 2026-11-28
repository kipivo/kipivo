import { id } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { ownedRun, ownedWorkspace } from "./access";
import type { Db } from "./db";
import type { Realtime, Topic } from "./realtime";

export async function authorizedTopics(db: Db, userId: string, url: URL) {
  const topics = [...new Set(url.searchParams.getAll("topic"))];
  if (topics.length === 0 || topics.length > 32) throw new ORPCError("BAD_REQUEST");
  return Promise.all(
    topics.map(async (topic): Promise<Topic> => {
      const [kind, value, ...extra] = topic.split(":");
      if (extra.length || !id.safeParse(value).success || !value)
        throw new ORPCError("BAD_REQUEST");
      if (kind === "workspace") await ownedWorkspace(db, userId, value);
      else if (kind === "run") await ownedRun(db, userId, value);
      else throw new ORPCError("BAD_REQUEST");
      return `${kind}:${value}`;
    }),
  );
}

export function sseStream(realtime: Realtime, topics: readonly Topic[], signal: AbortSignal) {
  const encoder = new TextEncoder();
  let cleanup = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const close = () => {
        cleanup();
        controller.close();
      };
      const send = (value: string) => {
        if ((controller.desiredSize ?? 0) < -32) {
          close();
          return;
        }
        controller.enqueue(encoder.encode(value));
      };
      const unsubscribe = realtime.subscribe(topics, (topic) =>
        send(`event: invalidate\ndata: ${topic}\n\n`),
      );
      const timer = setInterval(() => send(": heartbeat\n\n"), 15_000);
      cleanup = () => {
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
