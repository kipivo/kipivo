import { requireWorkspaceAccess } from "../access";
import { summarizeUsage } from "../agent/limits";
import type { Db } from "@kipivo/db/factory";
import type { accountSettings } from "../settings/account";
import type { createImplementers } from "./implementers";

type ProtectedApi = ReturnType<typeof createImplementers>["protectedApi"];
export function settingsRoutes(
  protectedApi: ProtectedApi,
  db: Db,
  settings: ReturnType<typeof accountSettings>,
) {
  return {
    settings: {
      get: protectedApi.settings.get.handler(({ context, input }) =>
        settings.get(context.userId, input.workspaceId),
      ),
      saveAccount: protectedApi.settings.saveAccount.handler(({ context, input }) =>
        settings.saveAccount(context.userId, input),
      ),
      saveWorkspace: protectedApi.settings.saveWorkspace.handler(({ context, input }) =>
        settings.saveWorkspace(context.userId, input),
      ),
      listCredentials: protectedApi.settings.listCredentials.handler(({ context }) =>
        settings.listCredentials(context.userId),
      ),
      addCredential: protectedApi.settings.addCredential.handler(({ context, input }) =>
        settings.addCredential(context.userId, input),
      ),
      testCredential: protectedApi.settings.testCredential.handler(async ({ context, input }) => {
        await settings.testCredential(context.userId, input.credentialId);
        return {};
      }),
      removeCredential: protectedApi.settings.removeCredential.handler(
        async ({ context, input }) => {
          await settings.removeCredential(context.userId, input.credentialId);
          return {};
        },
      ),
      usage: protectedApi.settings.usage.handler(async ({ context, input }) => {
        await requireWorkspaceAccess(db, context.userId, input.workspaceId);
        return summarizeUsage(db, context.userId, input.workspaceId);
      }),
    },
  };
}
