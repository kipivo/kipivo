import { oc, type RouterContractClient } from "@orpc/contract";
import { z } from "zod";

export const socialProvider = z.enum(["github", "google"]);

const authCapabilities = z.object({
  providers: z.array(socialProvider),
  email: z.boolean(),
});

const viewer = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  hasPassword: z.boolean(),
});

const activeSession = z.object({
  id: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  ipAddress: z.string().nullable(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});

const relayTicket = z.object({
  url: z.string(),
  ticket: z.string(),
  expiresAt: z.string(),
});

export const contract = {
  authCapabilities: oc.input(z.void()).output(authCapabilities),
  me: oc.input(z.void()).output(viewer.nullable()),
  sessions: {
    list: oc.errors({ UNAUTHORIZED: {} }).input(z.void()).output(z.array(activeSession)),
    revoke: oc
      .errors({ UNAUTHORIZED: {}, NOT_FOUND: {}, SESSION_REVOCATION_FAILED: {} })
      .input(z.object({ sessionId: z.string().min(1) }))
      .output(z.object({ current: z.boolean() })),
    revokeOthers: oc
      .errors({ UNAUTHORIZED: {} })
      .input(z.void())
      .output(z.object({ count: z.number().int().nonnegative() })),
  },
  account: {
    setPassword: oc
      .errors({ UNAUTHORIZED: {}, BAD_REQUEST: {} })
      .input(z.object({ newPassword: z.string().min(8).max(128) }))
      .output(z.object({ status: z.literal(true) })),
  },
  relay: {
    createTicket: oc
      .errors({ UNAUTHORIZED: {}, SERVICE_UNAVAILABLE: {} })
      .input(z.void())
      .output(relayTicket),
  },
};

export type SocialProvider = z.infer<typeof socialProvider>;
export type AuthCapabilities = z.infer<typeof authCapabilities>;
export type Viewer = z.infer<typeof viewer>;
export type ActiveSession = z.infer<typeof activeSession>;
export type RelayTicket = z.infer<typeof relayTicket>;
export type ApiClient = RouterContractClient<typeof contract>;
