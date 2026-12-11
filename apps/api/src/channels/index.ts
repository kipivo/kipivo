import { EntityIdSchema } from "@kipivo/protocol/domain";
import { z } from "zod";

export const ExternalChannelKindSchema = z.enum(["feishu", "slack", "telegram", "bark", "webhook"]);
export type ExternalChannelKind = z.infer<typeof ExternalChannelKindSchema>;

const FORBIDDEN_CONTENT_KEYS = new Set([
  "prompt",
  "diff",
  "code",
  "source",
  "stdout",
  "stderr",
  "command",
  "transcript",
  "body",
]);

export const ZeroContentChannelEventSchema = z
  .object({
    eventKind: z.enum(["approval.requested", "run.completed", "run.failed", "goal.attention"]),
    workspaceId: EntityIdSchema,
    runId: EntityIdSchema.optional(),
    approvalId: EntityIdSchema.optional(),
    taskId: EntityIdSchema.optional(),
    hostLabel: z.string().min(1).max(80),
    sentAt: z.string().min(1),
  })
  .strict();

export type ZeroContentChannelEvent = z.infer<typeof ZeroContentChannelEventSchema>;

export interface ChannelTarget {
  kind: ExternalChannelKind;
  webhookUrl: string;
  /** Required for Telegram (`chat_id`) or optional bearer header token. */
  chatId?: string;
  authToken?: string;
}

export interface ChannelDispatchResult {
  kind: ExternalChannelKind;
  ok: boolean;
  status: number;
  deepLink: string;
}

export function buildZeroContentDeepLink(event: ZeroContentChannelEvent): string {
  if (event.approvalId) {
    return `kipivo://workspace/${encodeURIComponent(event.workspaceId)}/approval/${encodeURIComponent(event.approvalId)}`;
  }
  if (event.runId) {
    return `kipivo://workspace/${encodeURIComponent(event.workspaceId)}/run/${encodeURIComponent(event.runId)}`;
  }
  if (event.taskId) {
    return `kipivo://workspace/${encodeURIComponent(event.workspaceId)}/task/${encodeURIComponent(event.taskId)}`;
  }
  return `kipivo://workspace/${encodeURIComponent(event.workspaceId)}/inbox`;
}

export function validateZeroContentChannelEvent(raw: unknown): ZeroContentChannelEvent {
  if (raw && typeof raw === "object") {
    for (const key of Object.keys(raw as Record<string, unknown>)) {
      if (FORBIDDEN_CONTENT_KEYS.has(key.toLowerCase())) {
        throw new Error(`External channel event violated ADR-001 zero-content rule: "${key}"`);
      }
    }
  }
  return ZeroContentChannelEventSchema.parse(raw);
}

/**
 * Formats an opaque, zero-content notification body for Feishu, Slack, Telegram, Bark, or generic Webhook.
 */
export function formatChannelRequestBody(
  target: ChannelTarget,
  event: ZeroContentChannelEvent,
): Record<string, unknown> {
  const deepLink = buildZeroContentDeepLink(event);
  const title = `Kipivo · ${event.eventKind}`;
  const summary = `Host ${event.hostLabel} · Workspace ${event.workspaceId} (${deepLink})`;

  switch (target.kind) {
    case "feishu":
      return {
        msg_type: "text",
        content: { text: `[${title}] ${summary}` },
      };
    case "slack":
      return {
        text: `*${title}*\n${summary}`,
      };
    case "telegram":
      return {
        ...(target.chatId ? { chat_id: target.chatId } : {}),
        text: `${title}\n${summary}`,
        disable_web_page_preview: true,
      };
    case "bark":
      return {
        title,
        body: `Host ${event.hostLabel} · ${event.workspaceId}`,
        url: deepLink,
        group: "kipivo",
      };
    case "webhook":
      return {
        v: 1,
        zeroContent: true,
        event,
        deepLink,
      };
  }
}

export async function dispatchExternalChannelEvent(options: {
  target: ChannelTarget;
  rawEvent: unknown;
  fetchImpl?: typeof fetch;
}): Promise<ChannelDispatchResult> {
  const event = validateZeroContentChannelEvent(options.rawEvent);
  const deepLink = buildZeroContentDeepLink(event);
  const payload = formatChannelRequestBody(options.target, event);
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(options.target.authToken ? { authorization: `Bearer ${options.target.authToken}` } : {}),
  };

  const res = await fetchFn(options.target.webhookUrl, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  return {
    kind: options.target.kind,
    ok: res.ok,
    status: res.status,
    deepLink,
  };
}
