import { ORPCError } from "@orpc/server";
import { and, asc, eq, isNull } from "drizzle-orm";
import { ownedProject, ownedRunner, ownedWorkspace, personalWorkspace } from "../access";
import type { BotServices } from "../bots/bots";
import { bindings, projects, runners, runnerTokens, workspaces } from "../db/schema";
import { findOrCreateProjectByRepo } from "../projects";
import { audit } from "../observability";
import { authenticateRunner, registerRunner } from "../runners/runner-tokens";
import type { Implementers } from "./implementers";

export function inventoryRoutes(
  { impl, protectedApi }: Implementers,
  { db, realtime, gateway }: BotServices,
) {
  return {
    workspaces: {
      list: protectedApi.workspaces.list.handler(async ({ context }) => {
        await personalWorkspace(db, context.userId);
        return db.select().from(workspaces).where(eq(workspaces.ownerId, context.userId));
      }),
    },
    projects: {
      list: protectedApi.projects.list.handler(async ({ context, input }) => {
        await ownedWorkspace(db, context.userId, input.workspaceId);
        return db
          .select()
          .from(projects)
          .where(eq(projects.workspaceId, input.workspaceId))
          .orderBy(asc(projects.name), asc(projects.id));
      }),
      create: protectedApi.projects.create.handler(async ({ context, input }) => {
        await ownedWorkspace(db, context.userId, input.workspaceId);
        const [project] = await db.insert(projects).values(input).returning();
        if (!project) throw new Error("Project creation did not return a row");
        await realtime.changed(input.workspaceId);
        return project;
      }),
      update: protectedApi.projects.update.handler(async ({ context, input }) => {
        const source = await ownedProject(db, context.userId, input.projectId);
        const [project] = await db
          .update(projects)
          .set({ mergeStrategy: input.mergeStrategy })
          .where(and(eq(projects.id, source.id), eq(projects.workspaceId, source.workspaceId)))
          .returning();
        if (!project) throw new ORPCError("NOT_FOUND");
        await realtime.changed(source.workspaceId);
        return project;
      }),
    },
    runners: {
      list: protectedApi.runners.list.handler(async ({ context, input }) => {
        await ownedWorkspace(db, context.userId, input.workspaceId);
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
        await ownedWorkspace(db, context.userId, input.workspaceId);
        const registration = await db.transaction((tx) =>
          registerRunner(tx, input.workspaceId, input.name),
        );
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
          const runner = await ownedRunner(tx, context.userId, input.runnerId);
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
