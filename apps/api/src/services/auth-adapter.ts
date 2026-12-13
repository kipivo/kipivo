import { APIError } from "better-auth";
export const ONE_TIME_TOKEN_TTL_MS = 15 * 60_000;
export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 503; code: string; message: string };

export interface InternalBetterAuthAdapter {
  createSession(
    userId: string,
    dontRememberMe?: boolean,
  ): Promise<{ id: string; token: string; expiresAt: Date; userId: string }>;
  findUserById(userId: string): Promise<{
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    createdAt: Date;
  } | null>;
  findUserByEmail(email: string): Promise<{
    user: {
      id: string;
      email: string;
      name: string;
      emailVerified: boolean;
      createdAt: Date;
    };
  } | null>;
  createUser(user: { email: string; name: string; emailVerified: boolean }): Promise<{
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    createdAt: Date;
  }>;
}

function normalizeStatus(code: number): 400 | 401 | 403 | 404 | 409 | 503 {
  if (code === 401 || code === 403 || code === 404 || code === 409 || code === 503) {
    return code;
  }
  if (code === 422) return 409;
  return 400;
}

export function mapBetterAuthError(
  err: unknown,
  fallback: { status: 400 | 401 | 403 | 404 | 409 | 503; code: string; message: string },
): { ok: false; status: 400 | 401 | 403 | 404 | 409 | 503; code: string; message: string } {
  if (err instanceof APIError) {
    const body = err.body as { code?: string; message?: string } | undefined;
    const rawCode = body?.code ?? fallback.code;
    const rawMsg = body?.message ?? err.message ?? fallback.message;
    if (rawCode === "USER_ALREADY_EXISTS" || rawCode === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
      return { ok: false, status: 409, code: "EMAIL_EXISTS", message: rawMsg };
    }
    if (rawCode === "INVALID_EMAIL_OR_PASSWORD") {
      return { ok: false, status: 401, code: "INVALID_CREDENTIALS", message: rawMsg };
    }
    return {
      ok: false,
      status: normalizeStatus(err.statusCode),
      code: rawCode,
      message: rawMsg,
    };
  }
  return { ok: false, ...fallback };
}

export function extractSetCookies(headers: Headers | undefined): string[] {
  if (!headers) return [];
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}
