import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import {
  EmailSignInInputSchema,
  EmailSignUpInputSchema,
  NativeAuthExchangeInputSchema,
  type AuthClientSurface,
  type AuthSession,
  type AuthUser,
  type CloudDeviceSummary,
} from "@kipivo/auth";
import { InMemoryNativeAuthCodeStore, type NativeAuthCodeStore } from "@kipivo/auth/server";
import { apiContract } from "@kipivo/contract/api";
import { cloudSchema } from "@kipivo/db";
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";

export interface StoredUserRecord extends AuthUser {
  passwordHash: string;
}

export interface StoredSessionRecord {
  sessionId: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
}

export interface CloudApiStore {
  findUserByEmail(email: string): Promise<StoredUserRecord | null>;
  findUserById(userId: string): Promise<StoredUserRecord | null>;
  createUser(user: StoredUserRecord): Promise<void>;
  createSession(session: StoredSessionRecord): Promise<void>;
  findSessionByTokenHash(tokenHash: string): Promise<StoredSessionRecord | null>;
  deleteSessionByTokenHash(tokenHash: string): Promise<void>;
  listDevices(userId: string): Promise<CloudDeviceSummary[]>;
  registerDevice(userId: string, device: CloudDeviceSummary): Promise<void>;
  revokeDevice(userId: string, deviceId: string, revokedAt: string): Promise<boolean>;
}

export class InMemoryCloudApiStore implements CloudApiStore {
  readonly #usersById = new Map<string, StoredUserRecord>();
  readonly #usersByEmail = new Map<string, StoredUserRecord>();
  readonly #sessionsByTokenHash = new Map<string, StoredSessionRecord>();
  readonly #devicesByUser = new Map<string, CloudDeviceSummary[]>();

  async findUserByEmail(email: string): Promise<StoredUserRecord | null> {
    return this.#usersByEmail.get(email.toLowerCase()) ?? null;
  }

  async findUserById(userId: string): Promise<StoredUserRecord | null> {
    return this.#usersById.get(userId) ?? null;
  }

  async createUser(user: StoredUserRecord): Promise<void> {
    this.#usersById.set(user.id, user);
    this.#usersByEmail.set(user.email.toLowerCase(), user);
  }

  async createSession(session: StoredSessionRecord): Promise<void> {
    this.#sessionsByTokenHash.set(session.tokenHash, session);
  }

  async findSessionByTokenHash(tokenHash: string): Promise<StoredSessionRecord | null> {
    return this.#sessionsByTokenHash.get(tokenHash) ?? null;
  }

  async deleteSessionByTokenHash(tokenHash: string): Promise<void> {
    this.#sessionsByTokenHash.delete(tokenHash);
  }

