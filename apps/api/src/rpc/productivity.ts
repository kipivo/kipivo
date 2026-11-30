import type { BotServices } from "../bots/records";
import {
  createSnippet,
  listSnippets,
  removeSnippet,
  updateSnippet,
} from "../productivity/snippets";
import {
  getQuiet,
  listNotifications,
  markNotifications,
  saveQuiet,
} from "../productivity/notifications";
import { searchWorkspace } from "../productivity/search";
import type { ProtectedApi } from "./implementers";

export function productivityRoutes(api: ProtectedApi, { db, realtime }: BotServices) {
  return {
    search: {
      query: api.search.query.handler(({ context, input }) =>
        searchWorkspace(db, context.userId, input),
      ),
    },
    snippets: {
      list: api.snippets.list.handler(({ context, input }) =>
        listSnippets(db, context.userId, input.workspaceId),
      ),
      create: api.snippets.create.handler(async ({ context, input }) => {
        const item = await createSnippet(db, context.userId, input);
        await realtime.changed(input.workspaceId);
        return item;
      }),
      update: api.snippets.update.handler(async ({ context, input }) => {
        const item = await updateSnippet(db, context.userId, input);
        await realtime.changed(input.workspaceId);
        return item;
      }),
      remove: api.snippets.remove.handler(async ({ context, input }) => {
        const result = await removeSnippet(db, context.userId, input.workspaceId, input.snippetId);
        await realtime.changed(input.workspaceId);
        return result;
      }),
    },
    notifications: {
      list: api.notifications.list.handler(({ context, input }) =>
        listNotifications(db, context.userId, input),
      ),
      markRead: api.notifications.markRead.handler(async ({ context, input }) => {
        const result = await markNotifications(
          db,
          context.userId,
          input.workspaceId,
          input.notificationId,
        );
        await realtime.changed(input.workspaceId);
        return result;
      }),
      markAllRead: api.notifications.markAllRead.handler(async ({ context, input }) => {
        const result = await markNotifications(db, context.userId, input.workspaceId);
        await realtime.changed(input.workspaceId);
        return result;
      }),
      quietHours: api.notifications.quietHours.handler(({ context }) =>
        getQuiet(db, context.userId),
      ),
      saveQuietHours: api.notifications.saveQuietHours.handler(({ context, input }) =>
        saveQuiet(db, context.userId, input.hours),
      ),
    },
  };
}
