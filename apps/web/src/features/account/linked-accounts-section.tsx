import { authClient } from "@kipivo/auth/client";
import type { SocialProvider } from "@kipivo/contract/api";
import { type AccountError, useTranslations } from "@kipivo/i18n/web";
import { SettingsItemRow } from "@kipivo/ui";
import { useState } from "react";
import { providerLabelKey } from "./api.js";
import { SocialIcon } from "./social-icon.js";

export interface LinkedAccount {
  id: string;
  providerId: string;
  accountId: string;
}

interface LinkedAccountsSectionProps {
  accounts: LinkedAccount[];
  providers: SocialProvider[];
  onUnlinked: () => Promise<void>;
  embedded?: boolean;
}

export function LinkedAccountsSection({
  accounts,
  providers,
  onUnlinked,
  embedded = false,
}: LinkedAccountsSectionProps) {
  const t = useTranslations("common");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AccountError | null>(null);
  const [notice, setNotice] = useState(false);

  async function linkProvider(provider: SocialProvider) {
    setBusy(true);
    setError(null);
    setNotice(false);
    try {
      const result = await authClient.linkSocial({
        provider,
        callbackURL: "/console?account=linked",
        errorCallbackURL: "/console?account=linked",
      });
      if (result.error) setError("accountLink");
    } catch {
      setError("unavailable");
    } finally {
      setBusy(false);
    }
  }

  async function unlink(accountId: string) {
    setBusy(true);
    setError(null);
    setNotice(false);
    try {
      const result = await authClient.unlinkAccount({ accountId });
      if (result.error) {
        if (result.error.code === "SESSION_NOT_FRESH") setError("sessionNotFresh");
        else if (result.error.code === "FAILED_TO_UNLINK_LAST_ACCOUNT") setError("lastAccount");
        else setError("accountUnlink");
        return;
      }
      setNotice(true);
      await onUnlinked();
    } catch {
      setError("unavailable");
    } finally {
      setBusy(false);
    }
  }

  const linkedProviders = new Set(accounts.map((item) => item.providerId));
  const linkableProviders = providers.filter((provider) => !linkedProviders.has(provider));

  if (embedded) {
    return (
      <>
        {accounts.length === 0 && linkableProviders.length === 0 ? (
          <div className="px-4 py-3.5 text-[13.5px] text-secondary">{t("account.linkedEmpty")}</div>
        ) : (
          <>
            {accounts.map((item) => (
              <SettingsItemRow
                key={item.id}
                label={
                  <span className="inline-flex items-center gap-2">
                    <SocialIcon provider={item.providerId as SocialProvider} />
                    <span>{t(providerLabelKey(item.providerId))}</span>
                  </span>
                }
                description={t("account.connected")}
              >
                {accounts.length > 1 && (
                  <button
                    type="button"
                    className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg border border-line bg-surface px-3 text-xs font-medium text-secondary transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
                    disabled={busy}
                    onClick={() => void unlink(item.id)}
                  >
                    {t("account.disconnect")}
                  </button>
                )}
              </SettingsItemRow>
            ))}

            {linkableProviders.map((provider) => (
              <SettingsItemRow
                key={provider}
                label={
                  <span className="inline-flex items-center gap-2">
                    <SocialIcon provider={provider} />
                    <span>{t(providerLabelKey(provider))}</span>
                  </span>
                }
                description={t("account.linkedEmpty")}
              >
                <button
                  type="button"
                  className="inline-flex h-8.5 cursor-pointer items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink transition-colors hover:bg-hover disabled:opacity-50"
                  disabled={busy}
                  onClick={() => void linkProvider(provider)}
                >
                  <span>{t("account.connect", { provider: t(providerLabelKey(provider)) })}</span>
                </button>
              </SettingsItemRow>
            ))}
          </>
        )}

        {(error || notice) && (
          <div className="px-4 py-2.5 text-xs">
            {error && (
              <p role="alert" className="text-destructive">
                {t(`error.${error}`)}
              </p>
            )}
            {notice && (
              <p role="status" className="text-secondary">
                {t("account.disconnected")}
              </p>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <section className="web-card p-5 sm:p-6">
      <h2 className="text-base font-semibold tracking-tight">{t("account.linkedHeading")}</h2>
      <ul className="mt-4 grid gap-3">
        {accounts.length === 0 ? (
          <li className="text-sm text-secondary">{t("account.linkedEmpty")}</li>
        ) : (
          accounts.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line px-3.5 py-2.5 text-sm"
            >
              <div className="min-w-0">
                <p className="font-medium wrap-anywhere">{t(providerLabelKey(item.providerId))}</p>
                <p className="text-xs text-secondary">{t("account.connected")}</p>
              </div>
              {accounts.length > 1 && (
                <button
                  type="button"
                  className="cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium text-secondary transition-colors hover:bg-hover hover:text-ink disabled:opacity-50"
                  disabled={busy}
                  onClick={() => void unlink(item.id)}
                >
                  {t("account.disconnect")}
                </button>
              )}
            </li>
          ))
        )}
      </ul>
      {linkableProviders.length > 0 && (
        <div className="mt-4 grid gap-2">
          {linkableProviders.map((provider) => (
            <button
              key={provider}
              type="button"
              className="btn-secondary min-h-10 w-full rounded-xl text-sm disabled:opacity-50"
              disabled={busy}
              onClick={() => void linkProvider(provider)}
            >
              <SocialIcon provider={provider} />
              <span>{t("account.connect", { provider: t(providerLabelKey(provider)) })}</span>
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {t(`error.${error}`)}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 text-sm text-secondary">
          {t("account.disconnected")}
        </p>
      )}
    </section>
  );
}
