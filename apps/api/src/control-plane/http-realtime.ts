import type { Hono } from "hono";
import { getRpcOperation } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { sessionStillActive } from "../auth/sessions";
import type { Realtime } from "../realtime";
import { authenticateSession } from "../rpc";
import { authorizedTopics, authorizeTopic, sseStream } from "../sse";
import type { ServerOptions } from "./options";
import { limitResponse } from "./rate-limit";
import type { ControlPlaneServices } from "./services";

export function mountRpcRoutes(
  app: Hono,
  { auth, limiter, rpc }: Pick<ControlPlaneServices, "auth" | "limiter" | "rpc">,
) {
  app.all("/rpc/*", async (c) => {
    const operation = c.req.path.slice(5).replace(/^\/+|\/+$/g, "");
    const policy = getRpcOperation(operation);
    const rateLimited =
      !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && (policy?.rateLimit ?? true);
    const session =
      rateLimited && policy?.actor !== "runner"
        ? await authenticateSession(auth, c.req.raw.headers)
        : undefined;
    if (session) {
      const retry = await limiter.check("rpc", session.user.id);
      if (retry) return limitResponse(retry);
      if (policy?.kind === "sensitive") {
        const authRetry = await limiter.check(
          "auth",
          c.req.header("x-kipivo-client-ip") ?? "unknown",
        );
        if (authRetry) return limitResponse(authRetry);
      }
    }
    const result = await rpc.handle(c.req.raw, {
      prefix: "/rpc",
      context: { headers: c.req.raw.headers, session },
    });
    if (!result.matched) return c.notFound();
    const headers = new Headers(result.response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(result.response.body, { status: result.response.status, headers });
  });
}

export function mountSseRoutes(
  app: Hono,
  { db }: Pick<ServerOptions, "db">,
  { auth, metrics }: Pick<ControlPlaneServices, "auth" | "metrics">,
  realtime: Realtime,
) {
  app.get("/sse", async (c) => {
    const { user, session } = await authenticateSession(auth, c.req.raw.headers);
    const topics = await authorizedTopics(db, user.id, new URL(c.req.url));
    return sseStream(
      realtime,
      topics,
      c.req.raw.signal,
      async (topic) => {
        if (!(await sessionStillActive(db, user.id, session.id)))
          throw new ORPCError("UNAUTHORIZED");
        await authorizeTopic(db, user.id, topic);
      },
      metrics.openSse(),
    );
  });
}
