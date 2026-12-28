import { defineAppHotkeys, useAppHotkeys, useHotkeys } from "@tanstack/react-hotkeys";

export const desktopHotkeys = defineAppHotkeys({
  "chat.new": {
    hotkey: "Mod+N",
    meta: { name: "New chat" },
  },
  "palette.open": {
    hotkey: "Mod+K",
    meta: { name: "Open command palette" },
  },
  "workspace.search": {
    hotkey: "Mod+Shift+F",
    meta: { name: "Search workspace" },
  },
  "project.open": {
    hotkey: "Mod+O",
    meta: { name: "Open project" },
  },
  "settings.open": {
    hotkey: "Mod+,",
    meta: { name: "Open settings" },
  },
  "turn.stop": {
    hotkey: "Escape",
    meta: { name: "Stop reply" },
    options: {
      conflictBehavior: "allow",
      preventDefault: false,
      stopPropagation: false,
    },
  },
  "terminal.toggle": {
    hotkey: "Control+[Backquote]",
    meta: { name: "Toggle terminal" },
  },
});

declare module "@tanstack/react-hotkeys" {
  interface Register {
    appHotkeys: typeof desktopHotkeys;
  }
}

export function hasOpenDialog(): boolean {
  return typeof document !== "undefined" && Boolean(document.querySelector("dialog[open]"));
}

export function inTerminalDock(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(".terminal-dock"));
}

export function canHandleWorkspaceHotkey(): boolean {
  if (typeof document === "undefined") return false;
  return !hasOpenDialog() && !inTerminalDock(document.activeElement);
}

// Focus and event target can differ when a terminal moves or closes.
function outsideTerminal(action: () => void) {
  return (event: KeyboardEvent) => {
    if (!inTerminalDock(event.target)) action();
  };
}

export function useWorkspaceHotkeys(actions: {
  stop: () => void;
  palette: () => void;
  search: () => void;
  newChat: () => void;
  choose: () => void;
  settings: () => void;
}) {
  const hotkeys = useAppHotkeys();
  useHotkeys(
    [
      {
        hotkey: hotkeys["turn.stop"],
        callback: outsideTerminal(actions.stop),
        options: { ignoreDefaultPrevented: true },
      },
      { hotkey: hotkeys["palette.open"], callback: outsideTerminal(actions.palette) },
      { hotkey: hotkeys["workspace.search"], callback: outsideTerminal(actions.search) },
      { hotkey: hotkeys["chat.new"], callback: outsideTerminal(actions.newChat) },
      { hotkey: hotkeys["project.open"], callback: outsideTerminal(actions.choose) },
      { hotkey: hotkeys["settings.open"], callback: outsideTerminal(actions.settings) },
    ],
    { enabled: canHandleWorkspaceHotkey },
  );
}
