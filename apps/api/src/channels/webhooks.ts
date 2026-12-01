import { id, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { randomBytes } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { requireWorkspaceAccess } from "../access";
import { ownedBot, type BotServices } from "../bots/bots";
import { publishBotDispatch } from "../bots/messages";
import { lockWorkspaceBot } from "../bots/records";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  bindings,
  issueLinks,
  projects,
  runnerTokens,
  runners,
  tasks,
  webhookDeliveries,
  webhookTriggers,
} from "@kipivo/db/schema";
import { credentialsVault } from "../integrations/credentials";
import { log } from "../observability";
import { insertRun } from "../runs";
import { createWebhookMessage, createWebhookRunCard } from "./webhook-message";
import { verifyWebhook, webhookEvent } from "./webhook-events";

import { trackerEndpoint } from "../issues/events";

type Trigger = typeof webhookTriggers.$inferSelect;
type WebhooksInput = RpcInput["webhooks"];

export function createWebhooks(services: BotServices, secret: string, origin: string) {
  const { db } = services;
  const vault = credentialsVault(secret, "webhook-credentials");
  const scope = (row: Pick<Trigger, "id" | "workspaceId">) => `${row.workspaceId}:${row.id}`;

  const fields = (row: Trigger) => ({
    id: row.id,
    botId: row.botId,
    provider: row.provider,
    secretHint: row.secretHint,
    issues: row.issues ?? undefined,
    eventFilter: row.eventFilter,
    enabled: row.enabled,
    promptTemplate: row.promptTemplate,
    url: new URL(`/webhooks/${row.id}`, origin).href,
  });
  async function owned(database: Db | Tx, userId: string, triggerId: string, lock = false) {
    const query = database.select().from(webhookTriggers).where(eq(webhookTriggers.id, triggerId));
    const [row] = lock ? await query.for("no key update") : await query;
    if (!row) throw new ORPCError("NOT_FOUND");
    await requireWorkspaceAccess(database, userId, row.workspaceId, "maintainer");
    return row;
  }
  function seal(key: Pick<Trigger, "id" | "workspaceId">) {
    const secret = randomBytes(32).toString("hex");
    return {
      secret,
      encryptedSecret: vault.seal(secret, scope(key)),
      secretHint: secret.slice(-8),
    };
  }

  return {
    async list(userId: string, { botId }: WebhooksInput["list"]) {
      await ownedBot(db, userId, botId);
      return (
        await db
          .select()
          .from(webhookTriggers)
          .where(eq(webhookTriggers.botId, botId))
          .orderBy(desc(webhookTriggers.id))
      ).map(fields);
    },
    async create(userId: string, input: WebhooksInput["create"]) {
      return db.transaction(async (tx) => {
        const bot = await ownedBot(tx, userId, input.botId, true, "maintainer");
        if (bot.runtimeMode !== "runner_executor" || !bot.defaultProjectId)
          throw new ORPCError("CONFLICT");
        const active = await tx
          .select({ id: webhookTriggers.id })
          .from(webhookTriggers)
          .where(eq(webhookTriggers.botId, bot.id))
          .limit(20);
        if (active.length >= 20) throw new ORPCError("CONFLICT");
        const identity = { id: Bun.randomUUIDv7(), workspaceId: bot.workspaceId };
        const { secret, ...encrypted } = seal(identity);
        const [row] = await tx
          .insert(webhookTriggers)
          .values({ ...input, ...identity, ...encrypted })
          .returning();
        return { ...fields(row!), secret };
      });
    },
    async update(userId: string, { triggerId, ...values }: WebhooksInput["update"]) {
      return db.transaction(async (tx) => {
        const previous = await owned(tx, userId, triggerId, true);
        if (values.enabled === true && !previous.enabled && previous.issues?.commentEnabled)
          await requireWorkspaceAccess(tx, userId, previous.workspaceId, "owner", true);
        const [row] = await tx
          .update(webhookTriggers)
          .set(values)
          .where(eq(webhookTriggers.id, previous.id))
          .returning();
        if (!row) throw new ORPCError("NOT_FOUND");
        return fields(row);
      });
    },
    async rotate(userId: string, { triggerId }: WebhooksInput["rotate"]) {
      return db.transaction(async (tx) => {
        const previous = await owned(tx, userId, triggerId);
        const { secret, ...encrypted } = seal(previous);
        const [row] = await tx
          .update(webhookTriggers)
          .set(encrypted)
          .where(eq(webhookTriggers.id, previous.id))
          .returning();
        if (!row) throw new ORPCError("NOT_FOUND");
        return { ...fields(row), secret };
      });
    },
    async configureIssues(
      userId: string,
      { triggerId, issues, apiKey }: WebhooksInput["configureIssues"],
    ) {
      return db.transaction(async (tx) => {
        const [trigger] = await tx
          .select()
          .from(webhookTriggers)
          .where(eq(webhookTriggers.id, triggerId))
          .for("no key update");
        if (!trigger) throw new ORPCError("NOT_FOUND");
        await requireWorkspaceAccess(tx, userId, trigger.workspaceId, "owner", true);
        if (
          trigger.provider === "generic" ||
          trigger.provider === "sentry" ||
          !trackerEndpoint(trigger.provider, issues)
        )
          throw new ORPCError("BAD_REQUEST");
        const bot = await lockWorkspaceBot(tx, trigger.workspaceId, trigger.botId);
        if (
          !bot?.defaultProjectId ||
          bot.sandboxComputerId ||
          bot.runtimeMode !== "runner_executor"
        )
          throw new ORPCError("CONFLICT");
        if (
          trigger.issues &&
          (trigger.issueProjectId !== bot.defaultProjectId ||
            trigger.issues.target !== issues.target ||
            trigger.issues.site !== issues.site)
        )
          throw new ORPCError("CONFLICT");
        const issueApiToken = apiKey
          ? vault.seal(apiKey, scope(trigger) + ":issue")
          : trigger.issueApiToken;
        if ((issues.commentEnabled || issues.transition) && !issueApiToken)
          throw new ORPCError("BAD_REQUEST");
        const [row] = await tx
          .update(webhookTriggers)
          .set({
            issues,
            issueApiToken,
            issueProjectId: bot.defaultProjectId,
            issueRevision: Bun.randomUUIDv7(),
          })
          .where(eq(webhookTriggers.id, triggerId))
          .returning();
        return fields(row!);
      });
    },
    async deliveries(userId: string, { triggerId }: WebhooksInput["deliveries"]) {
      await owned(db, userId, triggerId);
      return (
        await db
          .select({
            id: webhookDeliveries.id,
            deliveryId: webhookDeliveries.deliveryId,
            status: webhookDeliveries.status,
            runId: webhookDeliveries.runId,
            receivedAt: webhookDeliveries.receivedAt,
          })
          .from(webhookDeliveries)
          .where(eq(webhookDeliveries.triggerId, triggerId))
          .orderBy(desc(webhookDeliveries.receivedAt), desc(webhookDeliveries.id))
          .limit(20)
      ).map((row) => ({ ...row, receivedAt: row.receivedAt.toISOString() }));
    },
    async receive(request: Request, triggerId: string) {
      if (!id.safeParse(triggerId).success) throw new ORPCError("UNAUTHORIZED");
      const raw = new Uint8Array(await request.arrayBuffer());
      const result = await db.transaction(async (tx) => {
        const [trigger] = await tx
          .select()
          .from(webhookTriggers)
          .where(eq(webhookTriggers.id, triggerId))
          .for("no key update");
        if (!trigger) throw new ORPCError("UNAUTHORIZED");
        const signed = verifyWebhook(
          trigger.provider,
          request.headers,
          raw,
          vault.open(trigger.encryptedSecret, scope(trigger)),
        );
        if (!signed) throw new ORPCError("UNAUTHORIZED");
        const event = webhookEvent(trigger.provider, request.headers, raw, trigger.issues);
        const selected =
          trigger.enabled &&
          event &&
          (!trigger.eventFilter.events.length || trigger.eventFilter.events.includes(event.event));
        const [delivery] = await tx
          .insert(webhookDeliveries)
          .values({
            triggerId,
            ...signed,
            status: selected ? "failed" : "ignored",
          })
          .onConflictDoNothing()
          .returning({ id: webhookDeliveries.id });
        if (!delivery || !selected) return { status: "ignored" as const };
        const bot = await lockWorkspaceBot(tx, trigger.workspaceId, trigger.botId);
        if (
          !bot?.defaultProjectId ||
          bot.runtimeMode !== "runner_executor" ||
          bot.sandboxComputerId
        )
          return { status: "failed" as const };
        if (event.issue) {
          if (trigger.issueProjectId !== bot.defaultProjectId) return { status: "failed" as const };
          // Serialize the same Issue even if two signed triggers deliver it concurrently.
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(
            ${bot.defaultProjectId + ":" + event.issue.provider + ":" + event.issue.externalId}, 0
          ))`);
          const [linked] = await tx
            .select({ id: issueLinks.id })
            .from(issueLinks)
            .where(
              and(
                eq(issueLinks.projectId, bot.defaultProjectId),
                eq(issueLinks.provider, event.issue.provider),
                eq(issueLinks.externalId, event.issue.externalId),
              ),
            );
          if (linked) {
            await tx
              .update(webhookDeliveries)
              .set({ status: "ignored" })
              .where(eq(webhookDeliveries.id, delivery.id));
            return { status: "ignored" as const };
          }
        }
        const [eligible] = await tx
          .select({ id: runners.id })
          .from(runners)
          .innerJoin(runnerTokens, eq(runnerTokens.runnerId, runners.id))
          .innerJoin(bindings, eq(bindings.runnerId, runners.id))
          .innerJoin(projects, eq(projects.id, bindings.projectId))
          .where(
            and(
              eq(projects.id, bot.defaultProjectId),
              eq(projects.workspaceId, bot.workspaceId),
              eq(runners.workspaceId, bot.workspaceId),
              eq(runners.kind, "local"),
              isNull(runnerTokens.revokedAt),
              bot.preferredRunnerId ? eq(runners.id, bot.preferredRunnerId) : undefined,
              sql`${runners.capabilities}->'webhook_isolation' ? ${bot.defaultExecutor}`,
            ),
          )
          .limit(1);
        if (!eligible) return { status: "failed" as const };

        const { prompt, title, message } = await createWebhookMessage(tx, trigger, event);
        const [task] = await tx
          .insert(tasks)
          .values({ projectId: bot.defaultProjectId, title, prompt })
          .returning();
        if (event.issue)
          await tx.insert(issueLinks).values({
            triggerId,
            workspaceId: bot.workspaceId,
            projectId: bot.defaultProjectId,
            taskId: task!.id,
            provider: event.issue.provider,
            externalId: event.issue.externalId,
            externalStatus: event.issue.status,
            externalUrl: event.url,
          });
        const run = await insertRun(tx, {
          taskId: task!.id,
          messageId: message.id,
          botId: bot.id,
          dispatchSource: "webhook",
          executor: bot.defaultExecutor,
          model: bot.defaultModel,
          preferredRunnerId: bot.preferredRunnerId,
        });
        await tx
          .update(webhookDeliveries)
          .set({ status: "accepted", runId: run.id })
          .where(eq(webhookDeliveries.id, delivery.id));
        await createWebhookRunCard(tx, bot, run, title);
        return {
          status: "accepted" as const,
          run,
          projectId: bot.defaultProjectId,
          workspaceId: bot.workspaceId,
        };
      });
      if (result.status === "accepted")
        await publishBotDispatch(services, result.workspaceId, result).catch(() =>
          log("error", "webhook_wakeup_failed"),
        );
      return Response.json(
        { status: result.status },
        { status: 202, headers: { "Cache-Control": "no-store" } },
      );
    },
  };
}
