import { isLocale } from "@kipivo/i18n";
import { usePreferences, useTranslations } from "@kipivo/i18n/desktop";
import { Preferences } from "@kipivo/ui";
import { History, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { saveAppearance, type Appearance } from "../../lib/agent.js";
import { Dialog } from "./dialog.js";
import type { ChatController } from "./use-chat.js";
import { useSettingsClient } from "./use-settings.js";

type Storage = Pick<ChatController["work"]["storage"], "status" | "guest" | "enabled" | "retry"> & {
  setEnabled: (value: boolean) => void;
};

function SettingsBody({
  storage,
  appearance,
  failed,
  standalone = false,
}: {
  storage: Storage;
  appearance: (change: Appearance) => void;
  failed: boolean;
  standalone?: boolean;
}) {
  const t = useTranslations("app");
  const { language, theme } = usePreferences();
  const [confirm, setConfirm] = useState(false);
  const { enabled, status, setEnabled } = storage;
  const card = "rounded-2xl border border-line bg-surface px-4";
  return (
    <div className={standalone ? "space-y-5 p-6 narrow:p-4" : "studio-body space-y-5 p-5"}>
      <section className="space-y-2.5">
        <h2 className="flex items-center gap-2 font-medium">
          {standalone && <SlidersHorizontal aria-hidden="true" className="size-4 text-secondary" />}
          {t("studio.general")}
        </h2>
        <div className={standalone ? card : "flex flex-wrap gap-3"}>
          <Preferences
            layout={standalone ? "rows" : "inline"}
            language={{
              ...language,
              onChange(value) {
                language.onChange(value);
                if (isLocale(value)) appearance({ locale: value });
              },
            }}
            theme={theme}
            onThemeChange={(value) => appearance({ theme: value })}
          />
        </div>
        {failed && (
          <p role="alert" className="text-xs/5 text-accent">
            {t("studio.preferencesError")}
          </p>
        )}
      </section>
      <section className={standalone ? "space-y-2.5" : "border-t border-line pt-4"}>
        {standalone && (
          <h2 className="flex items-center gap-2 font-medium">
            <History aria-hidden="true" className="size-4 text-secondary" />
            {t("studio.history")}
          </h2>
        )}
        <div className={standalone ? card + " space-y-2 py-3.5" : "space-y-2.5"}>
          <label className="flex items-center justify-between gap-3 font-medium">
            {t("studio.historyLabel")}
            <span className="relative inline-flex shrink-0">
              <input
                type="checkbox"
                className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
                checked={enabled}
                disabled={status === "unavailable" || status === "opening"}
                onChange={(e) => (e.target.checked ? setEnabled(true) : setConfirm(true))}
              />
              <span
                aria-hidden="true"
                className="pointer-events-none flex h-5 w-8.5 items-center rounded-full bg-secondary/35 p-0.5 peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent peer-disabled:opacity-50 after:size-4 after:rounded-full after:bg-white after:shadow-sm peer-checked:after:translate-x-3.5 motion-safe:after:transition-transform"
              />
            </span>
          </label>
          <p className="studio-note">
            {status !== "unavailable" &&
              t(storage.guest ? "studio.guestHistory" : "studio.accountHistory")}{" "}
            {t("studio.historyHelp")}
          </p>
          {confirm ? (
            <div className="rounded-xl bg-hover p-3">
              <p>{t(storage.guest ? "studio.guestDelete" : "studio.historyDelete")}</p>
              <div className="mt-2 flex flex-wrap justify-end">
                <button className="tool" onClick={() => setConfirm(false)}>
                  {t("studio.cancel")}
                </button>
                <button
                  className="tool text-accent"
                  onClick={() => {
                    setEnabled(false);
                    setConfirm(false);
                  }}
                >
                  {t("studio.disable")}
                </button>
              </div>
            </div>
          ) : (
            <p role="status" className="studio-note">
              {t(
                status === "unavailable"
                  ? "studio.historyUnavailable"
                  : status === "saving"
                    ? "studio.saving"
                    : status === "error"
                      ? "studio.saveError"
                      : enabled
                        ? "studio.saved"
                        : "studio.historyOff",
              )}
            </p>
          )}
          {status === "error" && (
            <button className="tool" onClick={storage.retry}>
              {t("retry")}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

export function SettingsWindow({ channel }: { channel: string }) {
  const t = useTranslations("app");
  const client = useSettingsClient(channel);
  return (
    <main className="h-dvh overflow-auto bg-canvas text-sm text-ink" aria-busy={!client}>
      <h1 className="sr-only">{t("studio.settings")}</h1>
      {client ? (
        <SettingsBody
          key={client.workspace}
          storage={client}
          appearance={client.appearance}
          failed={client.failed}
          standalone
        />
      ) : (
        <p className="studio-note p-6">{t("studio.loadingHistory")}</p>
      )}
    </main>
  );
}

// Keep a keyboard-accessible fallback if the OS cannot create another WebView.
export function Settings({
  storage,
  close,
  failed,
}: {
  storage: Storage;
  close: () => void;
  failed: boolean;
}) {
  const t = useTranslations("app");
  return (
    <Dialog title={t("studio.settings")} close={close}>
      <SettingsBody storage={storage} appearance={saveAppearance} failed={failed} />
    </Dialog>
  );
}
