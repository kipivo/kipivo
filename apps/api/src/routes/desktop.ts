import { verifyDesktopSession } from "@kipivo/auth/server";
import { providerCredentialSet, userPreferencesUpdate, webSearchInput } from "@kipivo/contract/api";
import type { Database } from "@kipivo/db";
import {
  listProviderCredentials,
  ProviderCredentialInputError,
  removeProviderCredential,
  setProviderCredential,
} from "@kipivo/db/credentials";
import { getUserPreferences, updateUserPreferences } from "@kipivo/db/preferences";
import { searchDeepSeek, WebSearchError } from "@kipivo/rpc/server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";

const maxDesktopBytes = 16 * 1024;
const webSearchCredentialInput = providerCredentialSet.pick({ key: true });
const searchCredential = { provider: "deepseek", purpose: "web-search" } as const;

// Preferences and search have different public error envelopes. Bound chunked
// bodies before JSON decoding, after the session and service checks.
const preferencesLimit = bodyLimit({
  maxSize: maxDesktopBytes,
  onError: (c) => c.json({ error: "PAYLOAD_TOO_LARGE" }, 413),
});
const searchLimit = bodyLimit({
  maxSize: maxDesktopBytes,
  onError: (c) => c.json({ code: "PAYLOAD_TOO_LARGE" }, 413),
});

function webSearchCredentialView(
  credential: Awaited<ReturnType<typeof listProviderCredentials>>[number] | undefined,
) {
  return credential
    ? {
        configured: true as const,
        keyHint: credential.keyHint,
        createdAt: credential.createdAt,
        updatedAt: credential.updatedAt,
        lastUsedAt: credential.lastUsedAt,
      }
    : { configured: false as const };
}

export function createDesktopRoutes(db: Database, credentialEncryptionKey?: string) {
  const routes = new Hono<{ Variables: { userId: string } }>();
  routes.use("*", async (c, next) => {
    const headers = c.req.raw.headers;
    const session = headers.has("cookie")
      ? null
      : await verifyDesktopSession(db, headers.get("authorization"));
    if (!session) return c.json({ code: "INVALID_DESKTOP_SESSION" }, 401);
    c.set("userId", session.userId);
    await next();
  });
  const requireSearch = createMiddleware<{ Variables: { searchKey: string } }>(async (c, next) => {
    if (!credentialEncryptionKey) return c.json({ code: "CREDENTIALS_UNAVAILABLE" }, 503);
    c.set("searchKey", credentialEncryptionKey);
    await next();
  });

  routes.get("/preferences", async (c) => {
    return c.json(await getUserPreferences(db, c.var.userId));
  });

  routes.post("/preferences", preferencesLimit, async (c) => {
    const parsed = userPreferencesUpdate.safeParse(await c.req.json<unknown>().catch(() => null));
    if (!parsed.success) return c.json({ error: "INVALID_PREFERENCES" }, 400);
    return c.json(await updateUserPreferences(db, c.var.userId, parsed.data));
  });

  routes.post("/web-search", requireSearch, searchLimit, async (c) => {
    const parsed = webSearchInput.safeParse(await c.req.json<unknown>().catch(() => null));
    if (!parsed.success) return c.json({ code: "INVALID_SEARCH" }, 400);
    try {
      return c.json(
        await searchDeepSeek(parsed.data, {
          db,
          userId: c.var.userId,
          credentialEncryptionKey: c.var.searchKey,
        }),
      );
    } catch (error) {
      if (error instanceof WebSearchError) {
        if (error.code === "NOT_CONFIGURED") return c.json({ code: error.code }, 409);
        if (error.code === "RATE_LIMITED") return c.json({ code: error.code }, 429);
      }
      return c.json({ code: "SEARCH_UNAVAILABLE" }, 503);
    }
  });

  routes.get("/web-search/credential", requireSearch, async (c) => {
    try {
      const credentials = await listProviderCredentials(db, c.var.userId);
      const found = credentials.find(
        (item) =>
          item.provider === searchCredential.provider && item.purpose === searchCredential.purpose,
      );
      return c.json(webSearchCredentialView(found));
    } catch {
      return c.json({ code: "CREDENTIALS_UNAVAILABLE" }, 503);
    }
  });

  routes.post("/web-search/credential", requireSearch, searchLimit, async (c) => {
    const parsed = webSearchCredentialInput.safeParse(
      await c.req.json<unknown>().catch(() => null),
    );
    if (!parsed.success) return c.json({ code: "INVALID_CREDENTIAL" }, 400);
    try {
      const credential = await setProviderCredential(db, {
        ...searchCredential,
        userId: c.var.userId,
        secret: parsed.data.key,
        encryptionKey: c.var.searchKey,
      });
      return c.json(webSearchCredentialView(credential));
    } catch (error) {
      if (error instanceof ProviderCredentialInputError) {
        return c.json({ code: "INVALID_CREDENTIAL" }, 400);
      }
      return c.json({ code: "CREDENTIALS_UNAVAILABLE" }, 503);
    }
  });

  routes.delete("/web-search/credential", requireSearch, async (c) => {
    try {
      await removeProviderCredential(db, { ...searchCredential, userId: c.var.userId });
      return c.json({ configured: false as const });
    } catch {
      return c.json({ code: "CREDENTIALS_UNAVAILABLE" }, 503);
    }
  });

  return routes;
}
