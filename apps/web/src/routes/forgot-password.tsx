import { createAuthClient } from "@kipivo/auth/client";
import { Badge, Button } from "@kipivo/ui/web";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";

export const Route = createFileRoute("/forgot-password")({
  component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [devToken, setDevToken] = useState<string | null>(null);

  async function handleRequest() {
    if (!email.trim()) return;
    setStatus(null);
    try {
      const res = await authClient.requestPasswordReset({ email: email.trim() });
      setDevToken(res.devToken ?? null);
      setStatus(
        res.devToken
          ? "Reset token issued in Dev Outbox. Use the link below to set a new password."
          : "If an account exists for that email, a password reset link has been sent.",
      );
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to request password reset");
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-5 rounded-xl border border-border bg-card p-6">
      <div className="space-y-1">
        <Badge tone="info">Account Recovery</Badge>
        <h1 className="text-xl font-semibold text-foreground">Reset your password</h1>
        <p className="text-sm text-muted-foreground">
          Enter your account email and we will issue a 15-minute single-use recovery token.
        </p>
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
          Send Reset Link
        </Button>
      </div>
      {status && <p className="text-sm text-muted-foreground">{status}</p>}
      {devToken && (
        <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
          <p className="font-semibold text-amber-500">Dev Outbox Token</p>
          <code className="block break-all font-mono text-foreground">{devToken}</code>
          <Link
            to="/reset-password"
            search={{ token: devToken }}
            className="inline-block font-medium text-primary underline"
          >
            Continue to Reset Password →
          </Link>
        </div>
      )}
    </div>
  );
}
