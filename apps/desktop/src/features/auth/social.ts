import { useEffect, useState } from "react";
import { Account, type AuthCapabilities, type LoginMethods } from "../../mygo.gen";
import { credentialHint, getWebAuthClient } from "./client";

export type Provider = "google" | "github";
export const names = { google: "Google", github: "GitHub" };

export function useAuthCapabilities(native: boolean, enabled: boolean) {
  const [features, setFeatures] = useState<AuthCapabilities | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const request = native
      ? Account.authCapabilities()
      : getWebAuthClient()
          .$fetch<AuthCapabilities>("/capabilities")
          .then((r) => r.data);
    void request.then(
      (value) => {
        if (active) setFeatures(value ?? null);
      },
      () => {
        if (active) setFeatures(null);
      },
    );
    return () => {
      active = false;
    };
  }, [native, enabled, revision]);
  return {
    failed: enabled && features === null,
    retryCapabilities() {
      setFeatures(undefined);
      setRevision((n) => n + 1);
    },
    emailCodes: enabled && features?.emailCodes === true,
    providers: (["google", "github"] as const).filter(
      (key) => enabled && features?.providers?.includes(key),
    ),
  };
}

export function socialError(error: unknown, fallback = "未能完成授权，请重试或使用其他登录方式。") {
  const hint = credentialHint(error);
  if (hint) return hint;
  const text =
    error && typeof error === "object" && "message" in error
      ? String(error.message)
      : String(error);
  if (/oauth_cancelled|access_denied/.test(text)) return "已取消授权。";
  if (/oauth_expired|state_mismatch|state_not_found/.test(text))
    return "授权已过期，请重新发起登录。";
  if (/oauth_busy/.test(text)) return "另一个授权请求正在进行，请稍后重试。";
  if (/oauth_unavailable/.test(text)) return "该登录方式暂不可用，请使用其他方式登录。";
  if (/oauth_browser/.test(text)) return "无法打开授权页面，请检查默认浏览器后重试。";
  if (/oauth_link_required|account_not_linked/.test(text))
    return "该邮箱已有账号，请先用原方式登录，再到账号设置绑定。";
  if (/oauth_verify_email|email_does_not_match|email_not_found|email_not_verified/.test(text))
    return "请使用已验证的邮箱。绑定时须与当前账号邮箱一致。";
  if (/oauth_reauthenticate|reauthenticate/.test(text)) return "请重新登录后再管理登录方式。";
  if (/oauth_last|^last$/.test(text)) return "请保留至少一种可用的登录方式。";
  if (/oauth_missing/.test(text)) return "登录方式已变更，请刷新后查看。";
  return fallback;
}

export async function startWebOAuth(provider: Provider, link: boolean) {
  const client = getWebAuthClient();
  const options = {
    provider,
    callbackURL: window.location.origin + (link ? "/login" : "/"),
    errorCallbackURL: window.location.origin + "/login?oauth=failed",
  };
  const result = link ? await client.linkSocial(options) : await client.signIn.social(options);
  if (link && (result.error?.status === 401 || result.error?.status === 403))
    throw Error("reauthenticate");
  if (result.error || !result.data?.url) throw Error("oauth_failed");
}

export async function getLoginMethods(native: boolean, owner: string) {
  if (native) return Account.loginMethods(owner);
  const response = await getWebAuthClient().$fetch<LoginMethods>("/methods");
  if (!response.data) throw Error("failed");
  return response.data;
}

export async function unlinkLoginMethod(native: boolean, owner: string, id: string) {
  if (native) return Account.unlinkLoginMethod(owner, id);
  const { data, error } = await getWebAuthClient().$fetch<{ removed: boolean }, { error: string }>(
    "/methods/unlink",
    { method: "POST", body: { id } },
  );
  if (error?.status === 401 || error?.status === 403) throw Error("reauthenticate");
  if (error?.status === 409 && (error.error === "last" || error.error === "missing"))
    throw Error("oauth_" + error.error);
  if (data?.removed !== true) throw Error("failed");
}
