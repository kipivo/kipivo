import { authClient } from "@kipivo/auth/client";
import { type AccountError, type ValidationError, useTranslations } from "@kipivo/i18n/web";
import { Button, KipivoIcon, TextField } from "@kipivo/ui";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState, type SubmitEvent } from "react";

export const Route = createFileRoute("/(auth)/reset-password")({
  validateSearch: ({ token, error }) => ({
    token: typeof token === "string" ? token : "",
    error: typeof error === "string" ? error : "",
  }),
  headers: () => ({
    "Cache-Control": "no-store",
    "Content-Security-Policy": "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const t = useTranslations("common");
  const { token, error: linkError } = Route.useSearch();
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<AccountError | null>(null);
  const [fieldError, setFieldError] = useState<ValidationError | null>(null);

  if (linkError || !token) {
    return (
      <div className="web-card w-full min-w-0 max-w-[25rem] p-6 text-center sm:p-8">
        <div className="mx-auto grid size-13 place-items-center rounded-2xl border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
          <KipivoIcon size={32} />
        </div>
        <h1 className="mt-5 text-2xl font-semibold tracking-[-0.03em]">{t("auth.resetHeading")}</h1>
        <p role="alert" className="mt-4 text-sm text-destructive text-pretty">
          {t("auth.resetInvalid")}
        </p>
        <Link to="/login" className="mt-6 inline-block text-sm underline underline-offset-4">
          {t("returnHome")}
        </Link>
      </div>
    );
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || done) return;
    const fields = new FormData(event.currentTarget);
    const newPassword = String(fields.get("newPassword") ?? "");
    if (!newPassword) {
      setFieldError("passwordRequired");
      return;
    }
    if (newPassword.length < 8) {
      setFieldError("passwordShort");
      return;
    }
    setFieldError(null);
    setError(null);
    setPending(true);
    try {
      const result = await authClient.resetPassword({ newPassword, token });
      if (result.error) {
        if (result.error.status >= 500) setError("unavailable");
        else if (result.error.status === 429) setError("tooManyAttempts");
        else setError("resetPassword");
        return;
      }
      setDone(true);
    } catch {
      setError("unavailable");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="web-card w-full min-w-0 max-w-[25rem] p-6 sm:p-8">
      <div className="mx-auto grid size-13 place-items-center rounded-2xl border border-line bg-canvas shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
        <KipivoIcon size={32} />
      </div>
      <h1 className="mt-5 text-center text-2xl font-semibold tracking-[-0.03em]">
        {t("auth.resetHeading")}
      </h1>
      {done ? (
        <div className="mt-5 text-center">
          <p role="status" className="text-sm text-secondary text-pretty">
            {t("auth.resetSuccess")}
          </p>
          <Link
            to="/login"
            className="mt-6 inline-block text-sm font-medium underline underline-offset-4"
          >
            {t("signIn")}
          </Link>
        </div>
      ) : (
        <form method="post" noValidate className="mt-8 grid gap-5" onSubmit={submit}>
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
            error={fieldError ? t(`validation.${fieldError}`) : undefined}
            onChange={() => {
              if (fieldError) setFieldError(null);
            }}
          />
          {error && (
            <p role="alert" className="text-center text-sm text-destructive">
              {t(`error.${error}`)}
            </p>
          )}
          <Button type="submit" className="text-sm" loading={pending} disabled={pending} matchField>
            {t("auth.resetSubmit")}
          </Button>
        </form>
      )}
    </div>
  );
}
