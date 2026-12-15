import { createKipivoAuthClient } from "@kipivo/auth/client";

export type AuthUser = {
  id: string;
  name: string;
  email: string;
};

let cachedOrigin: string | null = null;
let cachedClient: ReturnType<typeof createKipivoAuthClient> | null = null;

export function resolveWebAuthOrigin(origin?: string): string {
  const candidate = origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  const parsed = URL.parse(candidate);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
    throw new Error("Web 登录仅支持在 HTTP/HTTPS 页面源下使用");
  }
  return parsed.origin;
}

export function getWebAuthClient(origin?: string) {
  const resolved = resolveWebAuthOrigin(origin);
  if (!cachedClient || cachedOrigin !== resolved) {
    cachedOrigin = resolved;
    cachedClient = createKipivoAuthClient(resolved);
  }
  return cachedClient;
}

export function normalizeAuthError(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message?: unknown }).message ?? "").trim();
    if (message) {
      if (/failed to fetch|networkerror|load failed|fetch/i.test(message)) {
        return "无法连接账号服务，请确认 API（127.0.0.1:3001）已启动";
      }
      if (/invalid origin|cross-site|csrf|forbidden/i.test(message)) {
        return "来源校验未通过，请确认 BETTER_AUTH_URL 与当前访问源一致";
      }
      return message;
    }
  }
  return "操作失败，请稍后重试";
}
