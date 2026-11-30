import { ORPCError } from "@orpc/server";
import { requireWorkspaceAccess } from "../access";
import { ownedBot, type BotServices } from "../bots/bots";
import type { ComputerService } from "../sandbox/computers";
import type { TakeoverService } from "../sandbox/takeover";
import type { ProtectedApi } from "./implementers";

export function sandboxRoutes(
  protectedApi: ProtectedApi,
  { db, realtime }: BotServices,
  computers: ComputerService | undefined,
  takeover: TakeoverService,
) {
  return {
    sandbox: {
      list: protectedApi.sandbox.list.handler(async ({ context, input }) => {
        if (!computers) {
          await requireWorkspaceAccess(db, context.userId, input.workspaceId);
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
  };
}
