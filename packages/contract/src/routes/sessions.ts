import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { activeSession } from "../schemas.js";

export const sessionsContract = {
  list: oc
    .meta(
      openapi({
        method: "GET",
        path: "/sessions",
        tags: ["Sessions"],
        summary: "List active sessions for the current account",
      }),
    )
    .errors({ UNAUTHORIZED: {} })
    .output(z.array(activeSession)),
  revoke: oc
    .meta(
      openapi({
        method: "DELETE",
        path: "/sessions/{sessionId}",
        tags: ["Sessions"],
        summary: "Revoke an active session",
      }),
    )
    .errors({ UNAUTHORIZED: {}, NOT_FOUND: {}, SESSION_REVOCATION_FAILED: {} })
    .input(z.object({ sessionId: z.string().min(1) }))
    .output(z.object({ current: z.boolean() })),
  revokeOthers: oc
    .meta(
      openapi({
        method: "POST",
        path: "/sessions/revoke-others",
        tags: ["Sessions"],
        summary: "Revoke all other active sessions",
      }),
    )
    .errors({ UNAUTHORIZED: {} })
    .output(z.object({ count: z.number().int().nonnegative() })),
};
