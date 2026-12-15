import { describe, expect, test } from "vitest";
import { normalizeAuthError, resolveWebAuthOrigin } from "../client";

describe("web auth client helpers", () => {
  test("resolveWebAuthOrigin accepts HTTP/HTTPS origins and rejects custom schemes", () => {
    expect(resolveWebAuthOrigin("http://127.0.0.1:5173/login")).toBe("http://127.0.0.1:5173");
    expect(resolveWebAuthOrigin("https://app.kipivo.dev/login")).toBe("https://app.kipivo.dev");
    expect(() => resolveWebAuthOrigin("mygo://localhost/")).toThrow();
    expect(() => resolveWebAuthOrigin("")).toThrow();
  });

  test("normalizeAuthError maps network and origin failures cleanly", () => {
    expect(normalizeAuthError(new Error("Failed to fetch"))).toContain("127.0.0.1:3001");
    expect(normalizeAuthError({ message: "Invalid origin" })).toContain("BETTER_AUTH_URL");
    expect(normalizeAuthError({ message: "Invalid email or password" })).toBe(
      "Invalid email or password",
    );
    expect(normalizeAuthError(null)).toBe("操作失败，请稍后重试");
  });
});
