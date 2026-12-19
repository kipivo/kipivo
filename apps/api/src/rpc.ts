import type { createAuth } from "@kipivo/auth/server";
import { contract } from "@kipivo/contract/api";
import { implement } from "@orpc/server";

type RpcContext = {
  auth: ReturnType<typeof createAuth>;
  headers: Headers;
  setCookies: string[];
};

const api = implement(contract).$context<RpcContext>();

export const router = api.router({
  me: api.me.handler(async ({ context }) => {
    const { headers, response } = await context.auth.api.getSession({
      headers: context.headers,
      returnHeaders: true,
    });
    // Forward renewed and expired cookies when the session is read over RPC.
    context.setCookies.push(...headers.getSetCookie());
    if (!response) return null;
    const { id, name, email } = response.user;
    return { id, name, email };
  }),
});
