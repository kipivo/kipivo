import {
  listActiveSessions,
  revokeOtherUserSessions,
  revokeUserSession,
} from "@kipivo/auth/server";
import { api, requireSession } from "./base.js";

export const sessionsProcedures = {
  list: api.sessions.list.handler(async ({ context, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    return listActiveSessions(context.db, current.user.id, current.session.id);
  }),
  revoke: api.sessions.revoke.handler(async ({ context, input, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    if (input.sessionId === current.session.id) {
      const response = await context.auth.api.signOut({
        headers: context.headers,
        asResponse: true,
      });
      context.setCookies.push(...response.headers.getSetCookie());
      if (!response.ok) throw errors.SESSION_REVOCATION_FAILED();
      return { current: true };
    }
    const revoked = await revokeUserSession(context.db, current.user.id, input.sessionId);
    if (!revoked) throw errors.NOT_FOUND();
    return { current: false };
  }),
  revokeOthers: api.sessions.revokeOthers.handler(async ({ context, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    const count = await revokeOtherUserSessions(context.db, current.user.id, current.session.id);
    return { count };
  }),
};
