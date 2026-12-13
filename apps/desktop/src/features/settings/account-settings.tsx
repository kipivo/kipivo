import { LanguageSelect, useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { Badge, Button } from "@kipivo/ui/web";
import { useState } from "react";
import type { CoreHealthSnapshot, DesktopAuthAccount } from "../../lib/desktop-account";

type SignOut = { onSignOut: () => Promise<void> };

export function SignOutAction({ onSignOut }: SignOut) {
  const t = useTranslations();
  const [state, setState] = useState<"idle" | "confirm" | "pending">("idle");
  if (state === "idle")
    return (
      <Button variant="ghost" className="text-destructive" onClick={() => setState("confirm")}>
        {t("common.signOut")}
      </Button>
    );
  const busy = state === "pending";
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span role="status">{t("desktop.signOut")}</span>
      <Button disabled={busy} variant="secondary" onClick={() => setState("idle")}>
        {t("common.cancel")}
      </Button>
      <Button
        disabled={busy}
        variant="destructive"
        onClick={() => {
          setState("pending");
          void onSignOut().finally(() => setState("idle"));
        }}
      >
        {t("desktop.confirm")}
      </Button>
    </div>
  );
}

export function AccountSettings({
  account,
  health,
  onSetup,
  onSignOut,
}: SignOut & {
  account: DesktopAuthAccount;
  health: CoreHealthSnapshot | null;
  onSetup: () => void;
}) {
  const t = useTranslations();
  const { locale } = useLocale();
  const { user, expiresAt } = account;
  return (
    <div className="divide-y divide-border">
      <div className="flex items-center gap-4 pb-5">
        <span
          aria-hidden="true"
          className="grid size-12 shrink-0 place-items-center rounded-full bg-muted text-lg font-semibold"
        >
          {Array.from(user.name.trim() || user.email)[0]?.toUpperCase()}
        </span>
        <div className="min-w-0 break-words">
          <h2 className="text-base font-semibold">{user.name}</h2>
          <p className="text-muted-foreground">{user.email}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 py-4">
        <span>{t("desktop.expires")}</span>
        <time className="text-muted-foreground tabular-nums" dateTime={expiresAt}>
          {new Date(expiresAt).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
        </time>
      </div>
      <div className="flex items-center justify-between gap-2 py-4">
        <span>{t("common.language")}</span>
        <LanguageSelect />
      </div>
      <div className="flex items-start justify-between gap-3 py-4">
        <details className="min-w-0">
          <summary className="cursor-pointer">
            {t("desktop.device")}{" "}
            <Badge tone={health ? "success" : "warning"} dot>
              {health ? t("common.connected") : t("common.offline")}
            </Badge>
          </summary>
          {health && (
            <div className="mt-2 space-y-1 break-all text-xs text-muted-foreground">
              <p>{t("setup.host", { id: health.hostId })}</p>
              <p>
                {t("setup.version")} {health.version}
              </p>
              <p>
                {t("setup.runner")}{" "}
                {health.runnerConnected ? t("setup.connected") : t("setup.standby")}
              </p>
            </div>
          )}
        </details>
        <Button size="sm" variant="secondary" onClick={onSetup}>
          {t("cockpit.setup")}
        </Button>
      </div>
      <div className="pt-4">
        <SignOutAction onSignOut={onSignOut} />
      </div>
    </div>
  );
}
