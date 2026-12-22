import { authClient } from "@kipivo/auth/client";
import { type AccountError, useTranslations } from "@kipivo/i18n/web";
import { Button, TextField } from "@kipivo/ui";
import { useState, type SubmitEvent } from "react";
import { api } from "./api.js";

interface PasswordSectionProps {
  hasPassword: boolean;
  onPasswordSet: () => Promise<void>;
  onSessionsRevoked: () => Promise<void>;
}

export function PasswordSection({
  hasPassword,
  onPasswordSet,
  onSessionsRevoked,
}: PasswordSectionProps) {
  const t = useTranslations("common");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<"updated" | "set" | null>(null);
  const [error, setError] = useState<AccountError | null>(null);
  const [fieldError, setFieldError] = useState<{
    field: "currentPassword" | "newPassword";
    message: "passwordRequired" | "passwordShort";
  } | null>(null);

  async function submitPassword(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const currentPassword = String(fields.get("currentPassword") ?? "");
    const newPassword = String(fields.get("newPassword") ?? "");
    const revokeOtherSessions = fields.get("revokeOtherSessions") === "on";

    if (hasPassword && !currentPassword) {
      setFieldError({ field: "currentPassword", message: "passwordRequired" });
      return;
    }
    if (!newPassword) {
      setFieldError({ field: "newPassword", message: "passwordRequired" });
      return;
    }
    if (newPassword.length < 8) {
      setFieldError({ field: "newPassword", message: "passwordShort" });
      return;
    }

    setFieldError(null);
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      if (hasPassword) {
        const result = await authClient.changePassword({
          currentPassword,
          newPassword,
          revokeOtherSessions,
        });
        if (result.error) {
          if (result.error.status >= 500) setError("unavailable");
          else if (result.error.status === 429) setError("tooManyAttempts");
          else if (result.error.code === "INVALID_PASSWORD") setError("invalidPassword");
          else setError("passwordChange");
          return;
        }
        form.reset();
        setNotice("updated");
        if (revokeOtherSessions) await onSessionsRevoked();
      } else {
        await api.account.setPassword({ newPassword });
        form.reset();
        setNotice("set");
        await onPasswordSet();
      }
    } catch {
      setError(hasPassword ? "unavailable" : "passwordSet");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-base font-semibold">{t("account.passwordHeading")}</h2>
      {!hasPassword && (
        <p className="mt-2 text-sm text-secondary">{t("account.setPasswordHint")}</p>
      )}
      <form method="post" noValidate className="mt-4 grid gap-4" onSubmit={submitPassword}>
        {hasPassword && (
          <TextField
            name="currentPassword"
            label={t("auth.currentPassword")}
            type="password"
            autoComplete="current-password"
            maxLength={128}
            required
            disabled={pending}
            error={
              fieldError?.field === "currentPassword"
                ? t(`validation.${fieldError.message}`)
                : undefined
            }
            onChange={() => {
              if (fieldError?.field === "currentPassword") setFieldError(null);
            }}
          />
        )}
        <TextField
          name="newPassword"
          label={t("auth.newPassword")}
          type="password"
          autoComplete="new-password"
          hint={t("passwordHint")}
          minLength={8}
          maxLength={128}
          required
          disabled={pending}
          error={
            fieldError?.field === "newPassword" ? t(`validation.${fieldError.message}`) : undefined
          }
          onChange={() => {
            if (fieldError?.field === "newPassword") setFieldError(null);
          }}
        />
        {hasPassword && (
          <label className="flex cursor-pointer items-center gap-2 text-sm text-secondary">
            <input type="checkbox" name="revokeOtherSessions" disabled={pending} />
            <span>{t("account.revokeOthersOnChange")}</span>
          </label>
        )}
        {error && (
          <p role="alert" className="text-sm text-accent">
            {t(`error.${error}`)}
          </p>
        )}
        {notice && (
          <p role="status" className="text-sm text-secondary">
            {t(notice === "updated" ? "account.passwordUpdated" : "account.passwordSetSuccess")}
          </p>
        )}
        <Button type="submit" className="text-sm" loading={pending} disabled={pending} matchField>
          {t(hasPassword ? "account.changePassword" : "account.setPassword")}
        </Button>
      </form>
    </section>
  );
}
