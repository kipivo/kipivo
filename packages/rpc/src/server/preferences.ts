import {
  getUserPreferences,
  resetUserPreferences,
  updateUserPreferences,
} from "@kipivo/db/preferences";
import { api, requireSession } from "./base.js";

export const preferencesProcedures = {
  get: api.preferences.get.handler(async ({ context, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    return getUserPreferences(context.db, current.user.id);
  }),
  update: api.preferences.update.handler(async ({ context, input, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    return updateUserPreferences(context.db, current.user.id, input);
  }),
  reset: api.preferences.reset.handler(async ({ context, errors }) => {
    const current = await requireSession(context, errors.UNAUTHORIZED);
    return resetUserPreferences(context.db, current.user.id);
  }),
};
