import { oc } from "@orpc/contract";
import { openapi } from "@orpc/openapi";
import { userPreferences, userPreferencesUpdate } from "../schemas.js";

export const preferencesContract = {
  get: oc
    .meta(
      openapi({
        method: "GET",
        path: "/preferences",
        tags: ["Preferences"],
        summary: "Get synced user preferences",
      }),
    )
    .errors({ UNAUTHORIZED: {} })
    .output(userPreferences),
  update: oc
    .meta(
      openapi({
        method: "PATCH",
        path: "/preferences",
        tags: ["Preferences"],
        summary: "Update synced user preferences",
      }),
    )
    .errors({ UNAUTHORIZED: {}, BAD_REQUEST: {} })
    .input(userPreferencesUpdate)
    .output(userPreferences),
  reset: oc
    .meta(
      openapi({
        method: "POST",
        path: "/preferences/reset",
        tags: ["Preferences"],
        summary: "Reset synced user preferences to defaults",
      }),
    )
    .errors({ UNAUTHORIZED: {} })
    .output(userPreferences),
};