  async listDevices(userId: string): Promise<CloudDeviceSummary[]> {
    return [...(this.#devicesByUser.get(userId) ?? [])];
  }

  async registerDevice(userId: string, device: CloudDeviceSummary): Promise<void> {
    const list = this.#devicesByUser.get(userId) ?? [];
    list.push(device);
    this.#devicesByUser.set(userId, list);
  }

  async revokeDevice(userId: string, deviceId: string, revokedAt: string): Promise<boolean> {
    const list = this.#devicesByUser.get(userId) ?? [];
    const found = list.find((item) => item.deviceId === deviceId);
    if (!found) return false;
    found.revokedAt = revokedAt;
    return true;
  }
}

export interface CreateCloudApiAppOptions {
  store?: CloudApiStore;
  authCodes?: NativeAuthCodeStore;
  allowedOrigins?: string[];
  nowMs?: () => number;
}

const SESSION_COOKIE = "kipivo_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
const API_VERSION = "0.0.1-canary.0";

const NativeIssueInputSchema = z.object({
  surface: z.enum(["desktop", "mobile", "cli"]),
  codeChallenge: z.string().min(43).max(128),
  redirectUri: z.string().min(1),
});

const DeviceRegisterInputSchema = z.object({
  label: z.string().min(1).max(80),
  surface: z.enum(["web", "desktop", "mobile", "cli"]),
  publicKeyFingerprint: z.string().min(16),
});

export function createCloudApiApp(options: CreateCloudApiAppOptions = {}): Hono {
  // Reference cloudSchema so DB contract stays wired into apps/api.
  void cloudSchema;

  const store = options.store ?? new InMemoryCloudApiStore();
  const nowMs = options.nowMs ?? (() => Date.now());
  const authCodes = options.authCodes ?? new InMemoryNativeAuthCodeStore(nowMs);
  const allowedOrigins = options.allowedOrigins ?? [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://kipivo.dev",
  ];

  const app = new Hono();

  app.use(
    "*",
    cors({
      origin: (origin) => (allowedOrigins.includes(origin) ? origin : (allowedOrigins[0] ?? "")),
      credentials: true,
    }),
  );

  async function resolveSession(req: Request): Promise<{
    tokenHash: string;
    session: AuthSession;
  } | null> {
    const rawToken = extractTokenFromRequest(req);
    if (!rawToken) return null;
    const tokenHash = sha256Hex(rawToken);
    const stored = await store.findSessionByTokenHash(tokenHash);
    if (!stored || Date.parse(stored.expiresAt) < nowMs()) {
      return null;
    }
    const user = await store.findUserById(stored.userId);
    if (!user) return null;
    return {
      tokenHash,
      session: {
        sessionId: stored.sessionId,
        user: stripPassword(user),
        expiresAt: stored.expiresAt,
      },
    };
  }

  async function issueSession(user: StoredUserRecord): Promise<{
    rawToken: string;
    session: AuthSession;
  }> {
    const rawToken = randomBytes(32).toString("base64url");
    const expiresAt = new Date(nowMs() + SESSION_TTL_MS).toISOString();
    const sessionId = `sess_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    await store.createSession({
      sessionId,
      userId: user.id,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    });
    return {
      rawToken,
      session: {
        sessionId,
        user: stripPassword(user),
        expiresAt,
      },
    };
  }

  // --- REST Auth Endpoints consumed by @kipivo/auth/client (apps/web + apps/desktop + apps/mobile) ---

  app.get("/health", (c) =>
    c.json({ status: "ok", service: "kipivo-cloud-api", version: API_VERSION }),
  );

  app.post("/api/auth/sign-up/email", async (c) => {
    const parsed = EmailSignUpInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }
    const existing = await store.findUserByEmail(parsed.data.email);
    if (existing) {
      return c.json({ code: "EMAIL_EXISTS", message: "Account already exists" }, 409);
    }
    const user: StoredUserRecord = {
      id: `usr_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      email: parsed.data.email.toLowerCase(),
      name: parsed.data.name,
      emailVerified: false,
      createdAt: new Date(nowMs()).toISOString(),
      passwordHash: hashPassword(parsed.data.password),
    };
    await store.createUser(user);
    const issued = await issueSession(user);
    c.header("Set-Cookie", buildSessionCookie(issued.rawToken));
    c.header("X-Kipivo-Access-Token", issued.rawToken);
    return c.json(issued.session, 200);
  });

