import { authClient } from "@kipivo/auth/client";
import { type AccountError, useLocale, useTranslations } from "@kipivo/i18n/web";
import { Button, SettingsItemRow, TextField } from "@kipivo/ui";
import { useEffect, useId, useState, type SubmitEvent } from "react";
import { formatSessionDate } from "./session-utils.js";

interface ProfileSectionProps {
  initialName: string;
  createdAt?: string;
  onSaved: () => Promise<void>;
  embedded?: boolean;
}

export function ProfileSection({
  initialName,
  createdAt,
  onSaved,
  embedded = false,
}: ProfileSectionProps) {
  const t = useTranslations("common");
  const { locale } = useLocale();
  const inputId = useId();
  const [name, setName] = useState(initialName);
  const [nameError, setNameError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<AccountError | null>(null);

  useEffect(() => {
    setName(initialName);
  }, [initialName]);

  async function saveProfile(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t("validation.nameRequired"));
      return;
    }
    setNameError(undefined);
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      const result = await authClient.updateUser({ name: trimmed });
      if (result.error) {
        setError(result.error.status >= 500 ? "unavailable" : "profileUpdate");
        return;
      }
      await onSaved();
      setSaved(true);
    } catch {
      setError("unavailable");
    } finally {
      setPending(false);
    }
  }

  if (embedded) {
    return (
      <form method="post" noValidate onSubmit={saveProfile}>
        <SettingsItemRow
          label={t("name")}
          htmlFor={inputId}
          description={
            nameError ? (
              <span role="alert" className="text-destructive">
                {nameError}
              </span>
            ) : error ? (
              <span role="alert" className="text-destructive">
                {t(`error.${error}`)}
              </span>
            ) : saved ? (
              <span role="status" className="text-secondary">
                {t("account.profileSaved")}
              </span>
            ) : undefined
          }
        >
          <input
            id={inputId}
            name="profileName"
            type="text"
            value={name}
            maxLength={80}
            required
            disabled={pending}
            aria-invalid={Boolean(nameError) || undefined}
            onChange={(event) => {
              setName(event.target.value);
              setNameError(undefined);
              setSaved(false);
            }}
            className="h-8.5 w-full min-w-0 rounded-lg border border-input bg-surface px-3 text-[13.5px] text-ink outline-none transition-colors focus-visible:border-ink/45 disabled:opacity-50 sm:w-48"
          />
          <Button
            type="submit"
            size="sm"
            loading={pending}
            disabled={pending}
            className="h-8.5 rounded-lg px-3 text-xs"
          >
            {t("account.saveProfile")}
          </Button>
        </SettingsItemRow>
      </form>
    );
  }

  return (
    <section className="web-card p-5 sm:p-6">
      <h2 className="text-base font-semibold tracking-tight">{t("account.profileHeading")}</h2>
      <form method="post" noValidate className="mt-4 grid gap-4" onSubmit={saveProfile}>
        <TextField
          name="profileName"
          label={t("name")}
          value={name}
          maxLength={80}
          required
          disabled={pending}
          error={nameError}
          onChange={(event) => {
            setName(event.target.value);
            setNameError(undefined);
            setSaved(false);
          }}
        />
        {createdAt && (
          <p className="text-xs text-secondary">
            {t("account.memberSince", { date: formatSessionDate(createdAt, locale) })}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t(`error.${error}`)}
          </p>
        )}
        {saved && (
          <p role="status" className="text-sm text-secondary">
            {t("account.profileSaved")}
          </p>
        )}
        <Button type="submit" className="text-sm" loading={pending} disabled={pending} matchField>
          {t("account.saveProfile")}
        </Button>
      </form>
    </section>
  );
}
