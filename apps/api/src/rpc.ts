import { RPCHandler } from "@orpc/server/fetch";
import type { Auth } from "./auth";
import type { BotServices } from "./bots";
import type { ChannelGateway } from "./channels";
import { registerPushToken, unregisterPushToken } from "./push";
import type { NotifyRoutineReport } from "./routine-report";
import { botRoutes } from "./rpc/bots";
import { createImplementers } from "./rpc/implementers";
import { inventoryRoutes } from "./rpc/inventory";
import { runRoutes } from "./rpc/runs";
import { sandboxRoutes } from "./rpc/sandbox";
import type { ComputerService } from "./sandbox/computers";
import type { TakeoverService } from "./sandbox/takeover";

export { authenticateUser } from "./rpc/implementers";

export function createRpcHandler(
  botServices: BotServices,
  auth: Auth,
  channels: ChannelGateway,
  notifyRoutineReport: NotifyRoutineReport,
  computers: ComputerService | undefined,
  takeover: TakeoverService,
) {
  const { db } = botServices;
  const implementers = createImplementers(auth);
  const { impl, protectedApi } = implementers;
  const { bots, messages, routines, ...otherBotRoutes } = botRoutes(
    protectedApi,
    botServices,
    channels,
  );
  const { listEvents, ...taskRunRoutes } = runRoutes(
    protectedApi,
    botServices,
    notifyRoutineReport,
  );
  const router = impl.router({
    bots,
    messages,
    routines,
    ...sandboxRoutes(protectedApi, botServices, computers, takeover),
    ...otherBotRoutes,
    ...inventoryRoutes(implementers, botServices),
    ...taskRunRoutes,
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
    listEvents,
  });
  return new RPCHandler(router);
}
