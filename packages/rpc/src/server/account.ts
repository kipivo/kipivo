import {
  deleteUserAccount,
  FRESH_DELETE_MAX_AGE_MS,
  hasCredentialPassword,
  verifyUserPassword,
} from "@kipivo/auth/server";
import { api, requireSession } from "./base.js";

export const accountProcedures = {
  setPassword: api.account.setPassword.handler(async ({ context, input, errors }) => {
    await requireSession(context, errors.UNAUTHORIZED);
    try {
      await context.auth.api.setPassword({
        headers: context.headers,
        body: { newPassword: input.newPassword },
      });
    } catch {
      throw errors.BAD_REQUEST();
    }
    return { status: true as const };
  }),
  delete: api.account.delete.handler(async ({ context, input, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    if (input.confirmEmail.trim().toLowerCase() !== current.user.email.trim().toLowerCase()) {
      throw errors.BAD_REQUEST();
    }
    const hasPassword = await hasCredentialPassword(context.db, current.user.id);
    if (hasPassword) {
      if (
        !input.password ||
        !(await verifyUserPassword(context.db, current.user.id, input.password))
      ) {
        throw errors.INVALID_PASSWORD();
      }
    } else {
      // Passwordless OAuth/magic-link accounts require a recently issued session to delete.
      const createdAtMs = new Date(current.session.createdAt).getTime();
      if (!Number.isFinite(createdAtMs) || Date.now() - createdAtMs > FRESH_DELETE_MAX_AGE_MS) {
        throw errors.UNAUTHORIZED();
      }
    }
    const signOutResponse = await context.auth.api.signOut({
      headers: context.headers,
      asResponse: true,
    });
    context.setCookies.push(...signOutResponse.headers.getSetCookie());
    const deleted = await deleteUserAccount(context.db, current.user.id, current.user.email);
    if (!deleted) throw errors.UNAUTHORIZED();
    return { status: true as const };
  }),
};
