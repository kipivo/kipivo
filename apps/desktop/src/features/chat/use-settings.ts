import { isLocale, type Locale } from "@kipivo/i18n";
import { useLocale } from "@kipivo/i18n/desktop";
import { useTheme } from "@kipivo/ui";
import { useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore } from "react";
import {
  controlSettings,
  openSettings,
  preferenceStatus,
  saveAppearance,
  type Appearance,
} from "../../lib/agent.js";
import { isDesktop } from "../../lib/runtime.js";
import type { ChatController } from "./use-chat.js";

type Storage = ChatController["work"]["storage"];
type Snapshot = Pick<Storage, "enabled" | "guest" | "status"> & {
  workspace: string;
  locale: Locale;
  theme: string;
  failed: boolean;
};
type Request =
  | { type: "ready" }
  | { type: "appearance"; change: Appearance }
  | { type: "history"; workspace: string; action: "enable" | "disable" | "retry" };

let channelId: string | undefined;

function connect(name: string) {
  return new BroadcastChannel("kipivo.settings." + name);
}

// The main window owns the database and the only history writer. The secondary
// window sees no account identifiers, messages, credentials or project paths.
export function useSettingsHost(storage: Storage) {
  const { locale, setLocale } = useLocale();
  const { theme = "system", setTheme } = useTheme();
  const failed = useSyncExternalStore(preferenceStatus.subscribe, preferenceStatus.failed);
  const { enabled, guest, status } = storage;
  const workspace = useId() + String(guest);
  const channel = useRef<BroadcastChannel | null>(null);
  const publish = useEffectEvent(() => {
    channel.current?.postMessage({
      workspace,
      locale,
      theme,
      enabled,
      guest,
      status,
      failed,
    } satisfies Snapshot);
  });
  const receive = useEffectEvent((request: Request) => {
    if (request.type === "ready") publish();
    if (request.type === "appearance") {
      const { locale, theme } = request.change;
      if (isLocale(locale)) {
        void setLocale(locale);
        saveAppearance({ locale });
      }
      if (theme === "dark" || theme === "light" || theme === "system") {
        setTheme(theme);
        saveAppearance({ theme });
      }
    }
    if (request.type !== "history") return;
    if (request.workspace !== workspace || status === "unavailable" || status === "opening") {
      publish();
      return;
    }
    if (request.action === "retry") storage.retry();
    if (request.action === "enable") storage.setEnabled(true);
    if (request.action === "disable") storage.setEnabled(false);
  });

  useEffect(() => {
    if (!isDesktop || typeof BroadcastChannel === "undefined") return;
    try {
      channelId ??= crypto.randomUUID().replaceAll("-", "");
      channel.current = connect(channelId);
    } catch {
      return;
    }
    channel.current.onmessage = (event: MessageEvent<Request>) => receive(event.data);
    return () => {
      channel.current?.close();
      channel.current = null;
    };
  }, []);
  useEffect(() => {
    publish();
  }, [workspace, locale, theme, enabled, guest, status, failed]);

  async function open() {
    if (!channel.current || !channelId) return false;
    return openSettings(locale, channelId).catch(() => false);
  }
  return { open, failed };
}

export function useSettingsClient(name: string) {
  const { locale, setLocale } = useLocale();
  const { theme = "system", setTheme } = useTheme();
  const [state, setState] = useState<Snapshot | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const receive = useEffectEvent((next: Snapshot) => {
    if (next.locale !== locale) void setLocale(next.locale);
    if (next.theme !== theme) setTheme(next.theme);
    setState(next);
  });
  useEffect(() => {
    const port = connect(name);
    channel.current = port;
    port.onmessage = (event: MessageEvent<Snapshot>) => receive(event.data);
    port.postMessage({ type: "ready" } satisfies Request);
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if (
        event.key === "Escape" ||
        ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "w")
      ) {
        event.preventDefault();
        void controlSettings();
      }
    }
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      port.close();
      channel.current = null;
    };
  }, [name]);
  const ready = state !== null;
  useEffect(() => {
    if (ready) void controlSettings(locale);
  }, [locale, ready]);
  if (!state) return null;

  function send(message: Request) {
    channel.current?.postMessage(message);
  }
  const { workspace } = state;
  return {
    ...state,
    setEnabled(enabled: boolean) {
      setState({ ...state, enabled, status: "saving" });
      send({ type: "history", workspace, action: enabled ? "enable" : "disable" });
    },
    retry: () => send({ type: "history", workspace, action: "retry" }),
    appearance: (change: Appearance) => send({ type: "appearance", change }),
  };
}
