import { terminalApprovalRequest, terminalClose, id } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Db, Tx } from "@kipivo/db/factory";
import { approvals, bindings, projects, runners } from "@kipivo/db/schema";
import type { NotifyApproval } from "../push";
import type { Realtime } from "../realtime";
import { lockRunner, tokenActive } from "./runner-messages";
import { authenticateRunner } from "./runner-tokens";

const route = "/api/runner/terminal-hooks";
const deadlineLimit = 30_000;
const changeAway = z.strictObject({ enabled: z.boolean() });

export function mountTerminalHooks(app: Hono, db: Db, realtime: Realtime, notify: NotifyApproval) {
  async function transaction<T>(
    headers: Headers,
    execute: (tx: Tx, runner: typeof runners.$inferSelect) => Promise<T>,
  ) {
    return db.transaction(async (tx) => {
      const identity = await authenticateRunner(tx, headers);
      const runner = await lockRunner(tx, identity.id);
      if (!runner || runner.kind !== "local" || !(await tokenActive(tx, runner.id)))
        throw new ORPCError("UNAUTHORIZED");
      return { workspaceId: runner.workspaceId, value: await execute(tx, runner) };
    });
  }

  app.use(route, async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use(`${route}/*`, async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });

  app.post(`${route}/away`, async (c) => {
    const parsed = changeAway.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new ORPCError("BAD_REQUEST");
    const { workspaceId } = await transaction(c.req.raw.headers, async (tx, runner) => {
      await tx.update(runners).set({ away: parsed.data.enabled }).where(eq(runners.id, runner.id));
      if (!parsed.data.enabled) {
        await tx
          .update(approvals)
          .set({ status: "expired", expiresAt: new Date(), decidedAt: new Date() })
          .where(
            and(
              eq(approvals.terminalRunnerId, runner.id),
              isNull(approvals.terminalClaimedAt),
              sql`${approvals.status} in ('pending','approved','rejected')`,
            ),
          );
      }
    });
    await realtime.changed(workspaceId);
    return c.json({ enabled: parsed.data.enabled });
  });

  app.post(route, async (c) => {
    const parsed = terminalApprovalRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new ORPCError("BAD_REQUEST");
    const input = parsed.data;
    const { workspaceId, value } = await transaction(c.req.raw.headers, async (tx, runner) => {
      const now = Date.now();
      if (!runner.away || input.expiresAtMs <= now || input.expiresAtMs > now + deadlineLimit)
        return;
      const active = await tx
        .select({ id: approvals.id })
        .from(approvals)
        .where(
          and(
            eq(approvals.terminalRunnerId, runner.id),
            eq(approvals.status, "pending"),
            gt(approvals.expiresAt, new Date(now)),
          ),
        )
        .limit(16);
      if (active.length === 16) return;
      const [project] = input.meta.projectId
        ? await tx
            .select({ name: projects.name })
            .from(bindings)
            .innerJoin(projects, eq(projects.id, bindings.projectId))
            .where(
              and(
                eq(bindings.runnerId, runner.id),
                eq(projects.id, input.meta.projectId),
                eq(projects.workspaceId, runner.workspaceId),
              ),
            )
        : [];
      if (input.meta.projectId && !project) throw new ORPCError("BAD_REQUEST");
      const payload = {
        target: { kind: "tool", value: input.tool },
        patchPreview: input.patchPreview,
        patchTruncated: input.patchTruncated,
        requiresTruncationConfirmation: input.patchTruncated,
        questions: input.questions,
        planMarkdown: input.planMarkdown,
      };
      const meta = { ...input.meta, ...(project && { projectName: project.name }) };
      const [created] = await tx
        .insert(approvals)
        .values({
          workspaceId: runner.workspaceId,
          terminalRunnerId: runner.id,
          terminalConcurrent: input.concurrent,
          requestId: input.requestId,
          source: "terminal_hook",
          kind: input.kind,
          expiresAt: new Date(input.expiresAtMs),
          payload: sql`${JSON.stringify(payload)}::text::jsonb`,
          terminalMeta: sql`${JSON.stringify(meta)}::text::jsonb`,
        })
        .onConflictDoNothing({ target: [approvals.terminalRunnerId, approvals.requestId] })
        .returning({ id: approvals.id });
      return created;
    });
    if (value) {
      await realtime.changed(workspaceId);
      notify({ workspaceId, botId: null, approvalId: value.id });
    }
    return c.json(value ? { accepted: true, approvalId: value.id } : { accepted: false });
  });

  app.post(`${route}/:requestId/:operation`, async (c) => {
    const requestId = id.safeParse(c.req.param("requestId"));
    const operation = c.req.param("operation");
    if (!requestId.success || (operation !== "claim" && operation !== "close")) return c.notFound();
    const close =
      operation === "close"
        ? terminalClose.safeParse(await c.req.json().catch(() => null))
        : undefined;
    if (close?.success === false) throw new ORPCError("BAD_REQUEST");
    const { workspaceId, value } = await transaction(c.req.raw.headers, async (tx, runner) => {
      const [approval] = await tx
        .select()
        .from(approvals)
        .where(
          and(eq(approvals.terminalRunnerId, runner.id), eq(approvals.requestId, requestId.data)),
        )
        .for("update");
      const closed = { state: "closed" as const };
      const local = close?.data?.reason === "resolved_locally";
      const localWinner = { state: "resolved_locally" as const };
      const now = new Date();
      if (!approval) {
        if (!local || !runner.away) return { reply: closed };
        // The native answer can arrive before the register request. Keep its request ID fenced.
        await tx.insert(approvals).values({
          workspaceId: runner.workspaceId,
          terminalRunnerId: runner.id,
          requestId: requestId.data,
          source: "terminal_hook",
          kind: "external_action",
          terminalConcurrent: true,
          payload: { target: { kind: "tool", value: "PermissionRequest" } },
          status: "resolved_locally",
          decidedAt: now,
          expiresAt: now,
        });
        return { reply: localWinner };
      }
      const valid = runner.away && approval.expiresAt && approval.expiresAt > now;
      const staged = approval.status === "approved" || approval.status === "rejected";
      if (approval.status === "resolved_locally") return { reply: local ? localWinner : closed };
      if (approval.status === "expired") return { reply: closed };
      if (operation === "claim" && valid) {
        if (!staged) return { reply: { state: "pending" as const } };
        if (!approval.terminalClaimedAt) {
          await tx
            .update(approvals)
            .set({ terminalClaimedAt: now })
            .where(eq(approvals.id, approval.id));
        }
        return {
          reply: {
            state: "decided" as const,
            decision: approval.status === "approved" ? "approve" : "reject",
            ...(approval.answers && { answers: approval.answers }),
            ...(approval.note && { note: approval.note }),
          },
        };
      }
      if (local && !approval.terminalConcurrent) throw new ORPCError("CONFLICT");
      if (approval.terminalClaimedAt) return { reply: { state: "remote" as const } };
      await tx
        .update(approvals)
        .set({
          status: local ? "resolved_locally" : "expired",
          answers: null,
          note: null,
          decidedBy: null,
          decidedAt: now,
          expiresAt: now,
        })
        .where(eq(approvals.id, approval.id));
      return { reply: local ? localWinner : closed, changed: true };
    });
    if (value.changed) await realtime.changed(workspaceId);
    return c.json(value.reply);
  });
}
