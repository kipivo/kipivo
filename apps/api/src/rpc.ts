import { ORPCError, os, type RouterClient } from "@orpc/server";
import type { createAuth } from "@kipivo/auth/server";

const procedure = os.$context<{ auth: ReturnType<typeof createAuth>; headers: Headers }>();

export const router = {
  me: procedure.handler(async ({ context }) => {
    const session = await context.auth.api.getSession({ headers: context.headers });
    if (!session) throw new ORPCError("UNAUTHORIZED");
    const { id, name, email } = session.user;
    return { id, name, email };
  }),
};

export type ApiClient = RouterClient<typeof router>;
