import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { and, eq, gt, sql } from "drizzle-orm";
import type { Hono } from "hono";
import { z } from "zod";
import type { Auth } from "./auth";
import type { Db } from "./db";
import { verification } from "./db/schema/auth";

const nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const verifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);
const authorizeInput = z.object({ code_challenge: nonce, state: nonce });
const exchangeInput = z.object({ code: nonce, code_verifier: verifier });
const namespace = "kipivo:desktop:";
const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(new Uint8Array(bytes)).toString("base64url");
const digest = async (text: string) =>
  base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
const identifier = async (code: string) => `${namespace}${await digest(code)}`;

export function desktopExchange(db: Db) {
  return createAuthEndpoint.serverOnly(
    {
      method: "POST",
      body: exchangeInput,
      metadata: { noStore: true },
    },
    async (ctx) => {
      const codeId = await identifier(ctx.body.code);
      const challenge = await digest(ctx.body.code_verifier);
      // The verifier and expiry are part of the atomic claim. Invalid guesses do not burn a grant.
      const [grant] = await db
        .delete(verification)
        .where(
          and(
            eq(verification.identifier, codeId),
            gt(verification.expiresAt, sql`now()`),
            eq(sql`split_part(${verification.value}, ':', 1)`, challenge),
          ),
        )
        .returning({ value: verification.value });
      if (!grant) throw new APIError("BAD_REQUEST", { message: "Invalid or expired desktop code" });
      const user = await ctx.context.internalAdapter.findUserById(grant.value.split(":")[1]!);
      if (!user) throw new APIError("BAD_REQUEST", { message: "Invalid desktop code" });
      const session = await ctx.context.internalAdapter.createSession(user.id);
      if (!session) throw new APIError("INTERNAL_SERVER_ERROR");
      await setSessionCookie(ctx, { user, session });
      return ctx.json({ ok: true });
    },
  );
}

export function mountDesktopAuth(app: Hono, db: Db, auth: Auth, origin: string) {
  app.use("/api/desktop/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    await next();
  });
  app.post("/api/desktop/authorize", async (c) => {
    if (c.req.header("origin") !== origin) return c.json({ error: "FORBIDDEN" }, 403);
    const cookie = c.req.header("cookie");
    const session = cookie && (await auth.api.getSession({ headers: new Headers({ cookie }) }));
    if (!session) return c.json({ error: "UNAUTHORIZED" }, 401);
    const input = authorizeInput.safeParse(await c.req.parseBody());
    if (!input.success) return c.json({ error: "BAD_REQUEST" }, 400);
    const code = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .delete(verification)
        .where(
          and(
            sql`starts_with(${verification.identifier}, ${namespace})`,
            sql`${verification.expiresAt} <= now()`,
          ),
        );
      await tx.insert(verification).values({
        id: Bun.randomUUIDv7(),
        identifier: await identifier(code),
        value: `${input.data.code_challenge}:${session.user.id}`,
        expiresAt: new Date(now.getTime() + 60_000),
        createdAt: now,
        updatedAt: now,
      });
    });
    const destination = new URL("kipivo://auth/callback");
    destination.search = new URLSearchParams({ code, state: input.data.state }).toString();
    return c.redirect(destination.href, 303);
  });
  app.post("/api/desktop/exchange", async (c) => {
    const input = exchangeInput.safeParse(await c.req.json().catch(() => undefined));
    if (!input.success) return c.json({ error: "BAD_REQUEST" }, 400);
    const response = await auth.api.desktopExchange({ body: input.data, asResponse: true });
    const token = response.headers.get("set-auth-token");
    if (!response.ok) return c.json({ error: "INVALID_GRANT" }, 400);
    if (!token) return c.json({ error: "INTERNAL_SERVER_ERROR" }, 500);
    return c.json({ session_token: token, token_type: "Bearer" });
  });
}
