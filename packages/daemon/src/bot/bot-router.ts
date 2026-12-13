import { implement } from "@orpc/server";
import { coreContract } from "@kipivo/contract/core";
import type { BotFolderPort, BotService, ClockPort } from "@kipivo/core";
import type { BotStorageSlice } from "@kipivo/storage";
import type { BotConsultations } from "./bot-consult.js";
import type { BotChatRequests } from "./bot-chat-requests.js";
import { withBotErrors } from "../shared/bot-errors.js";
import { readSource } from "./bot-search.js";
export function createBotRouter({
  storage,
  botService,
  clock,
  folders,
  comparisons,
  chatRequests,
}: {
  storage: Pick<BotStorageSlice, "bots" | "runs">;
  botService: BotService;
  clock: ClockPort;
  folders: BotFolderPort;
  comparisons: BotConsultations;
  chatRequests: BotChatRequests;
}) {
  const botRoutes = implement(coreContract).bots.use(({ next }) => withBotErrors(next));
  return {
    list: botRoutes.list.handler(({ input }) => storage.bots.list(input.workspaceId)),
    create: botRoutes.create.handler(({ input }) => botService.create(input)),
    update: botRoutes.update.handler(({ input }) => botService.update(input)),
    bindFolder: botRoutes.bindFolder.handler(({ input }) => botService.bind(input)),
    access: botRoutes.access.handler(({ input }) => botService.access(input)),
    unbind: botRoutes.unbind.handler(({ input }) => botService.unbind(input)),
    remember: botRoutes.remember.handler(({ input }) => botService.remember(input)),
    threads: botRoutes.threads.handler(({ input }) =>
      storage.bots.threads(botService.resolve(input)),
    ),
    history: botRoutes.history.handler(({ input }) => botService.history(input)),
    progress: botRoutes.progress.handler(({ input }) => {
      botService.resolve(input);
      return chatRequests.progress(input);
    }),
    stop: botRoutes.stop.handler(({ input }) => chatRequests.stop(input)),
    brief: botRoutes.brief.handler(({ input }) => {
      const bot = botService.resolve(input);
      const allowed = new Set(bot.folders.filter((f) => folders.valid(f)).map((f) => f.id));
      const observedAt = clock.nowIso();
      const since = Date.parse(input.since);
      const runs = storage.runs
        .list(bot.workspaceId)
        .filter((r) => allowed.has(r.projectId))
        .sort(
          (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id.localeCompare(a.id),
        );
      const active = (r: (typeof runs)[number]) =>
        ["queued", "dispatching", "running", "awaiting_approval", "cancelling", "unknown"].includes(
          r.status,
        ) || r.lastCheck?.status === "running";
      const changed = runs.filter((r) => Date.parse(r.updatedAt) >= since);
      const index = input.before ? changed.findIndex((r) => r.id === input.before) + 1 : 0;
      if (input.before && !index) throw Error("BOT_REQUEST_CONFLICT");
      const page = changed.slice(index, index + 50);
      return {
        observedAt,
        active: runs.filter(active).length,
        attention: runs.filter(
          (r) =>
            r.status === "awaiting_approval" ||
            r.status === "unknown" ||
            (Date.parse(r.updatedAt) >= since &&
              (["failed", "interrupted"].includes(r.status) || r.lastCheck?.status === "failed")),
        ).length,
        completed: changed.filter((r) => !active(r)).length,
        next: changed.length > index + page.length ? page.at(-1)!.id : null,
        changes: page.map((r) => ({
          runId: r.id,
          projectId: r.projectId,
          updatedAt: r.updatedAt,
          status: r.status,
          check: r.lastCheck?.status,
          guarded: !!r.retryBlocked,
        })),
      };
    }),
    consultPreview: botRoutes.consultPreview.handler(({ input }) => comparisons.preview(input)),
    consult: botRoutes.consult.handler(({ input }) => comparisons.compare(input)),
    stopConsult: botRoutes.stopConsult.handler(({ input }) => comparisons.stop(input)),
    ask: botRoutes.ask.handler(({ input }) => chatRequests.ask(input, true)),
    source: botRoutes.source.handler(async ({ input }) => {
      const bot = botService.resolve(input);
      const ref = storage.bots.find(bot, "id", input.turnId)?.references[input.index];
      const project = bot.folders.find((p) => p.id === ref?.projectId);
      if (!ref || !project || !folders.valid(project)) throw new Error("BOT_SOURCE_CHANGED");
      const result = await readSource(project, ref).catch(() => {
        throw new Error("BOT_SOURCE_CHANGED");
      });
      if (
        !botService.resolve(input).folders.some((p) => p.id === project.id) ||
        !folders.valid(project)
      )
        throw new Error("BOT_SOURCE_CHANGED");
      return result;
    }),
    execute: botRoutes.execute.handler(({ input }) => botService.execute(input)),
  };
}
