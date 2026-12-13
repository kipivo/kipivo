import { type BotDestination } from "../bot/bot-quick-access";
import { useTranslations } from "@kipivo/i18n/desktop";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { useEffect, useEffectEvent } from "react";
import { readStoredAccount, isTauriRuntime } from "../../adapters/desktop-session";

export function useFloatingChat({
  userId,
  connected,
  onboardingDone,
  onOpen,
  onError,
}: {
  userId?: string;
  connected: boolean;
  onboardingDone: boolean;
  onOpen: (link: BotDestination) => void;
  onError: (message: string) => void;
}) {
  const t = useTranslations();
  function currentAccount() {
    return !!userId && readStoredAccount()?.user.id === userId;
  }
  function openChat() {
    if (!currentAccount()) return;
    void invoke("kipivo_open_chat", { userId }).catch(() => onError(t("desk.chatError")));
  }
  const handleFloating = useEffectEvent((link?: BotDestination & { userId: string }) => {
    if (!currentAccount()) return;
    if (!link) {
      openChat();
      return;
    }
    if (link.userId !== userId) return;
    onOpen({ ...link, id: crypto.randomUUID(), threadId: link.threadId ?? undefined });
  });
  useEffect(() => {
    if (!userId || !onboardingDone || !connected || !isTauriRuntime()) return;
    let live = true;
    const events = [
      listen("kipivo://floating-chat", () => {
        if (live) handleFloating();
      }),
      listen<BotDestination & { userId: string }>("kipivo://floating-open", (event) => {
        if (live) handleFloating(event.payload);
      }),
    ];
    return () => {
      live = false;
      for (const event of events) void event.then((remove) => remove()).catch(() => {});
    };
  }, [userId, connected, onboardingDone]);

  return openChat;
}
