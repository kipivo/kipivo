import { formatForDisplay, matchesKeyboardEvent } from "@tanstack/react-hotkeys";
import { expect, test } from "vitest";
import { desktopHotkeys } from "./hotkeys.js";

function keyEvent(init: {
  key: string;
  code: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
}) {
  return {
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    ...init,
  } as unknown as KeyboardEvent;
}

test("workspace hotkeys match non-Latin keyboard layouts and Chinese IME punctuation", () => {
  // Russian keyboard layout produces Cyrillic characters in event.key while event.code stays physical.
  expect(
    matchesKeyboardEvent(
      keyEvent({ key: "л", code: "KeyK", metaKey: true }),
      desktopHotkeys["palette.open"].defaultHotkey,
      "mac",
    ),
  ).toBe(true);
  expect(
    matchesKeyboardEvent(
      keyEvent({ key: "т", code: "KeyN", metaKey: true }),
      desktopHotkeys["chat.new"].defaultHotkey,
      "mac",
    ),
  ).toBe(true);
  expect(
    matchesKeyboardEvent(
      keyEvent({ key: "щ", code: "KeyO", metaKey: true }),
      desktopHotkeys["project.open"].defaultHotkey,
      "mac",
    ),
  ).toBe(true);
  // Chinese IME produces full-width comma "，" while event.code is Comma.
  expect(
    matchesKeyboardEvent(
      keyEvent({ key: "，", code: "Comma", metaKey: true }),
      desktopHotkeys["settings.open"].defaultHotkey,
      "mac",
    ),
  ).toBe(true);
});

test("workspace search and the command palette have independent shortcuts", () => {
  for (const platform of ["mac", "windows"] as const) {
    const modifiers = platform === "mac" ? { metaKey: true } : { ctrlKey: true };
    const find = keyEvent({ key: "F", code: "KeyF", ...modifiers, shiftKey: true });
    const palette = keyEvent({ key: "k", code: "KeyK", ...modifiers });
    const searchKey = desktopHotkeys["workspace.search"].defaultHotkey;
    const paletteKey = desktopHotkeys["palette.open"].defaultHotkey;
    expect(matchesKeyboardEvent(find, searchKey, platform)).toBe(true);
    expect(matchesKeyboardEvent(find, paletteKey, platform)).toBe(false);
    expect(matchesKeyboardEvent(palette, paletteKey, platform)).toBe(true);
    expect(matchesKeyboardEvent(palette, searchKey, platform)).toBe(false);
  }
});

test("terminal toggle uses physical Backquote across non-US layouts and formats cleanly", () => {
  expect(
    matchesKeyboardEvent(
      keyEvent({ key: "·", code: "Backquote", ctrlKey: true }),
      desktopHotkeys["terminal.toggle"].defaultHotkey,
      "mac",
    ),
  ).toBe(true);
  expect(
    matchesKeyboardEvent(
      keyEvent({ key: "§", code: "Backquote", ctrlKey: true }),
      desktopHotkeys["terminal.toggle"].defaultHotkey,
      "mac",
    ),
  ).toBe(true);
  expect(formatForDisplay(desktopHotkeys["chat.new"].defaultHotkey, { platform: "mac" })).toBe(
    "⌘ N",
  );
  expect(formatForDisplay(desktopHotkeys["palette.open"].defaultHotkey, { platform: "mac" })).toBe(
    "⌘ K",
  );
  expect(
    formatForDisplay(desktopHotkeys["terminal.toggle"].defaultHotkey, { platform: "mac" }),
  ).toBe("⌃ `");
});
