import { contract } from "@kipivo/protocol";
import { implement, ORPCError } from "@orpc/server";
import type { Auth } from "../auth/auth";

export async function authenticateUser(auth: Auth, headers: Headers) {
  const session = await auth.api.getSession({ headers });
  if (!session) throw new ORPCError("UNAUTHORIZED");
  return session.user.id;
}

export function createImplementers(auth: Auth) {
  const impl = implement(contract).$context<{ headers: Headers }>();
  const protectedApi = impl.use(async ({ context, next }) => {
    const userId = await authenticateUser(auth, context.headers);
    return next({ context: { userId } });
  });
  return { impl, protectedApi };
}

export type Implementers = ReturnType<typeof createImplementers>;
export type ProtectedApi = Implementers["protectedApi"];
