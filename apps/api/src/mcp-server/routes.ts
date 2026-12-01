import { isFrozen } from "../auth/frozen";
import { id } from "@kipivo/protocol";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { eq, and } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import { requireWorkspaceAccess } from "../access";
import { authPath, type Auth } from "../auth/auth";
import { mcpResource, mcpScopes } from "../auth/mcp-oauth";
import type { BotServices } from "../bots/bots";
import type { RateLimiter } from "../control-plane/rate-limit";
import { limitResponse } from "../control-plane/rate-limit";
import { projects, runs, tasks } from "@kipivo/db/schema";
import { mcpTools, toolScope } from "./tools";

const toolCall = z.object({
  method: z.literal("tools/call"),
  params: z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() }),
});

export function mountMcp(
  app: Hono,
  auth: Auth,
  services: BotServices,
  origin: string,
  limiter: RateLimiter,
) {
  const resource = mcpResource(origin);
  const discovery = "/.well-known/oauth-protected-resource";
  const serverMetadata = oauthProviderAuthServerMetadata(auth);
  for (const path of [
    "/.well-known/oauth-authorization-server",
    `/.well-known/oauth-authorization-server${authPath}`,
  ])
    app.get(path, (c) => serverMetadata(c.req.raw));
  for (const path of [discovery, discovery + "/mcp"])
    app.get(path, (c) =>
      c.json(
        {
          resource,
          authorization_servers: [origin + authPath],
          bearer_methods_supported: ["header"],
          scopes_supported: mcpScopes,
        },
        200,
        { "Cache-Control": "public, max-age=300", "Access-Control-Allow-Origin": "*" },
      ),
    );

  app.on(
    ["GET", "DELETE"],
    "/mcp",
    () => new Response(null, { status: 405, headers: { Allow: "POST" } }),
  );
  app.post("/mcp", async (c) => {
    const request = c.req.raw;
    const token = /^Bearer ([A-Za-z0-9_.~-]{1,1024})$/i.exec(
      request.headers.get("authorization") ?? "",
    )?.[1];
    const noStore = { "Cache-Control": "no-store" };
    const challenge = `Bearer resource_metadata="${origin}${discovery}/mcp"`;
    if (!token)
      return c.json({ error: "unauthorized" }, 401, { ...noStore, "WWW-Authenticate": challenge });
    if (request.headers.has("origin") && request.headers.get("origin") !== origin)
      return c.json({ error: "invalid_origin" }, 403, noStore);
    const identity = await auth.api.mcpIdentity({ body: { token } }).catch(() => undefined);
    if (!identity)
      return c.json({ error: "invalid_token" }, 401, {
        ...noStore,
        "WWW-Authenticate": `${challenge}, error="invalid_token"`,
      });
    try {
      if (await isFrozen(services.db, identity.userId)) throw new Error("Account is frozen");
      await requireWorkspaceAccess(services.db, identity.userId, identity.workspaceId);
    } catch {
      return c.json({ error: "forbidden" }, 403, noStore);
    }
    const retry = await limiter.check("rpc", identity.userId);
    if (retry) return limitResponse(retry);
    const body = await request
      .clone()
      .json()
      .catch(() => undefined);
    const call = toolCall.safeParse(body);
    if (call.success) {
      const { name, arguments: args } = call.data.params;
      const required = toolScope.get(name as Parameters<typeof toolScope.get>[0]);
      if (required && !identity.scopes.includes(required))
        return c.json({ error: "insufficient_scope" }, 403, {
          ...noStore,
          "WWW-Authenticate": `${challenge}, error="insufficient_scope", scope="${required}"`,
        });
      if (args?.workspaceId !== undefined && args.workspaceId !== identity.workspaceId)
        return c.json({ error: "forbidden" }, 403, noStore);
      const projectId = id.safeParse(args?.projectId);
      const runId = id.safeParse(args?.runId);
      const { db } = services;
      const scope = eq(projects.workspaceId, identity.workspaceId);
      if (projectId.success) {
        const [owned] = await db
          .select({ id: projects.id })
          .from(projects)
          .where(and(scope, eq(projects.id, projectId.data)));
        if (!owned) return c.json({ error: "forbidden" }, 403, noStore);
      }
      if (runId.success) {
        const [owned] = await db
          .select({ id: runs.id })
          .from(runs)
          .innerJoin(tasks, eq(runs.taskId, tasks.id))
          .innerJoin(projects, eq(tasks.projectId, projects.id))
          .where(and(scope, eq(runs.id, runId.data)));
        if (!owned) return c.json({ error: "forbidden" }, 403, noStore);
      }
    }
    const server = mcpTools(services, identity);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      const response = await transport.handleRequest(request, { parsedBody: body });
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      return new Response(response.body, { status: response.status, headers });
    } finally {
      await server.close();
    }
  });

  app.post("/api/mcp-consent", async (c) => {
    if (
      c.req.header("origin") !== origin ||
      !c.req.header("cookie") ||
      c.req.header("authorization")
    )
      return c.json({ error: "forbidden" }, 403);
    const form = await c.req.formData().catch(() => undefined);
    const query = form?.get("oauth_query");
    const choice = form?.get("decision");
    if (
      typeof query !== "string" ||
      query.length > 8_192 ||
      (choice !== "allow" && choice !== "deny")
    )
      return c.json({ error: "invalid_request" }, 400);
    const consent = await auth.api
      .mcpConsentInfo({ headers: c.req.raw.headers, query: { query } })
      .catch(() => undefined);
    if (!consent) return c.json({ error: "invalid_request" }, 400);
    const result = await auth.api
      .oauth2Consent({
        headers: c.req.raw.headers,
        body: { accept: choice === "allow", oauth_query: query },
      })
      .catch(() => undefined);
    if (!result?.url) return c.json({ error: "invalid_request" }, 400);
    return c.redirect(result.url, 303);
  });
}
