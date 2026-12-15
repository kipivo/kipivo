import { createKipivoAuthClient } from "@kipivo/auth/client";

export type AuthUser = {
  workspaceId?: string;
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
      if (
        /account\.service_unavailable|failed to fetch|networkerror|load failed|fetch/i.test(message)
      ) {
        return "无法连接账号服务，请检查网络和服务地址";
      }
      if (/account\.session_unconfirmed/i.test(message)) {
        return "未能确认登录会话，请检查系统钥匙串权限后重新登录。";
      }
      if (/account\.invalid_credentials/i.test(message)) {
        return "邮箱或密码不正确";
      }
      if (/account\.sign_up_rejected/i.test(message)) {
        return "注册未通过，该邮箱可能已存在或密码不符合要求";
      }
      if (/account\.invalid_base_url|account\.insecure_base_url/i.test(message)) {
        return "账号服务地址必须是 HTTPS 或本机回环 HTTP 源";
      }
      if (/invalid origin|cross-site|csrf|forbidden/i.test(message)) {
        return "来源校验未通过，请确认 BETTER_AUTH_URL 与当前访问源一致";
      }
      return message;
    }
  }
  return "操作失败，请稍后重试";
}
