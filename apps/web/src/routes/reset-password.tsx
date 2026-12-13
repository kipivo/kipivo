import { PasswordResetConfirmInputSchema } from "@kipivo/auth";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import { useTranslations } from "@kipivo/i18n/web";
import { createAuthClient } from "@kipivo/auth/client";
import { Alert, Badge, Button, Input } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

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
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState("");
  const [status, setStatus] = useState<
    AuthErrorKey | "reset.invalid" | "reset.success" | "reset.error" | null
  >(null);

  async function handleConfirm() {
    if (!PasswordResetConfirmInputSchema.safeParse({ token: token.trim(), newPassword }).success) {
      setStatus("reset.invalid");
      return;
    }
    setStatus(null);
    try {
      await authClient.confirmPasswordReset({ token: token.trim(), newPassword });
      setStatus("reset.success");
      await navigate({ to: "/sign-in" });
    } catch (err) {
      const key = authErrorKey(err);
      setStatus(key === "common.authErrors.failed" ? "reset.error" : key);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-5 rounded-panel border border-border bg-card p-6 shadow-card">
      <div className="space-y-1.5">
        <Badge tone="info">{t("reset.password")}</Badge>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">{t("reset.title")}</h1>
      </div>
      <div className="space-y-3">
        <Input
          type="text"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder={t("reset.token")}
          className="font-mono text-xs"
        />
        <Input
          type="password"
          autoComplete="new-password"
          maxLength={128}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder={t("reset.placeholder")}
        />
        <Button variant="primary" className="w-full" onClick={() => void handleConfirm()}>
          {t("reset.update")}
        </Button>
      </div>
      {status && <Alert tone={status === "reset.success" ? "info" : "error"}>{t(status)}</Alert>}
    </div>
  );
}
