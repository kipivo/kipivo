import { profileIdentity, type ProviderProfileStatus } from "../adapters/provider-config.js";
import { BotChatRequests } from "./bot-chat-requests.js";
import { withBotErrors } from "../shared/bot-errors.js";
import { execFile } from "node:child_process";
import { realpath, lstat } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { ORPCError, implement } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import { redactSecrets, type BotFolderPort, type BotService } from "@kipivo/core";
import type {
  Bot,
  BotDesk,
  BotDeskEvent,
  BotDeskResult,
  BotDeskFile,
  BotDeskDetail,
  BotDeskRead,
} from "@kipivo/protocol/domain";
import type { LocalFsStorage, BotStorageSlice } from "@kipivo/storage";
import { excludedSourcePath } from "./bot-search.js";
import { reviewRun } from "../shared/review.js";

type Storage = Pick<
  BotStorageSlice,
  | "assistant"
  | "botAutomations"
  | "botJobs"
  | "botPlans"
  | "bots"
  | "runs"
  | "approvals"
  | "artifacts"
  | "checkpoints"
>;

const execute = promisify(execFile);
const maxBytes = 8 * 1024 * 1024;
const maxFiles = 200;
type Options = {
  storage: Storage;
  fsStorage: LocalFsStorage;
  folders: Pick<BotFolderPort, "valid">;
  botService: Pick<BotService, "ask">;
  profiles: () => ProviderProfileStatus[];
  active: () => boolean;
};
function choice(bot: Bot) {
  return {
    botId: bot.id,
    workspaceId: bot.workspaceId,
    name: bot.name,
    modelProfile: bot.modelProfile,
  };
}
function reject(): never {
  throw new ORPCError("NOT_FOUND", { message: "RESULT_UNAVAILABLE" });
}
async function git(cwd: string, args: string[]) {
  const { stdout } = await execute(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=", ...args],
    {
      cwd,
      encoding: "buffer",
      maxBuffer: maxBytes,
      timeout: 10000,
    },
  );
  return stdout;
}

