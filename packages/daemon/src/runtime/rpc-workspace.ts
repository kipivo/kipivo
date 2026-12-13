import type { DaemonServices } from "./daemon-services.js";
import type { RpcContract, CheckPath } from "./rpc-contract.js";
import { reviewRun } from "../shared/review.js";
import { ORPCError } from "@orpc/server";
export function workspaceRoutes(
  api: RpcContract,
  {
    storage,
    engine,
    folders,
    runnerConnected,
  }: Pick<DaemonServices, "storage" | "engine" | "folders" | "runnerConnected">,
  checkPath: CheckPath,
) {
  return {
    workspaces: {
      list: api.workspaces.list.handler(() => storage.workspaces.list({ includeBots: false })),
      create: api.workspaces.create.handler(({ input }) => engine.createWorkspace(input.name)),
    },
    projects: {
      list: api.projects.list.handler(
        ({ input }) =>
          storage.bots.forWorkspace(input.workspaceId)?.folders ??
          storage.projects.list(input.workspaceId),
      ),
      register: api.projects.register.handler(({ input }) => {
        if (storage.bots.forWorkspace(input.workspaceId))
          throw new ORPCError("FORBIDDEN", { message: "BOT_BIND_REQUIRED" });
        checkPath(input.rootPath, false);
        return engine.registerProject(input);
      }),
    },
    tasks: {
      list: api.tasks.list.handler(({ input }) => storage.tasks.list(input.workspaceId)),
    },
    runs: {
      list: api.runs.list.handler(({ input }) => storage.runs.list(input.workspaceId)),
      diff: api.runs.diff.handler(async ({ input }) => {
        const run = storage.runs.get(input.runId);
        const bot = run && storage.bots.forWorkspace(run.workspaceId);
        if (bot && !bot.folders.some((p) => p.id === run?.projectId && folders.valid(p)))
          throw new ORPCError("FORBIDDEN");
        const project = run && storage.projects.get(run.projectId);
        if (run && project?.kind === "git" && run.worktreePath && run.baseSha) {
          try {
            return await reviewRun(run, project.rootPath);
          } catch {
            /* No fallback to the user's checkout. */
          }
        }
        return { runId: input.runId, diff: "", source: "unavailable" as const };
      }),
    },
    approvals: {
      preview: api.approvals.preview.handler(({ input }) =>
        engine.previewApproval(input.workspaceId, input.id, input.digest),
      ),
      list: api.approvals.list.handler(({ input }) => storage.approvals.list(input.workspaceId)),
    },
    checkpoints: {
      list: api.checkpoints.list.handler(({ input }) =>
        storage.checkpoints.list(input.workspaceId),
      ),
    },
    reviews: {
      list: api.reviews.list.handler(({ input }) => storage.reviews.list(input.runId)),
    },
    commands: {
      execute: api.commands.execute.handler(async ({ input }) => {
        // The public command endpoint has no reviewed Bot target or remote upload consent.
        if (
          (input.body.type === "run.start" || input.body.type === "run.fork") &&
          storage.bots.ownsWorkspace(input.workspaceId)
        ) {
          return {
            ok: false as const,
            commandId: input.commandId,
            code: "UNAUTHORIZED_SCOPE" as const,
            message: "Confirm the target through bots.execute",
          };
        }
        if (
          !runnerConnected() &&
          (input.body.type.startsWith("pty.") ||
            ["run.start", "run.fork", "check.run", "merge.execute", "checkpoint.restore"].includes(
              input.body.type,
            ))
        ) {
          return {
            ok: false as const,
            commandId: input.commandId,
            code: "HOST_OFFLINE" as const,
            message: "Runner unavailable. Start kipivo serve with --runner-bin <path to kipivod>.",
          };
        }
        const res = engine.executeCommand(input);
        if (res.ok) {
          await engine.flushOutbox();
        }
        return res;
      }),
    },
    events: {
      list: api.events.list.handler(({ input }) =>
        storage.events.listAfter({
          workspaceId: input.workspaceId,
          afterSeq: input.afterSeq,
          limit: input.limit,
        }),
      ),
    },
    search: {
      query: api.search.query.handler(({ input }) =>
        storage.search.query({
          workspaceId: input.workspaceId,
          query: input.query,
          limit: input.limit,
        }),
      ),
    },
    skills: {
      list: api.skills.list.handler(() => engine.skills.listSummaries()),
    },
    pty: {
      list: api.pty.list.handler(({ input }) =>
        storage.ptys.listProjectTerminals({
          workspaceId: input.workspaceId,
          projectId: input.projectId,
        }),
      ),
      snapshot: api.pty.snapshot.handler(({ input }) => engine.getLatestPtySnapshot(input.ptyId)),
    },
  };
}
