import { PasswordResetRequestInputSchema } from "@kipivo/auth";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import { useTranslations } from "@kipivo/i18n/web";
import { createAuthClient } from "@kipivo/auth/client";
import { Badge, Button } from "@kipivo/ui/web";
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
    <div className="mx-auto max-w-md space-y-5 rounded-xl border border-border bg-card p-6">
      <div className="space-y-1">
        <Badge tone="info">{t("forgot.recovery")}</Badge>
        <h1 className="text-xl font-semibold text-foreground">{t("forgot.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("forgot.text")}</p>
      </div>
      <div className="space-y-3">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@company.com"
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
        />
        <Button variant="primary" className="w-full" onClick={() => void handleRequest()}>
          {t("forgot.send")}
        </Button>
      </div>
      {status && (
        <p className="text-sm text-muted-foreground" role="status">
          {t(status)}
        </p>
      )}
      {devToken && (
        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
          <p className="font-semibold text-amber-500">{t("forgot.token")}</p>
          <code className="block break-all font-mono text-foreground">{devToken}</code>
          <Link
            to="/reset-password"
            search={{ token: devToken }}
            className="inline-block font-medium text-primary underline"
          >
            {t("forgot.continue")}
          </Link>
        </div>
      )}
    </div>
  );
}
