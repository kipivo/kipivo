import { id, projectSlug } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { ownedProject, ownedRunner, requireWorkspaceAccess } from "../access";
import { pathRuleRoutes } from "../bots/path-rules";
import type { BotServices } from "../bots/bots";
import type { Tx } from "@kipivo/db/factory";
import { bindings, bots, projects, runners, runnerTokens, runs, tasks } from "@kipivo/db/schema";
import { findOrCreateDirectoryProject, findOrCreateProjectByRepo } from "../projects";
import { lockRunner } from "../runners/runner-messages";
import { audit } from "../observability";
import { authenticateRunner, registerRunner } from "../runners/runner-tokens";
import type { createPromptLinks } from "../prompt-links";
import type { Implementers } from "./implementers";

async function validateReviewer(tx: Tx, workspaceId: string, botId?: string | null) {
  if (!botId) return;
  const [reviewer] = await tx
    .select({ id: bots.id })
    .from(bots)
    .where(and(eq(bots.id, botId), eq(bots.workspaceId, workspaceId), isNull(bots.deletedAt)));
  if (!reviewer) throw new ORPCError("NOT_FOUND");
}

export function inventoryRoutes(
  { impl, protectedApi }: Implementers,
  services: BotServices,
  promptLinks: ReturnType<typeof createPromptLinks>,
) {
  const { db, realtime, gateway } = services;
  return {
    projects: {
      ...pathRuleRoutes(protectedApi, services),
      createPromptLink: protectedApi.projects.createPromptLink.handler(({ context, input }) =>
        promptLinks.create(context.userId, input),
      ),
      resolvePromptLink: protectedApi.projects.resolvePromptLink.handler(
        async ({ context, input }) => {
          if ("ref" in input) return promptLinks.resolve(context.userId, input.ref);
          const projectId = id.safeParse(input.project);
          if (projectId.success) {
            const project = await ownedProject(db, context.userId, projectId.data);
            if (input.workspace && input.workspace !== project.workspaceId)
              throw new ORPCError("NOT_FOUND");
            return { projectId: project.id, workspaceId: project.workspaceId, text: input.text };
          }
          if (!input.workspace) throw new ORPCError("BAD_REQUEST");
          await requireWorkspaceAccess(db, context.userId, input.workspace);
          const candidates = await db
            .select({ id: projects.id, name: projects.name })
            .from(projects)
            .where(eq(projects.workspaceId, input.workspace));
          const matches = candidates.filter(({ name }) => projectSlug(name) === input.project);
          if (matches.length !== 1 || !matches[0]) throw new ORPCError("NOT_FOUND");
          return { projectId: matches[0].id, workspaceId: input.workspace, text: input.text };
        },
      ),
      get: protectedApi.projects.get.handler(({ context, input }) =>
        ownedProject(db, context.userId, input.projectId),
      ),
      list: protectedApi.projects.list.handler(async ({ context, input }) => {
        await requireWorkspaceAccess(db, context.userId, input.workspaceId);
        return db
          .select()
          .from(projects)
          .where(eq(projects.workspaceId, input.workspaceId))
          .orderBy(asc(projects.name), asc(projects.id));
      }),
      create: protectedApi.projects.create.handler(async ({ context, input }) => {
        const project = await db.transaction(async (tx) => {
          await requireWorkspaceAccess(tx, context.userId, input.workspaceId, "maintainer", true);
          await validateReviewer(tx, input.workspaceId, input.reviewerBotId);
          const [created] = await tx.insert(projects).values(input).returning();
          if (!created) throw new Error("Project creation did not return a row");
          return created;
        });
        await realtime.changed(input.workspaceId);
        return project;
      }),
      update: protectedApi.projects.update.handler(async ({ context, input }) => {
        const source = await ownedProject(db, context.userId, input.projectId, "maintainer");
        const project = await db.transaction(async (tx) => {
          await validateReviewer(tx, source.workspaceId, input.reviewerBotId);
          const [updated] = await tx
            .update(projects)
            .set({
              mergeStrategy: input.mergeStrategy,
              requiredLabels: input.requiredLabels,
              reviewerBotId: input.reviewerBotId,
              defaultModel: input.defaultModel,
              defaultApprovalMode: input.defaultApprovalMode,
            })
            .where(and(eq(projects.id, source.id), eq(projects.workspaceId, source.workspaceId)))
            .returning();
          if (!updated) throw new ORPCError("NOT_FOUND");
          return updated;
        });
        await realtime.changed(source.workspaceId);
        if (input.requiredLabels) await gateway.wakeChangedLabels({ projectId: project.id });
        return project;
      }),
    },
    runners: {
      list: protectedApi.runners.list.handler(async ({ context, input }) => {
        await requireWorkspaceAccess(db, context.userId, input.workspaceId);
        const rows = await db
          .select({ runner: runners, tokenPrefix: runnerTokens.tokenPrefix })
          .from(runners)
          .leftJoin(
            runnerTokens,
            and(eq(runnerTokens.runnerId, runners.id), isNull(runnerTokens.revokedAt)),
          )
          .where(eq(runners.workspaceId, input.workspaceId))
          .orderBy(asc(runners.name), asc(runners.id));
        return Promise.all(
          rows.map(async ({ runner, tokenPrefix }) => ({
            ...runner,
            tokenPrefix,
            online: await gateway.isOnline(runner.id),
            lastSeenAt: runner.lastSeenAt?.toISOString() ?? null,
          })),
        );
      }),
      register: protectedApi.runners.register.handler(async ({ context, input }) => {
        const registration = await db.transaction(async (tx) => {
          await requireWorkspaceAccess(tx, context.userId, input.workspaceId, "maintainer", true);
          return registerRunner(tx, input.workspaceId, input.name, context.userId);
        });
        audit("runner_registered", {
          user_id: context.userId,
          workspace_id: input.workspaceId,
          runner_id: registration.runnerId,
        });
        await realtime.changed(input.workspaceId);
        return registration;
      }),
      revoke: protectedApi.runners.revoke.handler(async ({ context, input }) => {
        const runner = await db.transaction(async (tx) => {
          const runner = await ownedRunner(tx, context.userId, input.runnerId, "maintainer");
          await requireWorkspaceAccess(tx, context.userId, runner.workspaceId, "maintainer", true);
          await tx
            .select({ id: runners.id })
            .from(runners)
            .where(eq(runners.id, runner.id))
            .for("update");
          await tx
            .update(runnerTokens)
            .set({ revokedAt: new Date() })
            .where(and(eq(runnerTokens.runnerId, runner.id), isNull(runnerTokens.revokedAt)));
          return runner;
        });
        audit("runner_revoked", {
          user_id: context.userId,
          workspace_id: runner.workspaceId,
          runner_id: runner.id,
        });
        await gateway.revoke(runner.id);
        await realtime.changed(runner.workspaceId);
        return {};
      }),
    },
    binding: {
      list: protectedApi.binding.list.handler(async ({ context, input }) => {
        await ownedProject(db, context.userId, input.projectId);
        return db
          .select()
          .from(bindings)
          .where(eq(bindings.projectId, input.projectId))
          .orderBy(asc(bindings.runnerId));
      }),
      unlink: impl.binding.unlink.handler(async ({ context, input }) => {
        const runner = await authenticateRunner(db, context.headers);
        if (runner.kind !== "local") throw new ORPCError("FORBIDDEN");
        const removed = await db.transaction(async (tx) => {
          await lockRunner(tx, runner.id);
          await authenticateRunner(tx, context.headers);
          const [active] = await tx
            .select({ id: runs.id })
            .from(runs)
            .innerJoin(tasks, eq(tasks.id, runs.taskId))
            .where(
              and(
                eq(tasks.projectId, input.projectId),
                eq(runs.runnerId, runner.id),
                or(
                  inArray(runs.status, [
                    "dispatching",
                    "running",
                    "cancelling",
                    "awaiting_review",
                    "merging",
                  ]),
                  eq(runs.checkpointRestoreStatus, "pending"),
                ),
              ),
            )
            .limit(1);
          if (active) throw new ORPCError("CONFLICT");
          const rows = await tx
            .delete(bindings)
            .where(and(eq(bindings.runnerId, runner.id), eq(bindings.projectId, input.projectId)))
            .returning({ projectId: bindings.projectId });
          return rows.length > 0;
        });
        if (removed) {
          audit("runner_binding_removed", {
            runner_id: runner.id,
            workspace_id: runner.workspaceId,
            project_id: input.projectId,
          });
          await realtime.changed(runner.workspaceId);
        }
        return {};
      }),
      link: impl.binding.link.handler(async ({ context, input }) => {
        const runner = await authenticateRunner(db, context.headers);
        if (runner.kind !== "local") throw new ORPCError("FORBIDDEN");
        const binding = await db.transaction(async (tx) => {
          await tx
            .select({ id: runners.id })
            .from(runners)
            .where(eq(runners.id, runner.id))
            .for("update");
          const [token] = await tx
            .select({ id: runnerTokens.id })
            .from(runnerTokens)
            .where(and(eq(runnerTokens.runnerId, runner.id), isNull(runnerTokens.revokedAt)));
          if (!token) throw new ORPCError("UNAUTHORIZED");
          const project =
            "projectId" in input
              ? (
                  await tx
                    .select()
                    .from(projects)
                    .where(
                      and(
                        eq(projects.id, input.projectId),
                        eq(projects.workspaceId, runner.workspaceId),
                      ),
                    )
                )[0]
              : "kind" in input
                ? await findOrCreateDirectoryProject(tx, runner.workspaceId, runner.id, input)
                : await findOrCreateProjectByRepo(tx, runner.workspaceId, input);
          if (!project) throw new ORPCError("NOT_FOUND");
          const [binding] = await tx
            .insert(bindings)
            .values({ runnerId: runner.id, projectId: project.id, localPath: input.localPath })
            .onConflictDoUpdate({
              target: [bindings.runnerId, bindings.projectId],
              set: { localPath: input.localPath },
            })
            .returning();
          if (!binding) throw new Error("Binding mutation did not return a row");
          return { ...binding, project };
        });
        await realtime.changed(runner.workspaceId);
        await gateway.wake(runner.id);
        return binding;
      }),
    },
  };
}