export class BotWorkbenchService {
  constructor(private readonly options: Options) {}
  choices() {
    const models = this.options
      .profiles()
      .filter((p) => p.hasApiKey)
      .map((p) => ({
        name: p.name,
        modelId: p.modelId,
        modelRevision: profileIdentity(p),
        origin: p.baseUrl ? new URL(p.baseUrl).origin : p.provider,
      }));
    return this.options.storage.bots
      .list()
      .filter((bot) => !bot.disabled)
      .map((bot) => {
        const progress = this.options.storage.assistant.progress(bot, new Date().toISOString());
        return { ...choice(bot), models, progress };
      });
  }
  snapshot(now = Date.now()): BotDesk {
    const { storage, folders } = this.options;
    const events: BotDeskEvent[] = [];
    const bots = storage.bots
      .list()
      .filter((bot) => !bot.disabled)
      .map((bot) => {
        const scope = { botId: bot.id, workspaceId: bot.workspaceId };
        const projects = bot.folders.map((folder) => ({
          id: folder.id,
          name: folder.name,
          valid: folders.valid(folder),
        }));
        const valid = new Set(projects.filter((f) => f.valid).map((f) => f.id));
        const runs = storage.runs.list(bot.workspaceId).filter((r) => valid.has(r.projectId));
        const active = new Set([
          "queued",
          "dispatching",
          "running",
          "awaiting_approval",
          "cancelling",
          "unknown",
        ]);
        const runMap = new Map(runs.map((r) => [r.id, r]));
        const denied = new Set<string>();
        for (const approval of storage.approvals.list(bot.workspaceId)) {
          const run = runMap.get(approval.runId);
          if (approval.status === "denied" && run?.executionId === approval.executionId)
            denied.add(approval.runId);
          if (
            !run ||
            approval.status !== "pending" ||
            Date.parse(approval.expiresAt) <= now ||
            run.executionId !== approval.executionId
          )
            continue;
          events.push({
            ...scope,
            id: approval.id,
            title: redactSecrets(approval.summary).slice(0, 160),
            kind: "approval",
            runId: run.id,
            projectId: run.projectId,
            at: approval.expiresAt,
          });
        }
        for (const run of runs) {
          events.push({
            ...scope,
            id: run.id,
            runId: run.id,
            projectId: run.projectId,
            kind: "run",
            taskId: run.taskId,
            title: redactSecrets(run.summary || "").slice(0, 160),
            state:
              denied.has(run.id) && ["succeeded", "failed"].includes(run.status)
                ? "denied"
                : run.status,
            check: run.lastCheck?.status,
            active: active.has(run.status) || run.lastCheck?.status === "running",
            at: run.updatedAt,
          });
        }
        for (const plan of storage.botPlans.list(scope)) {
          if (!plan.paused && valid.has(plan.projectId))
            events.push({
              ...scope,
              id: plan.id,
              title: plan.name,
              projectId: plan.projectId,
              threadId: plan.threadId,
              kind: "plans",
              at: plan.nextAt,
            });
        }
        for (const job of storage.botJobs.list(bot.workspaceId, bot.id)) {
          if (["completed", "cancelled", "paused"].includes(job.status)) continue;
          events.push({
            ...scope,
            id: job.id,
            title: redactSecrets(job.title),
            threadId: job.threadId,
            kind: "jobs",
            state: job.status,
            reviewAt: job.reviewAt ?? undefined,
            at: job.reviewAt ?? job.updatedAt,
          });
        }
        for (const auto of storage.botAutomations.list(bot.workspaceId, bot.id)) {
          if (
            auto.status === "enabled" &&
            auto.schedule.kind !== "event" &&
            (!auto.projectId || valid.has(auto.projectId))
          )
            events.push({
              ...scope,
              id: auto.id,
              title: auto.name,
              threadId: auto.threadId,
              projectId: auto.projectId,
              kind: "automations",
              at: auto.nextAt,
            });
        }
        for (const report of storage.botPlans.reports(scope)) {
          if (valid.has(report.projectId))
            events.push({
              ...scope,
              id: report.id,
              title: report.name,
              projectId: report.projectId,
              threadId: report.threadId,
              kind: "report",
              at: report.completedAt ?? report.startedAt,
            });
        }
        return { ...choice(bot), folders: projects };
      });
    return { bots, events, background: this.options.active() };
  }
  // Only compare local commit IDs and directory metadata. Never traverse
  // untracked files, invoke hooks, fetch missing objects or read file bodies.
  async watchedSnapshot() {
    const { storage, folders } = this.options;
    const tasks = storage.bots
      .list()
      .filter((bot) => !bot.disabled)
      .flatMap((bot) => bot.folders.map((folder) => ({ bot, folder })));
    const revisions = new Map<string, { source: "git" | "directory"; revision?: string }>();
    const key = (workspaceId: string, botId: string, folderId: string) =>
      JSON.stringify([workspaceId, botId, folderId]);
    async function scan() {
      for (let item = tasks.pop(); item; item = tasks.pop()) {
        const { bot, folder } = item;
        const owner = storage.bots.get(bot.workspaceId, bot.id);
        const project = owner?.folders.find(
          (f) => f.id === folder.id && f.rootPath === folder.rootPath,
        );
        if (!owner || owner.disabled || !project || !folders.valid(project)) continue;
        const id = key(bot.workspaceId, bot.id, folder.id);
        revisions.set(id, { source: project.kind });
        try {
          const revision =
            project.kind === "directory"
              ? String((await lstat(project.rootPath)).mtimeMs)
              : (
                  await execute(
                    "git",
                    [
                      "-c",
                      "core.fsmonitor=false",
                      "-c",
                      "core.hooksPath=",
                      "rev-parse",
                      "--verify",
                      "HEAD",
                    ],
                    {
                      cwd: project.rootPath,
                      timeout: 2500,
                      maxBuffer: 512,
                      encoding: "utf8",
                      env: {
                        PATH: process.env.PATH,
                        GIT_NO_LAZY_FETCH: "1",
                        GIT_ALLOW_PROTOCOL: "",
                        GIT_TERMINAL_PROMPT: "0",
                        GIT_CONFIG_NOSYSTEM: "1",
                        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
                      },
                    },
                  )
                ).stdout.trim();
          if (project.kind === "git" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)) continue;
          revisions.set(id, { source: project.kind, revision });
        } catch {
          /* A missing HEAD or unreadable directory has no trustworthy baseline. */
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, scan));
    // Re-evaluate grants after all asynchronous reads, including the first
    // folder scanned if it was unbound while another worker was still busy.
    const snapshot = this.snapshot();
    for (const bot of snapshot.bots) {
      for (const folder of bot.folders) {
        if (folder.valid)
          Object.assign(folder, revisions.get(key(bot.workspaceId, bot.botId, folder.id)));
      }
    }
    return snapshot;
  }
  private resolve(input: BotDeskResult) {
    const { storage, folders } = this.options;
    const bot = storage.bots.get(input.workspaceId, input.botId);
    const run = storage.runs.get(input.runId);
    const folder = bot?.folders.find((f) => f.id === run?.projectId);
    if (
      !bot ||
      bot.disabled ||
      !run ||
      run.workspaceId !== bot.workspaceId ||
      !folder ||
      !folders.valid(folder)
    )
      reject();
    return { run, folder };
  }
  async result(input: BotDeskResult): Promise<BotDeskDetail> {
    const { run, folder } = this.resolve(input);
    const files: BotDeskFile[] = this.options.storage.artifacts
      .list(input.workspaceId)
      .filter((a) => a.runId === run.id)
      .map((a) => ({
        kind: "artifact",
        id: a.id,
        name: a.id,
        digest: a.sha256,
        type: a.mimeType,
        size: a.byteSize,
      }));
    let diff: string | null = null,
      digest: string | null = null;
    if (folder.kind === "git" && run.baseSha && run.worktreePath) {
      try {
        // The registered worktree can have disappeared or been replaced since the run.
        // Never take an output snapshot from the user's checkout or another repository.
        if (
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(run.baseSha) ||
          !(await lstat(join(run.worktreePath, ".git"))).isFile() ||
          (await lstat(run.worktreePath)).isSymbolicLink()
        )
          reject();
        const commonDir = (
          await git(run.worktreePath, ["rev-parse", "--path-format=absolute", "--git-common-dir"])
        )
          .toString()
          .trim();
        if ((await realpath(commonDir)) !== join(folder.rootPath, ".git")) reject();
        const review = await reviewRun(run, folder.rootPath);
        const raw = await git(run.worktreePath, [
          "diff-tree",
          "-r",
          "--raw",
          "-z",
          "--no-abbrev",
          "--no-renames",
          "--diff-filter=AMT",
          run.baseSha,
          review.digest,
          "--",
        ]);
        const parts = raw.toString("utf8").split("\0");
        for (let i = 0; i + 1 < parts.length; i += 2) {
          const [, mode, , oid] = parts[i]!.split(" ");
          const name = parts[i + 1]!;
          if (
            !oid ||
            !/^100(644|755)$/.test(mode ?? "") ||
            !/^[a-f0-9]{40,64}$/.test(oid) ||
            excludedSourcePath.test(name) ||
            /[\0\r\n]/.test(name)
          )
            continue;
          files.push({
            kind: "file",
            id: oid,
            digest: review.digest,
            name,
            type: "git",
            size: null,
          });
        }
        diff = review.diff;
        digest = review.digest;
      } catch {
        /* Keep summary and recorded artifacts available if the worktree has gone away. */
      }
    }
    const { run: latest } = this.resolve(input);
    if (latest.version !== run.version) reject();
    const { storage } = this.options;
    const owner = storage.bots.get(run.workspaceId, input.botId);
    if (!owner || owner.disabled) reject();
    const thread = storage.bots.find(owner, "run_id", run.id)?.threadId;
    const approvals = storage.approvals
      .list(run.workspaceId)
      .filter((a) => a.runId === run.id && a.executionId === run.executionId);
    const checkpoint = storage.checkpoints
      .list(run.workspaceId)
      .filter((c) => c.runId === run.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return {
      recovery: {
        guarded: !!run.retryBlocked,
        model: run.resolvedProfileName ?? run.modelProfile,
        threadId: thread && !storage.bots.archived(owner, thread) ? thread : undefined,
        checkpoint: checkpoint?.commitSha.slice(0, 12),
        approvals: approvals.filter((a) => a.status === "allowed").length,
        denied: approvals.filter((a) => a.status === "denied").length,
        expired: approvals.filter((a) => a.status === "expired").length,
      },
      files: files.slice(0, maxFiles),
      truncated: files.length > maxFiles,
      summary: redactSecrets(run.summary ?? "").slice(0, 65536),
      diff,
      digest,
    };
  }
  async read(input: BotDeskRead) {
    const detail = await this.result(input);
    const file = detail.files.find(
      (f) => f.kind === input.kind && f.id === input.id && f.digest === input.digest,
    );
    if (!file || (file.size ?? 0) > maxBytes) reject();
    const { run } = this.resolve(input);
    const body =
      file.kind === "file" && run.worktreePath
        ? await git(run.worktreePath, ["cat-file", "blob", file.id]).catch(reject)
        : this.options.fsStorage.readArtifactBytes(file.digest);
    if (
      !body ||
      body.length > maxBytes ||
      (file.kind === "artifact" &&
        (body.length !== file.size ||
          createHash("sha256").update(body).digest("hex") !== file.digest))
    )
      reject();
    this.resolve(input);
    return { base64: body.toString("base64") };
  }
}
export function createBotWorkbenchRouter(options: Options, requests: BotChatRequests) {
  const api = implement(coreContract.botWorkbench);
  const service = new BotWorkbenchService(options);

  return api.router({
    snapshot: api.snapshot.handler(({ input }) =>
      input.watchProjects ? service.watchedSnapshot() : service.snapshot(),
    ),
    choices: api.choices.handler(() => service.choices()),
    result: api.result.handler(({ input }) => service.result(input)),
    read: api.read.handler(({ input }) => service.read(input)),
    progress: api.progress.handler(({ input }) => requests.progress(input)),
    stop: api.stop.handler(({ input }) => requests.stop(input)),
    chat: api.chat
      .use(({ next }) => withBotErrors(next))
      .handler(async ({ input }) => {
        const { answer, threadId, answeredBy } = await requests.ask(
          {
            ...input,
            // The floating surface cannot approve scoped tool requests.
            disableExtensions: true,
            projectIds: [],
            smartSearch: false,
          },
          true,
        );
        return { answer, threadId, answeredBy };
      }),
  });
}
