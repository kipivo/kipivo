import { usePreferences, useTranslations } from "@kipivo/i18n/desktop";
import { Preferences } from "@kipivo/ui";
import { useState } from "react";
import { Dialog } from "./dialog.tsx";
import type { ChatController } from "./use-chat.ts";

export function Settings({
  storage,
  close,
}: {
  storage: ChatController["work"]["storage"];
  close: () => void;
}) {
  const t = useTranslations("app");
  const preferences = usePreferences();
  const [confirm, setConfirm] = useState(false);
  const { enabled, status, setEnabled } = storage;
  return (
    <Dialog title={t("studio.settings")} close={close}>
      <div className="studio-body space-y-5 p-5">
        <section className="space-y-2.5">
          <h3 className="font-medium">{t("studio.general")}</h3>
          <div className="flex flex-wrap gap-3">
            <Preferences {...preferences} />
          </div>
        </section>
        <section className="space-y-2.5 border-t border-line pt-4">
          <label className="flex items-center justify-between gap-3 font-medium">
            {t("studio.historyLabel")}
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-accent"
              checked={enabled}
              disabled={status === "unavailable" || status === "opening"}
              onChange={(e) => (e.target.checked ? setEnabled(true) : setConfirm(true))}
            />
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
        </section>
      </div>
    </Dialog>
  );
}
