import { summarizeWorkspaceUsage } from "./usage/summary";
import type { StripeBilling } from "./billing/stripe";
import { productivityRoutes } from "./rpc/productivity";
import { ORPCError } from "@orpc/server";
import { deleteLibraryFile, listLibraryFiles } from "./storage/library";
import { audit } from "./observability";
import { accountRoutes } from "./rpc/account";
import { settingsRoutes } from "./rpc/settings";
import type { accountSettings } from "./settings/account";
import { RPCHandler } from "@orpc/server/fetch";
import type { Auth } from "./auth/auth";
import type { BotServices } from "./bots/bots";
import type { createWebhooks } from "./channels/webhooks";
import type { ChannelGateway } from "./channels";
import type { IntegrationTransport } from "./integrations/network";
import type { integrationRegistry } from "./integrations/registry";
import { registerPushToken, unregisterPushToken } from "./push";
import type { NotifyRoutineReport } from "./routines/routine-report";
import { botRoutes } from "./rpc/bots";
import { createImplementers } from "./rpc/implementers";
import { workspaceRoutes } from "./rpc/workspaces";
import { inventoryRoutes } from "./rpc/inventory";
import { runRoutes } from "./rpc/runs";
import { sandboxRoutes } from "./rpc/sandbox";
import type { ComputerService } from "./sandbox/computers";
import type { TakeoverService } from "./sandbox/takeover";

import { createPromptLinks } from "./prompt-links";

export { authenticateSession, authenticateUser } from "./rpc/implementers";

export function createRpcHandler(
  botServices: BotServices,
  auth: Auth,
  channels: ChannelGateway,
  notifyRoutineReport: NotifyRoutineReport,
  computers: ComputerService | undefined,
  takeover: TakeoverService,
  mcp: ReturnType<typeof integrationRegistry>,
  settings: ReturnType<typeof accountSettings>,
  account: Parameters<typeof accountRoutes>[3],
  skillTransport: IntegrationTransport | undefined,
  webhooks: ReturnType<typeof createWebhooks>,
  workspaceOptions: Parameters<typeof workspaceRoutes>[2],
  credentialsSecret: string,
  billing?: StripeBilling,
) {
  const { db } = botServices;
  const implementers = createImplementers(auth);
  const { impl, protectedApi } = implementers;
  const { bots, messages, routines, ...otherBotRoutes } = botRoutes(
    protectedApi,
    botServices,
    channels,
    skillTransport,
  );
  const { listEvents, ...taskRunRoutes } = runRoutes(
    protectedApi,
    botServices,
    notifyRoutineReport,
  );
  const router = impl.router({
    account: accountRoutes(protectedApi, db, auth, account),
    ...settingsRoutes(protectedApi, db, settings),
    ...productivityRoutes(protectedApi, botServices),
    mcp: {
      list: protectedApi.mcp.list.handler(({ context, input }) =>
        mcp.list(context.userId, input.workspaceId),
      ),
      connect: protectedApi.mcp.connect.handler(async ({ context, input }) => {
        const server = await mcp.connect(context.userId, input);
        audit("mcp_credential_changed", { user_id: context.userId, server_id: server.id });
        return server;
      }),
      save: protectedApi.mcp.save.handler(async ({ context, input }) => {
        const server = await mcp.save(context.userId, input);
        if (input.headers !== undefined)
          audit("mcp_credential_changed", { user_id: context.userId, server_id: server.id });
        return server;
      }),
      remove: protectedApi.mcp.remove.handler(async ({ context, input }) => {
        await mcp.remove(context.userId, input.serverId);
        return {};
      }),
      capabilities: protectedApi.mcp.capabilities.handler(({ context, input }) =>
        mcp.capabilities(context.userId, input.botId),
      ),
      setCapability: protectedApi.mcp.setCapability.handler(async ({ context, input }) => {
        await mcp.setCapability(context.userId, input);
        return {};
      }),
      discover: protectedApi.mcp.discover.handler(({ context, input }) =>
        mcp.discover(context.userId, input.serverId),
      ),
    },
    usage: {
      summary: protectedApi.usage.summary.handler(({ context, input }) =>
        summarizeWorkspaceUsage(
          db,
          context.userId,
          input.workspaceId,
          input.period ?? "month",
          input.dimension ?? "bot",
        ),
      ),
    },
    billing: {
      overview: protectedApi.billing.overview.handler(
        ({ context, input }) =>
          billing?.overview(context.userId, input.workspaceId) ?? { enabled: false as const },
      ),
      checkout: protectedApi.billing.checkout.handler(async ({ context, input }) => {
        if (!billing) throw new ORPCError("NOT_FOUND");
        return billing.checkout(context.userId, input.workspaceId, input.offer);
      }),
      portal: protectedApi.billing.portal.handler(async ({ context, input }) => {
        if (!billing) throw new ORPCError("NOT_FOUND");
        return billing.portal(context.userId, input.workspaceId);
      }),
    },
    files: {
      list: protectedApi.files.list.handler(({ context, input }) =>
        listLibraryFiles(db, context.userId, input),
      ),
      delete: protectedApi.files.delete.handler(async ({ context, input }) => {
        if (!account.storage) throw new ORPCError("SERVICE_UNAVAILABLE");
        await deleteLibraryFile(db, account.storage, context.userId, input);
        await botServices.realtime.changed(input.workspaceId);
        return {};
      }),
    },
    webhooks: {
      list: protectedApi.webhooks.list.handler(({ context, input }) =>
        webhooks.list(context.userId, input),
      ),
      create: protectedApi.webhooks.create.handler(({ context, input }) =>
        webhooks.create(context.userId, input),
      ),
      update: protectedApi.webhooks.update.handler(({ context, input }) =>
        webhooks.update(context.userId, input),
      ),
      rotate: protectedApi.webhooks.rotate.handler(({ context, input }) =>
        webhooks.rotate(context.userId, input),
      ),
      configureIssues: protectedApi.webhooks.configureIssues.handler(({ context, input }) =>
        webhooks.configureIssues(context.userId, input),
      ),
      deliveries: protectedApi.webhooks.deliveries.handler(({ context, input }) =>
        webhooks.deliveries(context.userId, input),
      ),
    },
    bots,
    messages,
    routines,
    ...sandboxRoutes(protectedApi, botServices, computers, takeover),
    ...otherBotRoutes,
    workspaces: workspaceRoutes(protectedApi, botServices, workspaceOptions),
    ...inventoryRoutes(implementers, botServices, createPromptLinks(db, credentialsSecret)),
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
