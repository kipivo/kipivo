import { socialError } from "../social";
import { describe, expect, test } from "vitest";
import { loginFeedback, normalizeAuthError, resolveWebAuthOrigin } from "../client";

describe("web auth client helpers", () => {
  test("resolveWebAuthOrigin accepts HTTP/HTTPS origins and rejects custom schemes", () => {
    expect(resolveWebAuthOrigin("http://127.0.0.1:5173/login")).toBe("http://127.0.0.1:5173");
    expect(resolveWebAuthOrigin("https://app.kipivo.com/login")).toBe("https://app.kipivo.com");
    expect(() => resolveWebAuthOrigin("mygo://localhost/")).toThrow();
    expect(() => resolveWebAuthOrigin("")).toThrow();
  });

  test("normalizeAuthError maps network and origin failures cleanly", () => {
    expect(normalizeAuthError(new Error("Failed to fetch"))).toContain("无法连接账号服务");
    expect(normalizeAuthError({ message: "Invalid origin" })).toContain("BETTER_AUTH_URL");
    expect(normalizeAuthError({ message: "Invalid email or password" })).toBe("邮箱或密码不正确");
    expect(normalizeAuthError(new Error("untrusted details"))).toBe("操作失败，请稍后重试");
    expect(normalizeAuthError(null)).toBe("操作失败，请稍后重试");
  });
});

test("registration feedback separates an existing address from a missing local session", () => {
  const duplicate = loginFeedback({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }, true);
  expect(duplicate).toEqual(
    loginFeedback(new Error("INVALID_CREDENTIALS: account.email_in_use"), true),
  );
  expect(duplicate.showLogin).toBe(true);
  const failure = { message: "STORAGE_UNAVAILABLE: account.session_save_failed" };
  expect(loginFeedback(failure, true)).toMatchObject({
    title: "账号已创建，尚未登录",
    showLogin: true,
    hint: expect.stringContaining("钥匙串"),
  });
  expect(loginFeedback(failure, false).showLogin).toBe(false);
  expect(loginFeedback(new Error("account.session_unconfirmed"), true).hint).not.toContain(
    "钥匙串",
  );
  expect(loginFeedback(new Error("account.sign_up_rejected"), true).showLogin).toBe(false);
});

test("OAuth messages handle bridge errors and never echo provider details", () => {
  expect(socialError({ message: "account.oauth_cancelled" })).toContain("已取消");
  expect(socialError(new Error("account.oauth_expired"))).toContain("过期");
  expect(socialError(new Error("account.oauth_link_required"))).toContain("绑定");
  expect(socialError({ message: "account.session_save_failed" })).toContain("钥匙串");
  expect(socialError(new Error("upstream detail"))).not.toContain("upstream");
});
