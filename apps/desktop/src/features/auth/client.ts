import { createKipivoAuthClient } from "@kipivo/auth/client";
import { devCredentialHint, sqliteDev } from "../../lib/dev-storage";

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

function errorMessage(error: unknown) {
  if (typeof error === "string") return error.trim();
  return error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
    ? error.message.trim()
    : "";
}

export function credentialHint(error: unknown): string | undefined {
  const message = errorMessage(error);
  if (sqliteDev && /account\.session_(read|save)_failed/.test(message)) {
    return devCredentialHint;
  }
  if (message.includes("account.credential_reentry_required")) {
    return "旧版本机凭据需要更新，请重新登录。登录后可在模型设置中重新输入缺失的密钥。";
  }
  if (message.includes("account.keychain_not_ready")) {
    return "系统密钥服务尚未就绪，请稍后重新检查登录状态。";
  }
  if (message.includes("account.session_read_failed")) {
    return "无法读取登录凭据，请启动系统密钥服务并解锁钥匙串后重试。";
  }
  if (message.includes("account.keychain_locked")) {
    return "系统钥匙串已锁定，请先解锁钥匙串后重试。";
  }
  if (message.includes("account.session_save_failed")) {
    return "无法保存登录凭据，请检查系统钥匙串权限后重新登录。";
  }
}

export function normalizeAuthError(error: unknown): string {
  const message = errorMessage(error);
  if (message) {
    if (
      /account\.service_unavailable|failed to fetch|networkerror|load failed|fetch/i.test(message)
    ) {
      return "无法连接账号服务，请检查网络和服务地址";
    }
    const hint = credentialHint(error);
    if (hint) return hint;
    if (/account\.session_unconfirmed/i.test(message)) {
      return "未能确认登录会话，请重新登录。";
    }
    if (/account\.invalid_credentials|invalid email or password/i.test(message)) {
      return "邮箱或密码不正确";
    }
    if (/account\.sign_up_rejected/i.test(message)) {
      return "注册未通过，请检查邮箱和密码后重试。";
    }
    if (/account\.invalid_base_url|account\.insecure_base_url/i.test(message)) {
      return "账号服务地址必须是 HTTPS 或本机回环 HTTP 源";
    }
    if (/invalid origin|cross-site|csrf|forbidden/i.test(message)) {
      return "来源校验未通过，请确认 BETTER_AUTH_URL 与当前访问源一致";
    }
  }
  return "操作失败，请稍后重试";
}

export function loginFeedback(error: unknown, signingUp: boolean) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  const message = errorMessage(error);
  if (
    signingUp &&
    (code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" || message.includes("account.email_in_use"))
  ) {
    return { title: "该邮箱已注册", hint: "请使用已有账号的密码登录。", showLogin: true };
  }
  if (credentialHint(error) || message.includes("account.session_unconfirmed")) {
    return {
      title: signingUp ? "账号已创建，尚未登录" : "未能完成登录",
      hint: normalizeAuthError(error),
      showLogin: signingUp,
    };
  }
  return { title: null, hint: normalizeAuthError(error), showLogin: false };
}
