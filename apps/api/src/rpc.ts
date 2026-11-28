import { contract, isTerminal, type runEvent } from "@kipivo/protocol";
import { implement, ORPCError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { and, asc, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { z } from "zod";
import {
  ownedProject,
  ownedRun,
  ownedRunner,
  ownedTask,
  ownedWorkspace,
  personalWorkspace,
} from "./access";
import type { Auth } from "./auth";
import { listApprovalRules, removeApprovalRule, upsertApprovalRule } from "./approval-rules";
import { approvalDto, decideApproval, getApproval, listApprovals } from "./bot-approvals";
import {
  botActivity,
  botDto,
  createBot,
  deleteBot,
  listBots,
  listMessages,
  ownedBot,
  sendBotMessage,
  updateBot,
  type BotServices,
} from "./bots";
import type { ChannelGateway } from "./channels";
import {
  artifacts,
  bindings,
  events,
  projects,
  runners,
  runnerTokens,
  runs,
  tasks,
  workspaces,
} from "./db/schema";
import {
  createMemory,
  createSkill,
  listMemories,
  listSkills,
  removeMemory,
  removeSkill,
} from "./memory";
import { findOrCreateProjectByRepo } from "./projects";
import { registerPushToken, unregisterPushToken } from "./push";
import type { NotifyRoutineReport } from "./routine-report";
import { createRoutine, listRoutines, removeRoutine, updateRoutine } from "./routines";
import { authenticateRunner, registerRunner } from "./runner-tokens";
import { actOnRun, createRun, runDto } from "./runs";
import type { ComputerService } from "./sandbox/computers";
import type { TakeoverService } from "./sandbox/takeover";

export async function authenticateUser(auth: Auth, headers: Headers) {
  const session = await auth.api.getSession({ headers });
  if (!session) throw new ORPCError("UNAUTHORIZED");
  return session.user.id;
}

export function createRpcHandler(
  botServices: BotServices,
  auth: Auth,
  channels: ChannelGateway,
  notifyRoutineReport: NotifyRoutineReport,
  computers: ComputerService | undefined,
  takeover: TakeoverService,
) {
  const { db, realtime, gateway, cloud } = botServices;
  const impl = implement(contract).$context<{ headers: Headers }>();
  const protectedApi = impl.use(async ({ context, next }) => {
    const userId = await authenticateUser(auth, context.headers);
    return next({ context: { userId } });
  });
  async function runAction(userId: string, runId: string, action: Parameters<typeof actOnRun>[3]) {
    const { workspaceId, projectId, run, parent, routineReport } = await actOnRun(
      db,
      userId,
      runId,
      action,
    );
    if (routineReport) notifyRoutineReport(routineReport);
    gateway.flushChannels();
    if (parent) await realtime.changed(workspaceId, parent.id);
    await realtime.changed(workspaceId, run.id);
    const actedOn = parent ?? run;
    if (actedOn.runnerId && isTerminal(actedOn.status))
      await gateway.cleanup(actedOn.runnerId, actedOn.id);
    if (run.status === "queued") await gateway.wakeRun(projectId, run);
    else if (run.sandboxComputerId && run.status === "merging")
      await gateway.wakeRun(projectId, run);
    else if (run.runnerId) await gateway.wake(run.runnerId);
    return runDto(run);
  }
  const router = impl.router({
    bots: {
      runtimeOptions: protectedApi.bots.runtimeOptions.handler(async ({ context, input }) => {
        await ownedWorkspace(db, context.userId, input.workspaceId);
        return { cloudEnabled: !!cloud };
      }),
      list: protectedApi.bots.list.handler(({ context, input }) =>
        listBots(db, context.userId, input.workspaceId),
      ),
      get: protectedApi.bots.get.handler(async ({ context, input }) =>
        botDto(await ownedBot(db, context.userId, input.botId)),
      ),
      create: protectedApi.bots.create.handler(({ context, input }) =>
        createBot(botServices, context.userId, input),
      ),
      update: protectedApi.bots.update.handler(({ context, input }) =>
        updateBot(botServices, context.userId, input),
      ),
      delete: protectedApi.bots.delete.handler(async ({ context, input }) => {
        await deleteBot(botServices, context.userId, input.botId);
        return {};
      }),
      activity: protectedApi.bots.activity.handler(async ({ context, input }) => {
        const { runs, approvals } = await botActivity(db, context.userId, input.workspaceId);
        return { runs, approvals: approvals.map(approvalDto) };
      }),
    },
    messages: {
      list: protectedApi.messages.list.handler(({ context, input }) =>
        listMessages(db, context.userId, input),
      ),
      send: protectedApi.messages.send.handler(({ context, input }) =>
        sendBotMessage(botServices, context.userId, input),
      ),
    },
    routines: {
      list: protectedApi.routines.list.handler(({ context, input }) =>
        listRoutines(db, context.userId, input),
      ),
      create: protectedApi.routines.create.handler(({ context, input }) =>
        createRoutine(botServices, context.userId, input),
      ),
      update: protectedApi.routines.update.handler(({ context, input }) =>
        updateRoutine(botServices, context.userId, input),
      ),
      remove: protectedApi.routines.remove.handler(({ context, input }) =>
        removeRoutine(botServices, context.userId, input),
      ),
    },
    sandbox: {
      list: protectedApi.sandbox.list.handler(async ({ context, input }) => {
        if (!computers) {
          await ownedWorkspace(db, context.userId, input.workspaceId);
          return [];
        }
        return computers.list(context.userId, input);
      }),
      configure: protectedApi.sandbox.configure.handler(async ({ context, input }) => {
        if (!computers) throw new ORPCError("SERVICE_UNAVAILABLE");
        const result = await computers.configure(context.userId, input);
        const bot = await ownedBot(db, context.userId, input.botId);
        await realtime.changed(bot.workspaceId);
        return result;
      }),
      observe: protectedApi.sandbox.observe.handler(({ context, input }) =>
        takeover.observe(context.userId, input),
      ),
      takeover: protectedApi.sandbox.takeover.handler(({ context, input }) =>
        takeover.takeover(context.userId, input),
      ),
      renew: protectedApi.sandbox.renew.handler(({ context, input }) =>
        takeover.renew(context.userId, input),
      ),
      input: protectedApi.sandbox.input.handler(({ context, input }) =>
        takeover.input(context.userId, input),
      ),
      release: protectedApi.sandbox.release.handler(({ context, input }) =>
        takeover.release(context.userId, input),
      ),
    },
    channels: {
      list: protectedApi.channels.list.handler(({ context, input }) =>
        channels.list(context.userId, input),
      ),
      createLink: protectedApi.channels.createLink.handler(({ context, input }) =>
        channels.bind(context.userId, input),
      ),
      unbind: protectedApi.channels.unbind.handler(async ({ context, input }) => {
        await channels.unbind(context.userId, input);
        return {};
      }),
    },
    memories: {
      list: protectedApi.memories.list.handler(({ context, input }) =>
        listMemories(db, context.userId, input),
      ),
      create: protectedApi.memories.create.handler(({ context, input }) =>
        createMemory(botServices, context.userId, input),
      ),
      remove: protectedApi.memories.remove.handler(async ({ context, input }) => {
        await removeMemory(botServices, context.userId, input.memoryId);
        return {};
      }),
    },
    skills: {
      list: protectedApi.skills.list.handler(({ context, input }) =>
        listSkills(db, context.userId, input.workspaceId),
      ),
      create: protectedApi.skills.create.handler(({ context, input }) =>
        createSkill(botServices, context.userId, input),
      ),
      remove: protectedApi.skills.remove.handler(async ({ context, input }) => {
        await removeSkill(botServices, context.userId, input.skillId);
        return {};
      }),
    },
    approvals: {
      list: protectedApi.approvals.list.handler(({ context, input }) =>
        listApprovals(db, context.userId, input.botId),
      ),
      get: protectedApi.approvals.get.handler(({ context, input }) =>
        getApproval(db, context.userId, input.approvalId),
      ),
      decide: protectedApi.approvals.decide.handler(({ context, input }) =>
        decideApproval(botServices, context.userId, input),
      ),
    },
    approvalRules: {
      list: protectedApi.approvalRules.list.handler(({ context, input }) =>
        listApprovalRules(db, context.userId, input.workspaceId),
      ),
      upsert: protectedApi.approvalRules.upsert.handler(({ context, input }) =>
        upsertApprovalRule(botServices, context.userId, input),
      ),
      remove: protectedApi.approvalRules.remove.handler(async ({ context, input }) => {
        await removeApprovalRule(botServices, context.userId, input.ruleId);
        return {};
      }),
    },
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
    tasks: {
      list: protectedApi.tasks.list.handler(async ({ context, input }) => {
        await ownedProject(db, context.userId, input.projectId);
        return db
          .select()
          .from(tasks)
          .where(eq(tasks.projectId, input.projectId))
          .orderBy(asc(tasks.id));
      }),
      create: protectedApi.tasks.create.handler(async ({ context, input }) => {
        const project = await ownedProject(db, context.userId, input.projectId);
        const [task] = await db.insert(tasks).values(input).returning();
        if (!task) throw new Error("Task creation did not return a row");
        await realtime.changed(project.workspaceId);
        return task;
      }),
    },
    runs: {
      list: protectedApi.runs.list.handler(async ({ context, input }) => {
        await ownedTask(db, context.userId, input.taskId);
        const rows = await db
          .select()
          .from(runs)
          .where(eq(runs.taskId, input.taskId))
          .orderBy(desc(runs.createdAt), desc(runs.id));
        return rows.map(runDto);
      }),
      get: protectedApi.runs.get.handler(async ({ context, input }) =>
        runDto((await ownedRun(db, context.userId, input.runId)).run),
      ),
      create: protectedApi.runs.create.handler(async ({ context, input }) => {
        const { run, workspaceId, projectId } = await createRun(db, context.userId, input);
        await realtime.changed(workspaceId, run.id);
        await gateway.wakeProject(projectId, run.executor);
        return runDto(run);
      }),
      cancel: protectedApi.runs.cancel.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "cancel" }),
      ),
      approve: protectedApi.runs.approve.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "approve", ...input }),
      ),
      reject: protectedApi.runs.reject.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "reject", feedback: input.feedback }),
      ),
      retry: protectedApi.runs.retry.handler(({ context, input }) =>
        runAction(context.userId, input.runId, { type: "retry" }),
      ),
      listArtifacts: protectedApi.runs.listArtifacts.handler(async ({ context, input }) => {
        await ownedRun(db, context.userId, input.runId);
        return db
          .select()
          .from(artifacts)
          .where(eq(artifacts.runId, input.runId))
          .orderBy(asc(artifacts.kind));
      }),
    },
    pushTokens: {
      register: protectedApi.pushTokens.register.handler(async ({ context, input }) => {
        await registerPushToken(db, context.userId, input);
        return {};
      }),
      unregister: protectedApi.pushTokens.unregister.handler(async ({ context, input }) => {
        await unregisterPushToken(db, context.userId, input.token);
        return {};
      }),
    },
    listEvents: protectedApi.listEvents.handler(async ({ context, input }) => {
      const { run } = await ownedRun(db, context.userId, input.runId);
      return db
        .select({
          seq: events.seq,
          kind: events.kind,
          payload: sql<string>`${events.payload}::text`.mapWith(
            (text: string): z.infer<typeof runEvent>["payload"] => JSON.parse(text),
          ),
        })
        .from(events)
        .where(
          and(
            eq(events.runId, input.runId),
            gt(events.seq, input.afterSeq),
            lte(events.seq, run.ackedSeq),
          ),
        )
        .orderBy(asc(events.seq))
        .limit(500);
    }),
  });
  return new RPCHandler(router);
}
