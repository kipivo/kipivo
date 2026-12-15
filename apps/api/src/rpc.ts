import { ORPCError, os, type RouterClient } from "@orpc/server";
import type { createAuth } from "@kipivo/auth/server";

export type RpcContext = {
  auth: ReturnType<typeof createAuth>;
  headers: Headers;
  setCookies: string[];
};

const procedure = os.$context<RpcContext>();

const authenticated = procedure.use(async ({ context, next }) => {
  const { headers, response } = await context.auth.api.getSession({
    headers: context.headers,
    returnHeaders: true,
  });
  context.setCookies.push(...headers.getSetCookie());
  if (!response) throw new ORPCError("UNAUTHORIZED");
  return next({ context: { session: response } });
});

export const router = {
  me: authenticated.handler(({ context }) => {
    const { id, name, email } = context.session.user;
    return { id, name, email };
  }),
};

export type ApiClient = RouterClient<typeof router>;
