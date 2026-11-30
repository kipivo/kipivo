import { assertAccountActive, rejectFrozenCredential } from "../auth/frozen";
import { contract } from "@kipivo/protocol";
import { implement, ORPCError } from "@orpc/server";
import type { Auth } from "../auth/auth";

export async function authenticateSession(auth: Auth, headers: Headers) {
  await rejectFrozenCredential(auth, headers);
  const session = await auth.api.getSession({ headers });
  if (!session) throw new ORPCError("UNAUTHORIZED");
  await assertAccountActive(auth, session.user.id);
  return session;
}

export async function authenticateUser(auth: Auth, headers: Headers) {
  return (await authenticateSession(auth, headers)).user.id;
}

export function createImplementers(auth: Auth) {
  const impl = implement(contract).$context<{
    headers: Headers;
    session?: Awaited<ReturnType<typeof authenticateSession>>;
  }>();
  const protectedApi = impl.use(async ({ context, next }) => {
    const { user, session } = context.session ?? (await authenticateSession(auth, context.headers));
    return next({ context: { userId: user.id, sessionId: session.id } });
  });
  return { impl, protectedApi };
}

export type Implementers = ReturnType<typeof createImplementers>;
export type ProtectedApi = Implementers["protectedApi"];
