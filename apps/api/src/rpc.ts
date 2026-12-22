import { randomUUID } from "node:crypto";
import {
  hasCredentialPassword,
  listActiveSessions,
  revokeOtherUserSessions,
  revokeUserSession,
  type createAuth,
} from "@kipivo/auth/server";
import { contract, type AuthCapabilities } from "@kipivo/contract/api";
import type { Database } from "@kipivo/db";
import { relayTicketTtlSeconds, signRelayTicket } from "@kipivo/protocol/relay";
import { implement } from "@orpc/server";
import type { RelayConfig } from "./env.js";

export type RpcContext = {
  auth: ReturnType<typeof createAuth>;
  db: Database;
  capabilities: AuthCapabilities;
  relay?: RelayConfig;
  headers: Headers;
  setCookies: string[];
};

const api = implement(contract).$context<RpcContext>();

async function readSession(context: RpcContext) {
  const { headers, response } = await context.auth.api.getSession({
    headers: context.headers,
    returnHeaders: true,
  });
  // Forward renewed and expired cookies when the session is read over RPC.
  context.setCookies.push(...headers.getSetCookie());
  return response;
}

export const router = api.router({
  authCapabilities: api.authCapabilities.handler(({ context }) => context.capabilities),
  me: api.me.handler(async ({ context }) => {
    const current = await readSession(context);
    if (!current) return null;
    const { id, name, email, emailVerified } = current.user;
    const hasPassword = await hasCredentialPassword(context.db, id);
    return { id, name, email, emailVerified, hasPassword };
  }),
  sessions: {
    list: api.sessions.list.handler(async ({ context, errors }) => {
      const current = await readSession(context);
      if (!current) throw errors.UNAUTHORIZED();
      return listActiveSessions(context.db, current.user.id, current.session.id);
    }),
    revoke: api.sessions.revoke.handler(async ({ context, input, errors }) => {
      const current = await readSession(context);
      if (!current) throw errors.UNAUTHORIZED();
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
      const current = await readSession(context);
      if (!current) throw errors.UNAUTHORIZED();
      const count = await revokeOtherUserSessions(context.db, current.user.id, current.session.id);
      return { count };
    }),
  },
  account: {
    setPassword: api.account.setPassword.handler(async ({ context, input, errors }) => {
      const current = await readSession(context);
      if (!current) throw errors.UNAUTHORIZED();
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
  },
  relay: {
    createTicket: api.relay.createTicket.handler(async ({ context, errors }) => {
      const current = await readSession(context);
      if (!current) throw errors.UNAUTHORIZED();
      if (!context.relay) throw errors.SERVICE_UNAVAILABLE();
      const iat = Math.floor(Date.now() / 1000);
      const exp = iat + relayTicketTtlSeconds;
      const ticket = await signRelayTicket(
        {
          v: 1,
          jti: randomUUID(),
          sub: current.user.id,
          role: "web",
          iat,
          exp,
        },
        context.relay.ticketSecret,
      );
      return {
        url: `${context.relay.url}/ws`,
        ticket,
        expiresAt: new Date(exp * 1000).toISOString(),
      };
    }),
  },
});
