import { authClient } from "@kipivo/auth/client";
import { type AccountError, useTranslations } from "@kipivo/i18n/web";
import { Button, TextField } from "@kipivo/ui";
import { useEffect, useState, type SubmitEvent } from "react";

interface ProfileSectionProps {
  initialName: string;
  onSaved: () => Promise<void>;
}

export function ProfileSection({ initialName, onSaved }: ProfileSectionProps) {
  const t = useTranslations("common");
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

  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-base font-semibold">{t("account.profileHeading")}</h2>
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
        {error && (
          <p role="alert" className="text-sm text-accent">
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
