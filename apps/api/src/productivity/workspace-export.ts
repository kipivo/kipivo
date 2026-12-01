import { createHash, randomBytes } from "node:crypto";
import { id } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { Hono } from "hono";
import { html } from "hono/html";
import { z } from "zod";
import { requireWorkspaceAccess, workspaceIdsWithAccess } from "../access";
import type { Auth } from "../auth/auth";
import { limitResponse, type RateLimiter } from "../control-plane/rate-limit";
import type { Db } from "@kipivo/db/factory";
import { workspaceExportGrants, workspaces } from "@kipivo/db/schema";
import { authenticateUser } from "../rpc/implementers";
import { workspaceArchive } from "./archive";
import {
  backupApprove,
  backupApproved,
  backupCode,
  backupDisclosure,
  backupTitle,
} from "@kipivo/i18n/messages";

const requestSchema = z.strictObject({ workspaceId: id });
const redeemSchema = z.strictObject({ secret: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-F0-9]{12}$/);
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const prefix = "/api/workspace-exports";
const grantLifetimeMs = 5 * 60_000;
const sensitive = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const language = (request: Request): "zh" | "en" =>
  /^zh\b/i.test(request.headers.get("accept-language") ?? "") ? "zh" : "en";

function validId(value: string | undefined) {
  const result = id.safeParse(value);
  if (!result.success) throw new ORPCError("NOT_FOUND");
  return result.data;
}

export function mountWorkspaceExports(
  app: Hono,
  db: Db,
  auth: Auth,
  origin: string,
  limiter: RateLimiter,
) {
  app.get("/api/workspaces/:workspaceId/export", async (c) => {
    const userId = await authenticateUser(auth, c.req.raw.headers);
    const workspace = await requireWorkspaceAccess(
      db,
      userId,
      validId(c.req.param("workspaceId")),
      "owner",
    );
    const retry = await limiter.check("files", userId);
    return retry ? limitResponse(retry) : workspaceArchive(db, workspace, language(c.req.raw));
  });

  app.use(prefix + "/*", async (c, next) => {
    for (const [name, value] of Object.entries(sensitive)) c.header(name, value);
    c.header(
      "Content-Security-Policy",
      "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    if (c.req.method === "POST" && c.req.header("origin") && c.req.header("origin") !== origin)
      throw new ORPCError("FORBIDDEN");
    return next();
  });

  app.post(prefix + "/request", async (c) => {
    const retry = await limiter.check(
      "auth",
      "export-request:" + (c.req.header("x-kipivo-client-ip") ?? "unknown"),
    );
    if (retry) return limitResponse(retry);
    const parsed = requestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) throw new ORPCError("BAD_REQUEST");
    const [workspace] = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, parsed.data.workspaceId));
    if (!workspace) throw new ORPCError("NOT_FOUND");
    const requestId = Bun.randomUUIDv7();
    const secret = randomBytes(32).toString("base64url");
    const confirmationCode = randomBytes(6).toString("hex").toUpperCase();
    await db.transaction(async (tx) => {
      await tx.delete(workspaceExportGrants).where(lt(workspaceExportGrants.expiresAt, new Date()));
      await tx.insert(workspaceExportGrants).values({
        id: requestId,
        workspaceId: workspace.id,
        secretHash: digest(secret),
        confirmationHash: digest(confirmationCode),
        expiresAt: new Date(Date.now() + grantLifetimeMs),
      });
    });
    return c.json(
      {
        requestId,
        secret,
        confirmationCode,
        verificationUrl: origin + prefix + "/" + requestId + "/approve",
        expiresIn: grantLifetimeMs / 1000,
      },
      201,
      sensitive,
    );
  });

  app.get(prefix + "/:requestId/approve", async (c) => {
    const requestId = validId(c.req.param("requestId"));
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    const locale = language(c.req.raw);
    if (!session) return c.redirect("/sign-in?backup=" + requestId, 303);
    const [request] = await db
      .select({ name: workspaces.name })
      .from(workspaceExportGrants)
      .innerJoin(workspaces, eq(workspaces.id, workspaceExportGrants.workspaceId))
      .where(
        and(
          eq(workspaceExportGrants.id, requestId),
          inArray(workspaces.id, workspaceIdsWithAccess(db, session.user.id, "owner")),
          isNull(workspaceExportGrants.approvedBy),
          gt(workspaceExportGrants.expiresAt, new Date()),
        ),
      );
    if (!request) throw new ORPCError("NOT_FOUND");
    return c.html(
      html`<!doctype html>
        <html lang="${locale}">
          <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width,initial-scale=1" />
            <title>${backupTitle({}, { locale })}</title>
          </head>
          <body>
            <main>
              <h1>${backupTitle({}, { locale })}</h1>
              <p>${request.name}</p>
              <p>${backupDisclosure({}, { locale })}</p>
              <form method="post">
                <label
                  >${backupCode({}, { locale })}
                  <input name="code" required minlength="12" maxlength="12" autocomplete="off"
                /></label>
                <button type="submit">${backupApprove({}, { locale })}</button>
              </form>
            </main>
          </body>
        </html>`,
    );
  });

  app.post(prefix + "/:requestId/approve", async (c) => {
    if (c.req.header("origin") !== origin || !c.req.header("cookie"))
      throw new ORPCError("FORBIDDEN");
    const userId = await authenticateUser(auth, new Headers({ cookie: c.req.header("cookie")! }));
    const retry = await limiter.check("auth", "export-approve:" + userId);
    if (retry) return limitResponse(retry);
    const requestId = validId(c.req.param("requestId"));
    const code = codeSchema.safeParse((await c.req.parseBody()).code);
    if (!code.success) throw new ORPCError("BAD_REQUEST");
    const owned = workspaceIdsWithAccess(db, userId, "owner");
    const [updated] = await db
      .update(workspaceExportGrants)
      .set({ approvedBy: userId })
      .where(
        and(
          eq(workspaceExportGrants.id, requestId),
          inArray(workspaceExportGrants.workspaceId, owned),
          eq(workspaceExportGrants.confirmationHash, digest(code.data)),
          isNull(workspaceExportGrants.approvedBy),
          gt(workspaceExportGrants.expiresAt, new Date()),
        ),
      )
      .returning({ id: workspaceExportGrants.id });
    if (!updated) throw new ORPCError("NOT_FOUND");
    return c.text(backupApproved({}, { locale: language(c.req.raw) }));
  });

  app.post(prefix + "/:requestId/redeem", async (c) => {
    const requestId = validId(c.req.param("requestId"));
    const parsed = redeemSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success) throw new ORPCError("BAD_REQUEST");
    const eligible = and(
      eq(workspaceExportGrants.id, requestId),
      eq(workspaceExportGrants.secretHash, digest(parsed.data.secret)),
      gt(workspaceExportGrants.expiresAt, new Date()),
    );
    const result = await db.transaction(async (tx) => {
      const [request] = await tx.select().from(workspaceExportGrants).where(eligible).for("update");
      if (!request) return "missing";
      if (!request.approvedBy) return "pending";
      const workspace = await requireWorkspaceAccess(
        tx,
        request.approvedBy,
        request.workspaceId,
        "owner",
        true,
      );
      await tx.delete(workspaceExportGrants).where(eq(workspaceExportGrants.id, requestId));
      return workspace;
    });
    if (result === "missing") throw new ORPCError("NOT_FOUND");
    if (result === "pending") return c.json({ status: "pending" }, 202, sensitive);
    return workspaceArchive(db, result, language(c.req.raw));
  });
}
