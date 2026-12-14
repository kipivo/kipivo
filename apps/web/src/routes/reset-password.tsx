import { AUTH_ROUTES, PasswordResetConfirmInputSchema } from "@kipivo/auth";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import { useTranslations } from "@kipivo/i18n/web";
import { createAuthClient } from "@kipivo/auth/client";
import { Alert, Badge, Button, Input } from "@kipivo/ui/web";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useId, useMemo, useState } from "react";

export const Route = createFileRoute("/reset-password")({
  validateSearch: (search: Record<string, unknown>) => ({
    token: typeof search.token === "string" ? search.token : "",
  }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const t = useTranslations();
  const { token: initialToken } = Route.useSearch();
  const navigate = useNavigate();
  const tokenId = useId();
  const passwordId = useId();
  const hintId = useId();
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<
    AuthErrorKey | "reset.invalid" | "reset.success" | "reset.error" | null
  >(null);

  const isError = status !== null && status !== "reset.success";

  async function handleConfirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!PasswordResetConfirmInputSchema.safeParse({ token: token.trim(), newPassword }).success) {
      setStatus("reset.invalid");
      return;
    }
    setSubmitting(true);
    setStatus(null);
    try {
      await authClient.confirmPasswordReset({ token: token.trim(), newPassword });
      setStatus("reset.success");
      await navigate({ to: AUTH_ROUTES.signIn, search: { reset: "1" } as never });
    } catch (err) {
      const key = authErrorKey(err);
      setStatus(key === "common.authErrors.failed" ? "reset.error" : key);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-5 rounded-panel border border-border bg-card p-6 shadow-card">
      <div className="space-y-1.5">
        <Badge tone="info">{t("reset.password")}</Badge>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">{t("reset.title")}</h1>
      </div>
      <form noValidate className="space-y-3" onSubmit={(event) => void handleConfirm(event)}>
        <div className="grid gap-1.5">
          <label htmlFor={tokenId} className="text-xs font-medium text-foreground">
            {t("reset.tokenLabel")}
          </label>
          <Input
            id={tokenId}
            type="text"
            required
            disabled={submitting}
            aria-invalid={isError}
            value={token}
            onChange={(e) => {
              setToken(e.target.value);
              if (isError) setStatus(null);
            }}
            placeholder={t("reset.token")}
            className="font-mono text-xs"
          />
        </div>
        <div className="grid gap-1.5">
          <label htmlFor={passwordId} className="text-xs font-medium text-foreground">
            {t("reset.newPasswordLabel")}
          </label>
          <div className="relative">
            <Input
              id={passwordId}
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              maxLength={128}
              required
              disabled={submitting}
              aria-invalid={isError}
              aria-describedby={hintId}
              value={newPassword}
              onChange={(e) => {
                setNewPassword(e.target.value);
                if (isError) setStatus(null);
              }}
              placeholder={t("reset.placeholder")}
              className="pr-24"
            />
            <button
              type="button"
              aria-pressed={showPassword}
              className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? t("auth.hide") : t("auth.show")}
            </button>
          </div>
          <p id={hintId} className="text-[11px] text-muted-foreground">
            {t("auth.passwordHint")}
          </p>
        </div>
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          loading={submitting}
          disabled={submitting}
        >
          {submitting ? t("reset.updating") : t("reset.update")}
        </Button>
      </form>
      {status && <Alert tone={isError ? "error" : "info"}>{t(status)}</Alert>}
      <div className="border-t border-border pt-3 text-center text-xs">
        <Link
          to={AUTH_ROUTES.signIn}
          className="text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
        >
          {t("forgot.backToSignIn")}
        </Link>
      </div>
    </div>
  );
}
