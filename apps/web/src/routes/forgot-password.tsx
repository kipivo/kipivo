import { PasswordResetRequestInputSchema } from "@kipivo/auth";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import { useTranslations } from "@kipivo/i18n/web";
import { createAuthClient } from "@kipivo/auth/client";
import { Alert, Badge, Button, Input } from "@kipivo/ui/web";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";

export const Route = createFileRoute("/forgot-password")({
  component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
  const t = useTranslations();
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<
    AuthErrorKey | "forgot.issued" | "forgot.sent" | "forgot.error" | null
  >(null);
  const [devToken, setDevToken] = useState<string | null>(null);

  async function handleRequest() {
    setDevToken(null);
    if (!PasswordResetRequestInputSchema.safeParse({ email: email.trim() }).success) {
      setStatus("common.authErrors.invalidEmail");
      return;
    }
    setStatus(null);
    try {
      const res = await authClient.requestPasswordReset({ email: email.trim() });
      setDevToken(res.devToken ?? null);
      setStatus(res.devToken ? "forgot.issued" : "forgot.sent");
    } catch (err) {
      const key = authErrorKey(err);
      setStatus(key === "common.authErrors.failed" ? "forgot.error" : key);
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-5 rounded-panel border border-border bg-card p-6 shadow-card">
      <div className="space-y-1.5">
        <Badge tone="info">{t("forgot.recovery")}</Badge>
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t("forgot.title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("forgot.text")}</p>
      </div>
      <div className="space-y-3">
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
        />
        <Button variant="primary" className="w-full" onClick={() => void handleRequest()}>
          {t("forgot.send")}
        </Button>
      </div>
      {status && (
        <Alert tone={status === "forgot.error" || status.startsWith("common.") ? "error" : "info"}>
          {t(status)}
        </Alert>
      )}
      {devToken && (
        <div className="space-y-2 rounded-control border border-warning/40 bg-warning-soft p-3.5 text-xs">
          <p className="font-semibold text-warning">{t("forgot.token")}</p>
          <code className="block break-all font-mono text-foreground">{devToken}</code>
          <Link
            to="/reset-password"
            search={{ token: devToken }}
            className="inline-block font-medium text-accent-foreground underline underline-offset-4"
          >
            {t("forgot.continue")}
          </Link>
        </div>
      )}
    </div>
  );
}
