import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";

export const accountContract = {
  setPassword: oc
    .meta(
      openapi({
        method: "POST",
        path: "/account/password",
        tags: ["Account"],
        summary: "Set a password for an OAuth-only account",
      }),
    )
    .errors({ UNAUTHORIZED: {}, BAD_REQUEST: {} })
    .input(z.object({ newPassword: z.string().min(8).max(128) }))
    .output(z.object({ status: z.literal(true) })),
  delete: oc
    .meta(
      openapi({
        method: "POST",
        path: "/account/delete",
        tags: ["Account"],
        summary: "Permanently delete the current account",
      }),
    )
    .errors({ UNAUTHORIZED: {}, BAD_REQUEST: {}, INVALID_PASSWORD: {} })
    .input(
      z.object({
        confirmEmail: z.string().trim().min(1).max(320),
        password: z.string().max(128).optional(),
      }),
    )
    .output(z.object({ status: z.literal(true) })),
};
