import type { CoreRpcClient } from "@kipivo/client";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotDesk } from "@kipivo/protocol/domain";
import { dailyBrief, deliveryDay } from "../lib/bot-workbench";

export function useDaily(
  rpc: CoreRpcClient,
  data: BotDesk | undefined,
  userId: string | undefined,
  changed: string[],
) {
  const t = useTranslations();
  const key = "kipivo.daily." + JSON.stringify(userId);
  const [settings, save] = useState<{ time: string; muted: string[] }>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? "null");
      if (
        typeof parsed?.time === "string" &&
        Array.isArray(parsed.muted) &&
        parsed.muted.every((id: unknown) => typeof id === "string")
      )
        return { time: parsed.time, muted: parsed.muted };
    } catch {
      /* No consent without persisted settings. */
    }
    return { time: "", muted: [] };
  });
  const [failed, fail] = useState(false);
  function update(value: typeof settings) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      save(value);
      fail(false);
    } catch {
      fail(true);
    }
  }
  const count = changed.filter((id) => !settings.muted.includes(id)).length;
  const brief = t("preview.dailyStats", {
    ...dailyBrief(data?.events ?? [], settings.muted),
    changes: count,
  });
  useEffect(() => {
    if (!settings.time || !userId || !data?.background) return;
    try {
      const today = deliveryDay(
        new Date(),
        settings.time,
        localStorage.getItem(key + ".delivered"),
      );
      if (!today) return;
      if (typeof Notification === "undefined" || Notification.permission !== "granted") {
        fail(true);
        return;
      }
      let live = true;
      void rpc.assistant
        .digest({ active: document.hasFocus() && document.visibilityState === "visible" })
        .then((result) => {
          if (!live || result === "defer") return;
          // No user data on the lock screen. The full report stays in the dashboard.
          localStorage.setItem(key + ".delivered", today);
          if (result === "skip") return;
          const title = t("preview.digestTitle");
          fail(false);
          if ("__TAURI_INTERNALS__" in window) {
            void invoke("plugin:notification|notify", { options: { title, body: brief } }).catch(
              () => {
                fail(true);
              },
            );
          } else new Notification(title, { body: brief });
        })
        .catch(() => {
          if (live) fail(true);
        });
      return () => {
        live = false;
      };
    } catch {
      fail(true);
    }
  }, [rpc, key, data, brief, settings.time, userId, t]);
  return {
    brief,
    failed,
    ...settings,
    async enable(time: string) {
      if (time) {
        try {
          if (
            typeof Notification === "undefined" ||
            (await Notification.requestPermission()) !== "granted"
          ) {
            fail(true);
            return;
          }
        } catch {
          fail(true);
          return;
        }
      }
      update({ ...settings, time });
    },
    toggle(id: string) {
      update({
        ...settings,
        muted: settings.muted.includes(id)
          ? settings.muted.filter((x) => x !== id)
          : [...settings.muted, id],
      });
    },
  };
}
