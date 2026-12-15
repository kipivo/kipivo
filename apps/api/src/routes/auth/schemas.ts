import { z } from "zod";

export const socialProvider = z.enum(["google", "github"]);
const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const desktopStartSchema = z.strictObject({
  provider: socialProvider,
  port: z.number().int().min(1024).max(65535),
  challenge: digest,
  link: z.boolean(),
});
export const desktopExchangeSchema = z.strictObject({ ticket: digest, verifier: digest });
export const unlinkMethodSchema = z.strictObject({ id: z.string().min(1).max(256) });
export const setPasswordSchema = z.strictObject({
  newPassword: z.string().min(8).max(128),
});
export const deleteAccountSchema = z.strictObject({
  confirmEmail: z.string().trim().email(),
  password: z.string().min(1).max(128).optional(),
});
