import { z } from "zod";
import { id, label } from "./run";

export const computerScope = z.enum(["team", "private"]);
export const computerState = z.enum(["suspended", "starting", "running", "failed"]);
export const sandboxComputer = z.strictObject({
  id,
  workspaceId: id,
  botId: id.nullable(),
  scope: computerScope,
  name: label,
  provider: z.enum(["docker", "fly"]),
  state: computerState,
  lastActiveAt: z.iso.datetime().nullable(),
});
export const configureSandboxComputer = z.strictObject({
  botId: id,
  scope: z.enum(["local", ...computerScope.options]),
});

export const takeoverReason = z.enum(["login", "captcha", "passkey", "payment"]);
const coordinate = z.number().int().min(0).max(4095);
const scrollDelta = z.number().int().min(-2048).max(2048);
export const browserInput = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("click"), x: coordinate, y: coordinate }),
  z.strictObject({
    type: z.literal("type"),
    text: z
      .string()
      .min(1)
      .max(2000)
      .refine((text) => !text.includes("\0")),
  }),
  z.strictObject({
    type: z.literal("key"),
    key: z.enum([
      "Enter",
      "Tab",
      "Escape",
      "Backspace",
      "Delete",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Space",
    ]),
  }),
  z.strictObject({
    type: z.literal("scroll"),
    x: coordinate,
    y: coordinate,
    deltaX: scrollDelta,
    deltaY: scrollDelta,
  }),
]);
export const takeoverLease = z.strictObject({ approvalId: id, leaseId: z.uuid() });
export const takeoverLeaseState = z.strictObject({
  leaseId: z.uuid(),
  expiresAt: z.iso.datetime(),
});
export const browserFrame = z.strictObject({
  image: z
    .string()
    .min(1)
    .max(2_000_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
});
export type BrowserInput = z.infer<typeof browserInput>;
export type SandboxComputer = z.infer<typeof sandboxComputer>;
