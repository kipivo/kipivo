import { ORPCError } from "@orpc/server";
import { isAPIError } from "better-auth/api";
import type { Auth } from "../auth/auth";
import { deleteAccount, hasPassword } from "../auth/delete-account";
import { listSessions, revokeOtherSessions, revokeSession } from "../auth/sessions";
import type { Db } from "../db";
import { audit } from "../observability";
import type { StorageAdapter } from "../storage/adapter";
import type { ProtectedApi } from "./implementers";

export function accountRoutes(
  api: ProtectedApi,
  db: Db,
  auth: Auth,
  options: {
    revoke: (id: string) => Promise<unknown>;
    storage?: StorageAdapter;
  },
) {
  return {
    security: api.account.security.handler(async ({ context }) => ({
      hasPassword: await hasPassword(db, context.userId),
    })),
    listSessions: api.account.listSessions.handler(({ context }) =>
      listSessions(db, context.userId, context.sessionId),
    ),
    revokeSession: api.account.revokeSession.handler(async ({ context, input }) => {
      await revokeSession(db, context.userId, input.sessionId);
      return {};
    }),
    revokeOtherSessions: api.account.revokeOtherSessions.handler(async ({ context }) => {
      await revokeOtherSessions(db, context.userId, context.sessionId);
      return {};
    }),
    changePassword: api.account.changePassword.handler(async ({ context, input }) => {
      try {
        await auth.api.changePassword({
          headers: context.headers,
          body: {
            currentPassword: input.currentPassword,
            newPassword: input.newPassword,
            revokeOtherSessions: false,
          },
        });
      } catch (error) {
        if (isAPIError(error) && error.statusCode < 500) throw new ORPCError("BAD_REQUEST");
        throw error;
      }
      if (input.revokeOtherSessions)
        await revokeOtherSessions(db, context.userId, context.sessionId);
      audit("password_changed", { user_id: context.userId });
      return {};
    }),
    delete: api.account.delete.handler(async ({ context, input }) => {
      await deleteAccount(
        db,
        auth,
        context.userId,
        input.password,
        options.revoke,
        options.storage,
      );
      return {};
    }),
  };
}
