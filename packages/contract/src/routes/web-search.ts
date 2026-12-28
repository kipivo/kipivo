import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { webSearchInput, webSearchResponse } from "../schemas.js";

export const webSearchContract = {
  search: oc
    .meta(
      openapi({
        method: "POST",
        path: "/web-search",
        tags: ["Web Search"],
        summary: "Search the web with the configured provider credential",
      }),
    )
    .errors({
      UNAUTHORIZED: {},
      BAD_REQUEST: {},
      SERVICE_UNAVAILABLE: {},
      TOO_MANY_REQUESTS: {},
    })
    .input(webSearchInput)
    .output(webSearchResponse),
};
