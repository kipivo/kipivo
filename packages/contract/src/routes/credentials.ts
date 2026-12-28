import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { z } from "zod";
import { providerCredential, providerCredentialRemove, providerCredentialSet } from "../schemas.js";

export const credentialsContract = {
  list: oc
    .meta(
      openapi({
        method: "GET",
        path: "/credentials",
        tags: ["Credentials"],
        summary: "List configured provider credential metadata",
      }),
    )
    .errors({ UNAUTHORIZED: {}, SERVICE_UNAVAILABLE: {} })
    .output(providerCredential.array()),
  set: oc
    .meta(
      openapi({
        method: "POST",
        path: "/credentials",
        tags: ["Credentials"],
        summary: "Store an encrypted provider credential",
      }),
    )
    .errors({ UNAUTHORIZED: {}, BAD_REQUEST: {}, SERVICE_UNAVAILABLE: {} })
    .input(providerCredentialSet)
    .output(providerCredential),
  remove: oc
    .meta(
      openapi({
        method: "DELETE",
        path: "/credentials",
        tags: ["Credentials"],
        summary: "Remove a provider credential",
      }),
    )
    .errors({ UNAUTHORIZED: {}, SERVICE_UNAVAILABLE: {} })
    .input(providerCredentialRemove)
    .output(providerCredentialRemove.extend({ status: z.literal(true) })),
};
