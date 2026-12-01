import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import {
  verifyAuthenticationResponse,
  type AuthenticationResponseJSON,
} from "@simplewebauthn/server";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, like, lte } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { account, passkey, verification } from "@kipivo/db/schema";
import type { Auth } from "./auth";

type Action = RpcInput["account"]["startPasskeyProof"]["action"];
type Actor = { userId: string; sessionId: string; headers: Headers };
const secret = () => randomBytes(32).toString("base64url");
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const lifetimeMs = 120_000;
const namespace = "kipivo:passkey:";
const bound = (actor: Actor, action: Action) => `${actor.sessionId}:${actor.userId}:${action}`;

async function record(tx: Db | Tx, key: string, value: string, now = new Date()) {
  await tx.insert(verification).values({
    id: Bun.randomUUIDv7(),
    identifier: namespace + key,
    value,
    expiresAt: new Date(now.getTime() + lifetimeMs),
    createdAt: now,
    updatedAt: now,
  });
}

async function consume(tx: Db | Tx, key: string, value: string) {
  const [row] = await tx
    .delete(verification)
    .where(
      and(
        eq(verification.identifier, namespace + key),
        eq(verification.value, value),
        gt(verification.expiresAt, new Date()),
      ),
    )
    .returning({ id: verification.id });
  if (!row) throw new ORPCError("FORBIDDEN");
}

export async function startPasskeyProof(db: Db, rpId: string, actor: Actor, action: Action) {
  const rows = await db
    .select({ id: passkey.credentialID })
    .from(passkey)
    .where(eq(passkey.userId, actor.userId));
  if (!rows.length) throw new ORPCError("FORBIDDEN");
  const challenge = secret();
  await db.transaction(async (tx) => {
    await tx
      .delete(verification)
      .where(
        and(
          like(verification.identifier, namespace + "%"),
          lte(verification.expiresAt, new Date()),
        ),
      );
    await record(tx, "challenge:" + digest(challenge), bound(actor, action));
  });
  return {
    challenge,
    rpId,
    timeout: lifetimeMs,
    userVerification: "required" as const,
    allowCredentials: rows.map(({ id }) => ({ id, type: "public-key" as const })),
  };
}

export async function finishPasskeyProof(
  db: Db,
  site: URL,
  actor: Actor,
  { action, challenge, response }: RpcInput["account"]["finishPasskeyProof"],
) {
  return db.transaction(async (tx) => {
    await consume(tx, "challenge:" + digest(challenge), bound(actor, action));
    const [row] = await tx
      .select()
      .from(passkey)
      .where(and(eq(passkey.userId, actor.userId), eq(passkey.credentialID, response.id)))
      .for("update");
    if (!row) throw new ORPCError("FORBIDDEN");
    const verified = await verifyAuthenticationResponse({
      response: response as unknown as AuthenticationResponseJSON,
      expectedChallenge: challenge,
      expectedOrigin: site.origin,
      expectedRPID: site.hostname,
      requireUserVerification: true,
      credential: {
        id: row.credentialID,
        publicKey: Buffer.from(row.publicKey, "base64"),
        counter: row.counter,
      },
    }).catch(() => undefined);
    if (!verified?.verified) throw new ORPCError("FORBIDDEN");
    await tx
      .update(passkey)
      .set({ counter: verified.authenticationInfo.newCounter })
      .where(eq(passkey.id, row.id));
    const token = secret();
    await record(tx, "proof:" + digest(token), bound(actor, action));
    return { token };
  });
}

export async function verifyPasswordFactor(
  db: Db,
  auth: Auth,
  actor: Actor,
  proof: RpcInput["account"]["preparePasskeyManagement"]["proof"],
  passwordless = false,
) {
  const [credential] = await db
    .select({ password: account.password })
    .from(account)
    .where(and(eq(account.userId, actor.userId), eq(account.providerId, "credential")));
  if (credential?.password) {
    if (
      !proof.password ||
      !(await (
        await auth.$context
      ).password.verify({ hash: credential.password, password: proof.password }))
    )
      throw new ORPCError("FORBIDDEN");
  } else if (!passwordless) throw new ORPCError("FORBIDDEN");
  try {
    if (proof.kind === "totp")
      await auth.api.verifyTOTP({ headers: actor.headers, body: { code: proof.code } });
    else
      await auth.api.verifyBackupCode({
        headers: actor.headers,
        body: { code: proof.code, disableSession: true },
      });
  } catch (error) {
    if (isAPIError(error) && error.statusCode < 500) throw new ORPCError("FORBIDDEN");
    throw error;
  }
  return credential?.password ?? null;
}

export function consumePasskeyProof(tx: Tx, actor: Actor, action: Action, token: string) {
  return consume(tx, "proof:" + digest(token), bound(actor, action));
}

export async function preparePasskeyManagement(
  db: Db,
  auth: Auth,
  actor: Actor,
  { action, proof }: RpcInput["account"]["preparePasskeyManagement"],
) {
  const passwordHash = await verifyPasswordFactor(db, auth, actor, proof, true);
  const token = secret();
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ password: account.password })
      .from(account)
      .where(and(eq(account.userId, actor.userId), eq(account.providerId, "credential")))
      .for("share");
    if ((current?.password ?? null) !== passwordHash) throw new ORPCError("FORBIDDEN");
    await record(tx, "proof:" + digest(token), bound(actor, action));
  });
  return { token };
}

export function guardPasskeyManagement(db: Db) {
  return createAuthMiddleware(async (ctx) => {
    const current = await getSessionFromCtx(ctx);
    if (!current?.user.twoFactorEnabled) return;
    const headers = ctx.headers ?? new Headers();
    const token = headers.get("x-kipivo-passkey-proof");
    if (!token || !/^[a-z0-9_-]{43}$/i.test(token)) throw new APIError("FORBIDDEN");
    const actor = { userId: current.user.id, sessionId: current.session.id, headers };
    try {
      await db.transaction((tx) =>
        consumePasskeyProof(
          tx,
          actor,
          ctx.path === "/passkey/delete-passkey" ? "remove_passkey" : "enroll_passkey",
          token,
        ),
      );
    } catch (error) {
      if (error instanceof ORPCError && error.status < 500) throw new APIError("FORBIDDEN");
      throw error;
    }
  });
}
