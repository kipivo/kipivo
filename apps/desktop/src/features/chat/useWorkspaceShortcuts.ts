import { useEffect, useRef } from "react";

export type WorkspaceShortcutAction = "search" | "new_conversation" | "open_settings";

export interface ShortcutKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}

export function matchWorkspaceShortcut(event: ShortcutKeyEvent): WorkspaceShortcutAction | null {
  if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) {
    return null;
  }
  if (!event.metaKey && !event.ctrlKey) {
    return null;
  }
  const key = event.key.toLowerCase();
  if (key === "k") return "search";
  if (key === "n") return "new_conversation";
  if (key === ",") return "open_settings";
  return null;
}

export interface WorkspaceShortcutHandlers {
  onSearch: () => void;
  onNewConversation: () => void;
  onOpenSettings: () => void;
}

export function useWorkspaceShortcuts(handlers: WorkspaceShortcutHandlers): void {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const action = matchWorkspaceShortcut(event);
      if (!action) return;
      event.preventDefault();
      if (action === "search") {
        handlersRef.current.onSearch();
      } else if (action === "new_conversation") {
        handlersRef.current.onNewConversation();
      } else if (action === "open_settings") {
        handlersRef.current.onOpenSettings();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