  app.post("/api/auth/sign-in/email", async (c) => {
    const parsed = EmailSignInInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }
    const user = await store.findUserByEmail(parsed.data.email);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return c.json({ code: "INVALID_CREDENTIALS", message: "Invalid email or password" }, 401);
    }
    const issued = await issueSession(user);
    c.header("Set-Cookie", buildSessionCookie(issued.rawToken));
    c.header("X-Kipivo-Access-Token", issued.rawToken);
    return c.json(issued.session, 200);
  });

  app.post("/api/auth/sign-out", async (c) => {
    const resolved = await resolveSession(c.req.raw);
    if (resolved) {
      await store.deleteSessionByTokenHash(resolved.tokenHash);
    }
    c.header("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    return c.json({ ok: true }, 200);
  });

  app.get("/api/auth/session", async (c) => {
    const resolved = await resolveSession(c.req.raw);
    return c.json(resolved ? resolved.session : null, 200);
  });

  app.post("/api/auth/native/issue", async (c) => {
    const resolved = await resolveSession(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const parsed = NativeIssueInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }
    const issued = await authCodes.issue({
      userId: resolved.session.user.id,
      surface: parsed.data.surface,
      codeChallenge: parsed.data.codeChallenge,
      redirectUri: parsed.data.redirectUri,
    });
    return c.json(
      { code: issued.code, expiresAt: new Date(issued.expiresAtMs).toISOString() },
      200,
    );
  });

  app.post("/api/auth/native/exchange", async (c) => {
    const parsed = NativeAuthExchangeInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }
    const consumed = await authCodes.consume(parsed.data);
    if (!consumed.ok) {
      return c.json({ code: consumed.code, message: consumed.message }, 401);
    }
    const user = await store.findUserById(consumed.userId);
    if (!user) {
      return c.json({ code: "USER_NOT_FOUND", message: "User not found" }, 404);
    }
    const issued = await issueSession(user);
    return c.json(
      {
        accessToken: issued.rawToken,
        expiresAt: issued.session.expiresAt,
        user: issued.session.user,
      },
      200,
    );
  });

  app.get("/api/auth/devices", async (c) => {
    const resolved = await resolveSession(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const devices = await store.listDevices(resolved.session.user.id);
    return c.json(devices, 200);
  });

  app.post("/api/auth/devices", async (c) => {
    const resolved = await resolveSession(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const parsed = DeviceRegisterInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }
    const device: CloudDeviceSummary = {
      deviceId: `dev_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      label: parsed.data.label,
      surface: parsed.data.surface as AuthClientSurface,
      publicKeyFingerprint: parsed.data.publicKeyFingerprint,
      lastSeenAt: new Date(nowMs()).toISOString(),
      revokedAt: null,
    };
    await store.registerDevice(resolved.session.user.id, device);
    return c.json(device, 200);
  });

  app.delete("/api/auth/devices/:deviceId", async (c) => {
    const resolved = await resolveSession(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const deviceId = c.req.param("deviceId");
    const revoked = await store.revokeDevice(
      resolved.session.user.id,
      deviceId,
      new Date(nowMs()).toISOString(),
    );
    if (!revoked) {
      return c.json({ code: "DEVICE_NOT_FOUND", message: "Device not found" }, 404);
    }
    return c.json({ ok: true }, 200);
  });

  // --- oRPC Cloud API Contract Endpoint (/rpc/*) ---
  const osImpl = implement(apiContract).$context<{ session: AuthSession | null }>();
  const router = osImpl.router({
    health: osImpl.health.handler(() => ({
      status: "ok" as const,
      service: "kipivo-cloud-api" as const,
      version: API_VERSION,
    })),
    auth: {
      session: osImpl.auth.session.handler(({ context }) => context.session),
    },
    devices: {
      list: osImpl.devices.list.handler(async ({ context }) => {
        if (!context.session) return [];
        return store.listDevices(context.session.user.id);
      }),
      register: osImpl.devices.register.handler(async ({ context, input }) => {
        if (!context.session) {
          throw new Error("Unauthorized");
        }
        const device: CloudDeviceSummary = {
          deviceId: `dev_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
          label: input.label,
          surface: input.surface,
          publicKeyFingerprint: input.publicKeyFingerprint,
          lastSeenAt: new Date(nowMs()).toISOString(),
          revokedAt: null,
        };
        await store.registerDevice(context.session.user.id, device);
        return device;
      }),
      revoke: osImpl.devices.revoke.handler(async ({ context, input }) => {
        if (!context.session) {
          throw new Error("Unauthorized");
        }
        await store.revokeDevice(
          context.session.user.id,
          input.deviceId,
          new Date(nowMs()).toISOString(),
        );
        return { ok: true as const };
      }),
    },
    pairing: {
      create: osImpl.pairing.create.handler(({ context, input }) => {
        if (!context.session) {
          throw new Error("Unauthorized");
        }
        const pairingCode = randomBytes(6).toString("hex").toUpperCase();
        const expiresAt = new Date(nowMs() + (input.ttlSeconds ?? 300) * 1000).toISOString();
        return { pairingCode, expiresAt };
      }),
    },
  });

  const rpcHandler = new RPCHandler(router);

  app.all("/rpc/*", async (c) => {
    const resolved = await resolveSession(c.req.raw);
    const { matched, response } = await rpcHandler.handle(c.req.raw, {
      prefix: "/rpc",
      context: { session: resolved?.session ?? null },
    });
    if (matched) return response;
    return c.json({ error: "Not Found" }, 404);
  });

  return app;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(":");
  if (!salt || !expectedHex) return false;
  const derived = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.byteLength !== expected.byteLength) return false;
  return timingSafeEqual(derived, expected);
}

function stripPassword(user: StoredUserRecord): AuthUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt,
  };
}

function buildSessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`;
}

function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length).trim();
    if (token) return token;
  }
  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === SESSION_COOKIE) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return null;
}
