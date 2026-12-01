import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Auth } from "../auth/auth";
import type { Db } from "@kipivo/db/factory";
import { user } from "@kipivo/db/schema";
import type { Realtime } from "../realtime";
import { authenticateUser } from "../rpc";
import type { RunnerGateway } from "../runners/runner-gateway";
import { applyOpsAction, opsAction } from "./actions";
import { listOpsAudit, lookupAccounts, opsOverview } from "./queries";

export type OpsOptions = { emails: string[]; singleCreditCap?: number; monthlyCreditCap?: number };

export function mountOps(
  app: Hono,
  db: Db,
  auth: Auth,
  realtime: Realtime,
  gateway: RunnerGateway,
  origin: string,
  options: OpsOptions | undefined,
  hourlyLimits: () => { route: string; limited: number }[],
) {
  const allowlist = new Set(
    options?.emails.map((email) => email.trim().toLowerCase()).filter(Boolean),
  );
  const caps = {
    single: options?.singleCreditCap ?? 1_000_000_000,
    monthly: options?.monthlyCreditCap ?? 10_000_000_000,
  };
  async function operator(headers: Headers) {
    if (!allowlist.size) throw new ORPCError("FORBIDDEN");
    const userId = await authenticateUser(auth, headers).catch(() => null);
    if (!userId) throw new ORPCError("FORBIDDEN");
    const [actor] = await db
      .select({ id: user.id, email: user.email, verified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId));
    if (!actor?.verified || !allowlist.has(actor.email.toLowerCase()))
      throw new ORPCError("FORBIDDEN");
    return actor;
  }

  app.use("/api/ops/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await operator(c.req.raw.headers);
    await next();
  });
  app.get("/api/ops/access", (c) => c.json({ allowed: true }));
  app.get("/api/ops/accounts", async (c) => {
    const result = z.string().trim().min(1).max(254).safeParse(c.req.query("search"));
    if (!result.success) throw new ORPCError("BAD_REQUEST");
    return c.json(await lookupAccounts(db, gateway, result.data));
  });
  app.get("/api/ops/overview", async (c) => c.json(await opsOverview(db, gateway, hourlyLimits())));
  app.get("/api/ops/audit", async (c) => {
    const result = z
      .object({
        actor: z.string().trim().max(254).optional(),
        target: z.uuid().optional(),
        from: z.iso.datetime().optional(),
        to: z.iso.datetime().optional(),
      })
      .safeParse(c.req.query());
    if (!result.success) throw new ORPCError("BAD_REQUEST");
    const { actor, target, from, to } = result.data;
    return c.json(
      await listOpsAudit(db, {
        actor,
        target,
        from: from ? new Date(from) : undefined,
        to: to ? new Date(to) : undefined,
      }),
    );
  });
  app.post("/api/ops/actions", async (c) => {
    if (c.req.header("origin") !== origin) throw new ORPCError("FORBIDDEN");
    const actor = await operator(c.req.raw.headers);
    const action = opsAction.safeParse(await c.req.json().catch(() => null));
    if (!action.success) throw new ORPCError("BAD_REQUEST");
    return c.json(await applyOpsAction(db, realtime, gateway, actor, action.data, caps));
  });
}
