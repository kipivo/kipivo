import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { relayTicket } from "../schemas.js";

export const relayContract = {
  createTicket: oc
    .meta(
      openapi({
        method: "POST",
        path: "/relay/tickets",
        tags: ["Relay"],
        summary: "Issue a short-lived WebSocket relay ticket",
      }),
    )
    .errors({ UNAUTHORIZED: {}, SERVICE_UNAVAILABLE: {} })
    .output(relayTicket),
};
