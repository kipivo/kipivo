import type { Db } from "@kipivo/db/factory";
import { pushTokens } from "@kipivo/db/schema";
import { approvalActionCategory, approvalPushChannel, runPushChannel } from "@kipivo/protocol";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { log } from "./observability";
import { evaluateNotificationGate } from "./productivity/notification-gate";
import { getQuiet, isQuiet, saveNotification } from "./productivity/notifications";

const endpoint = "https://exp.host/--/api/v2/push/send";
const tickets = z.object({
  data: z.array(
    z.discriminatedUnion("status", [
      z.object({ status: z.literal("ok") }),
      z.object({ status: z.literal("error"), details: z.object({ error: z.string() }).optional() }),
    ]),
  ),
});

export interface PushOptions {
  redis?: Parameters<typeof evaluateNotificationGate>[0]["redis"];
  database?: string;
  changed?: (workspaceId: string) => Promise<unknown>;
  now?: () => Date;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  accessToken?: string;
  warn?: (
    fields: { event: string; code: string | number } & (
      | { runId: string }
      | { approvalId: string }
      | { botId: string }
    ),
  ) => void;
}

export type Device = Pick<
  typeof pushTokens.$inferSelect,
  "id" | "userId" | "token" | "locale" | "platform"
>;

export function createExpoPush(db: Db, options: PushOptions) {
  const send = options.fetch ?? fetch;
  return async (
    devices: Device[],
    body: string | ((locale: Device["locale"]) => string),
    data: Record<string, string | null>,
    failure: (code: string | number) => void,
    approval?: { actionable: boolean },
    background = false,
  ) => {
    for (let start = 0; start < devices.length; start += 100) {
      const batch = devices.slice(start, start + 100);
      try {
        const response = await send(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            ...(options.accessToken ? { Authorization: `Bearer ${options.accessToken}` } : {}),
          },
          signal: AbortSignal.timeout(5_000),
          body: JSON.stringify(
            batch.map(({ token, locale, platform }) => ({
              to: token,
              ...(!background && {
                title: "Kipivo",
                body: typeof body === "function" ? body(locale) : body,
                sound: "default",
                channelId: approval ? approvalPushChannel : runPushChannel,
                ...(approval?.actionable && { categoryId: approvalActionCategory }),
                ...(approval && platform === "android" && { priority: "high" }),
                ...(approval && platform === "ios" && { interruptionLevel: "time-sensitive" }),
              }),
              ...(background && { priority: "high", _contentAvailable: true, ttl: 120 }),
              data,
            })),
          ),
        });
        if (!response.ok) {
          failure(response.status);
          continue;
        }
        const result = tickets.safeParse(await response.json());
        if (!result.success || result.data.data.length !== batch.length) {
          failure("invalid_tickets");
          continue;
        }
        for (const [index, ticket] of result.data.data.entries()) {
          if (ticket.status === "ok") continue;
          const device = batch[index]!;
          if (ticket.details?.error === "DeviceNotRegistered") {
            await db
              .delete(pushTokens)
              .where(and(eq(pushTokens.id, device.id), eq(pushTokens.userId, device.userId)));
          }
          failure(
            ticket.details?.error === "DeviceNotRegistered"
              ? "device_not_registered"
              : "ticket_error",
          );
        }
      } catch {
        failure("delivery_error");
      }
    }
  };
}

export const deviceFields = {
  id: pushTokens.id,
  userId: pushTokens.userId,
  token: pushTokens.token,
  locale: pushTokens.locale,
  platform: pushTokens.platform,
};

export async function pushAllowed(input: Parameters<typeof evaluateNotificationGate>[0]) {
  const decision = await evaluateNotificationGate(input);
  log("info", "notification_gated", {
    workspace_id: input.workspaceId,
    kind: input.kind,
    disposition: decision.disposition,
    reason: decision.reason,
  });
  return decision.disposition === "deliver_now";
}

export async function noticeDelivery(
  db: Db,
  options: PushOptions,
  notice: Parameters<typeof saveNotification>[1],
  gate: {
    urgent?: boolean;
    silent?: boolean;
    kind?: string;
    content?: string;
    dedupeScope?: string;
  } = {},
) {
  const { urgent, silent, kind = notice.kind, ...reference } = gate;
  const { workspaceId } = notice;
  if (silent) return pushAllowed({ kind, workspaceId, silent: true });
  const owner = await saveNotification(db, notice, options.changed);
  if (!owner?.inserted) return false;
  const now = options.now?.() ?? new Date();
  return pushAllowed({
    ...reference,
    workspaceId,
    kind,
    urgent,
    userId: owner.userId,
    quiet: !urgent && isQuiet(await getQuiet(db, owner.userId), now),
    now,
    redis: options.redis,
    database: options.database,
  });
}
export const consoleBase = (workspaceId: string) => "/console/workspaces/" + workspaceId;
