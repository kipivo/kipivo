import { Search } from "lucide-react";
import { expect, test } from "vitest";
import { filterPaletteItems, type PaletteItem } from "./command-palette.js";

function item(partial: Partial<PaletteItem> & { id: string; title: string }): PaletteItem {
  return {
    group: "Commands",
    Icon: Search,
    run: () => undefined,
    ...partial,
  };
}

test("filterPaletteItems returns all items for empty query", () => {
  const list = [item({ id: "1", title: "New chat" }), item({ id: "2", title: "Open project" })];
  expect(filterPaletteItems(list, "   ")).toHaveLength(2);
});

test("filterPaletteItems matches multi-token queries across title, detail, and keywords", () => {
  const list = [
    item({ id: "1", title: "Toggle light / dark theme", keywords: "appearance 主题" }),
    item({ id: "2", title: "GPT-4o", group: "Switch model", detail: "openai-completions" }),
    item({ id: "3", title: "New chat" }),
  ];
  expect(filterPaletteItems(list, "dark 主题").map((x) => x.id)).toEqual(["1"]);
  expect(filterPaletteItems(list, "model gpt").map((x) => x.id)).toEqual(["2"]);
  expect(filterPaletteItems(list, "nonexistent")).toEqual([]);
});

test("filterPaletteItems ranks exact and prefix title matches first", () => {
  const list = [
    item({ id: "detail", title: "Something else", detail: "settings" }),
    item({ id: "contains", title: "Open settings", group: "Commands" }),
    item({ id: "prefix", title: "Settings panel", group: "Commands" }),
    item({ id: "exact", title: "Settings", group: "Commands" }),
  ];
  expect(filterPaletteItems(list, "settings").map((x) => x.id)).toEqual([
    "exact",
    "prefix",
    "contains",
    "detail",
  ]);
});
