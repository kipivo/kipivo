import { describe, expect, test } from "vitest";
import { matchWorkspaceShortcut } from "../useWorkspaceShortcuts";

describe("matchWorkspaceShortcut", () => {
  test("matches Cmd/Ctrl + K, N, and comma", () => {
    expect(
      matchWorkspaceShortcut({
        key: "k",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe("search");
    expect(
      matchWorkspaceShortcut({
        key: "K",
        metaKey: false,
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe("search");
    expect(
      matchWorkspaceShortcut({
        key: "n",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe("new_conversation");
    expect(
      matchWorkspaceShortcut({
        key: ",",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe("open_settings");
  });

  test("ignores plain keys, extra modifiers, IME composition, and prevented events", () => {
    expect(
      matchWorkspaceShortcut({
        key: "k",
        metaKey: false,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBeNull();
    expect(
      matchWorkspaceShortcut({
        key: "k",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBeNull();
    expect(
      matchWorkspaceShortcut({
        key: "k",
        metaKey: true,
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
      }),
    ).toBeNull();
    expect(
      matchWorkspaceShortcut({
        key: "k",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: true,
      }),
    ).toBeNull();
    expect(
      matchWorkspaceShortcut({
        key: "n",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        defaultPrevented: true,
      }),
    ).toBeNull();
  });
});
