import { createAuthClient } from "@kipivo/auth/client";
import { Badge, Button } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

export const Route = createFileRoute("/reset-password")({
  validateSearch: (search: Record<string, unknown>) => ({
    token: typeof search.token === "string" ? search.token : "",
  }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { token: initialToken } = Route.useSearch();
  const navigate = useNavigate();
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl: "" }), []);
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState("");
  const [status, setStatus] = useState<string | null>(null);

  async function handleConfirm() {
    if (!token.trim() || newPassword.length < 8) {
      setStatus("Provide a valid reset token and a password of at least 8 characters.");
      return;
    }
    setStatus(null);
    try {
      await authClient.confirmPasswordReset({ token: token.trim(), newPassword });
      setStatus("Password updated. Redirecting to sign in...");
      await navigate({ to: "/sign-in" });
    } catch (err) {
      setStatus(err instanceof Error ? err.message : "Failed to reset password");
    }
  }

  return (
    <div className="mx-auto max-w-md space-y-5 rounded-xl border border-border bg-card p-6">
      <div className="space-y-1">
        <Badge tone="info">Set New Password</Badge>
        <h1 className="text-xl font-semibold text-foreground">Confirm password reset</h1>
      </div>
      <div className="space-y-3">
        <input
          type="text"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="One-time reset token"
          className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
        />
        <input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="New password (min 8 characters)"
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
        />
        <Button variant="primary" className="w-full" onClick={() => void handleConfirm()}>
          Update Password
        </Button>
      </div>
      {status && <p className="text-sm text-amber-500">{status}</p>}
    </div>
  );
}
