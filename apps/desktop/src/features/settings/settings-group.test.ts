import { describe, expect, it } from "vitest";
import { filterDesktopSettingsItems } from "./settings-group.js";

describe("filterDesktopSettingsItems", () => {
  const items = [
    {
      id: "models",
      label: "Model connections",
      group: "Environment",
      keywords: ["openai", "anthropic", "gemini", "api"],
    },
    {
      id: "tools",
      label: "Local tools",
      group: "Environment",
      keywords: ["codex", "pi", "acp"],
    },
    {
      id: "data",
      label: "Data & privacy",
      group: "Account",
      keywords: ["history", "export", "历史"],
    },
  ] as const;

  it("returns the original items when query is blank", () => {
    expect(filterDesktopSettingsItems(items, "  ")).toBe(items);
  });

  it("filters by label, group, or localized keyword case-insensitively", () => {
    expect(filterDesktopSettingsItems(items, "ACP").map((item) => item.id)).toEqual(["tools"]);
    expect(filterDesktopSettingsItems(items, "environment").map((item) => item.id)).toEqual([
      "models",
      "tools",
    ]);
    expect(filterDesktopSettingsItems(items, "历史").map((item) => item.id)).toEqual(["data"]);
    expect(filterDesktopSettingsItems(items, "missing")).toEqual([]);
  });
});
