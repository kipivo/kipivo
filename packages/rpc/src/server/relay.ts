import { randomUUID } from "node:crypto";
import { relayTicketTtlSeconds, signRelayTicket } from "@kipivo/protocol/relay";
import { api, requireSession } from "./base.js";

export const relayProcedures = {
  createTicket: api.relay.createTicket.handler(async ({ context, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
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
};
