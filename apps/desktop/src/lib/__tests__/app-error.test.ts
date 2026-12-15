import { describe, expect, test } from "vitest";
import { formatAppError } from "../app-error";

describe("formatAppError", () => {
  test("maps known Go apperr display keys to localized copy", () => {
    expect(
      formatAppError(new Error("UNSUPPORTED_CAPABILITY: schedule.invalid_timezone"), "默认错误"),
    ).toBe("时区名称无效，请使用标准 IANA 时区（如 Asia/Shanghai 或 UTC）。");
    expect(formatAppError(new Error("STALE_SELECTION: chat.stale_selection"), "默认错误")).toBe(
      "会话版本已更新，请检查后重试。",
    );
    expect(formatAppError("UNSUPPORTED_CAPABILITY: run.max_tool_steps", "默认错误")).toBe(
      "工具调用次数达到上限，未能生成最终回答。",
    );
  });

  test("never leaks unknown internal Go error codes", () => {
    expect(formatAppError(new Error("STORAGE_UNAVAILABLE: sqlite.busy"), "操作失败")).toBe(
      "操作失败",
    );
    expect(formatAppError(null, "操作失败")).toBe("操作失败");
  });
});
