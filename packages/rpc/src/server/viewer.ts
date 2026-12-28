import { hasCredentialPassword } from "@kipivo/auth/server";
import { api, readSession } from "./base.js";

export const capabilities = api.capabilities.handler(({ context }) => context.capabilities);
export const authCapabilities = api.authCapabilities.handler(({ context }) => {
  const { providers, email } = context.capabilities;
  return { providers, email };
});

export const me = api.me.handler(async ({ context }) => {
  const current = await readSession(context);
  if (!current) return null;
  const { id, name, email, emailVerified, createdAt } = current.user;
  const hasPassword = await hasCredentialPassword(context.db, id);
  return {
    id,
    name,
    email,
    emailVerified,
    hasPassword,
    createdAt:
      createdAt instanceof Date ? createdAt.toISOString() : new Date(createdAt).toISOString(),
  };
});
