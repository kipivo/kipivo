import { and, eq, ne } from "drizzle-orm";
import { ORPCError } from "@orpc/server";
import { isAPIError } from "better-auth/api";
import {
  consumePasskeyProof,
  finishPasskeyProof,
  preparePasskeyManagement,
  startPasskeyProof,
  verifyPasswordFactor,
} from "../auth/step-up";
import { account, session, user, twoFactor } from "@kipivo/db/schema/auth";
import type { Auth } from "../auth/auth";
import { deleteAccount, hasPassword } from "../auth/delete-account";
import { listSessions, revokeOtherSessions, revokeSession } from "../auth/sessions";
import type { Db } from "@kipivo/db/factory";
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
    baseUrl: string;
  },
) {
  const site = new URL(options.baseUrl);
  return {
    security: api.account.security.handler(async ({ context }) => {
      const [accountState] = await db
        .select({ enabled: user.twoFactorEnabled })
        .from(user)
        .where(eq(user.id, context.userId));
      const hasCredential = await hasPassword(db, context.userId);
      return {
        hasPassword: hasCredential,
        ...(accountState?.enabled && { twoFactorEnabled: true }),
      };
    }),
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
    startPasskeyProof: api.account.startPasskeyProof.handler(({ context, input }) =>
      startPasskeyProof(db, site.hostname, context, input.action),
    ),
    finishPasskeyProof: api.account.finishPasskeyProof.handler(({ context, input }) =>
      finishPasskeyProof(db, site, context, input),
    ),
    preparePasskeyManagement: api.account.preparePasskeyManagement.handler(({ context, input }) =>
      preparePasskeyManagement(db, auth, context, input),
    ),
    disableTwoFactor: api.account.disableTwoFactor.handler(
      async ({ context, input: { proof } }) => {
        const passwordHash =
          proof.kind !== "passkey" && (await verifyPasswordFactor(db, auth, context, proof));
        await db.transaction(async (tx) => {
          const [actor] = await tx
            .select({ enabled: user.twoFactorEnabled })
            .from(user)
            .where(eq(user.id, context.userId))
            .for("update");
          if (!actor?.enabled) throw new ORPCError("CONFLICT");
          if (proof.kind === "passkey")
            await consumePasskeyProof(tx, context, "disable_2fa", proof.token);
          else {
            const [credential] = await tx
              .select({ password: account.password })
              .from(account)
              .where(and(eq(account.userId, context.userId), eq(account.providerId, "credential")))
              .for("update");
            if (!passwordHash || credential?.password !== passwordHash)
              throw new ORPCError("FORBIDDEN");
          }
          await tx
            .update(user)
            .set({ twoFactorEnabled: false, updatedAt: new Date() })
            .where(eq(user.id, context.userId));
          await tx.delete(twoFactor).where(eq(twoFactor.userId, context.userId));
          await tx
            .delete(session)
            .where(and(eq(session.userId, context.userId), ne(session.id, context.sessionId)));
        });
        audit("two_factor_disabled", { user_id: context.userId });
        return {};
      },
    ),
    delete: api.account.delete.handler(async ({ context, input }) => {
      await deleteAccount(db, auth, context, input, options.revoke, options.storage);
      return {};
    }),
  };
}
