import { createHash, timingSafeEqual } from "node:crypto";
import { id } from "@kipivo/protocol";
import { z } from "zod";

export type ChannelProvider = z.infer<typeof import("@kipivo/protocol").channelProvider>;
export type ChannelAddress = { chatId: string; actorId: string };
export type ChannelMessage = ChannelAddress & {
  type: "message";
  updateId: string;
  label: string | null;
  text: string;
  guestQuestion?: boolean;
  inlineAck?: boolean;
  linkCode?: string;
};
export type ChannelCallback = ChannelAddress & {
  type: "callback";
  updateId: string;
  callbackId: string;
  messageId: string;
  action: { approvalId: string; decision: "approve" | "reject" } | null;
};
export type ChannelUpdate = ChannelMessage | ChannelCallback;
export type ApprovalButtons = { approvalId: string; canApprove: boolean };
export type ChannelFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ChannelAdapter {
  read(request: Request): Promise<ChannelUpdate | Response | null>;
  send(chatId: string, text: string, buttons?: ApprovalButtons): Promise<string>;
  edit(chatId: string, messageId: string, text: string): Promise<void>;
  answer(callback: ChannelCallback, text: string): Promise<Response | undefined>;
  acknowledge?(text?: string): Response;
}

export type ChannelAdapters = Record<ChannelProvider, ChannelAdapter | undefined>;
export class InvalidUpdate extends Error {}
export class InvalidSignature extends Error {}
export class ChannelRequestError extends Error {
  constructor(
    readonly errorCode: number,
    readonly unchanged = false,
  ) {
    super("Channel API request failed");
  }
}

export function digest(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest();
}

export function sameSecret(actual: string | null | undefined, expected: string) {
  return timingSafeEqual(digest(actual ?? ""), digest(expected));
}

export function matchesHex(value: string | null, expected: Buffer) {
  return (
    value?.length === expected.length * 2 &&
    /^[0-9a-f]+$/i.test(value) &&
    timingSafeEqual(Buffer.from(value, "hex"), expected)
  );
}

export function timestampIsRecent(value: string | null) {
  return (
    !!value && /^\d{10}$/.test(value) && Math.abs(Date.now() - Number(value) * 1000) <= 300_000
  );
}

export function action(value: string): ChannelCallback["action"] {
  const [prefix, decision, approvalId, extra] = value.split(":");
  return prefix === "ka" &&
    (decision === "approve" || decision === "reject") &&
    id.safeParse(approvalId).success &&
    approvalId &&
    extra === undefined
    ? { approvalId, decision }
    : null;
}

export const platformId = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/);
export const eventId = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
export const approvalAction = (decision: "approve" | "reject", approvalId: string) =>
  `ka:${decision}:${approvalId}`;
export const channelText = (text: string) => text.replaceAll("\0", "").trim();

export async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new InvalidUpdate();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 128 * 1024) {
        await reader.cancel();
        throw new InvalidUpdate();
      }
      parts.push(value);
    }
    return Buffer.concat(parts, length);
  } finally {
    reader.releaseLock();
  }
}

export function json(value: string | Buffer): unknown {
  try {
    return JSON.parse(value.toString());
  } catch {
    throw new InvalidUpdate();
  }
}

export function clip(text: string, limit: number) {
  return text.length <= limit
    ? text
    : text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "") + "…";
}
