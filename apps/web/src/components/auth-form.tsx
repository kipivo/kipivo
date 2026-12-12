import type { AuthSession } from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { AuthCard, type AuthSubmitPayload, Badge, Button } from "@kipivo/ui/web";
import { Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface AuthFormProps {
  mode: "sign-in" | "sign-up";
  nativeSurface?: "desktop" | "mobile" | "cli";
  apiBaseUrl?: string;
}

function surfaceLabel(surface: "desktop" | "mobile" | "cli"): string {
  if (surface === "desktop") return "Desktop";
  if (surface === "mobile") return "Mobile";
  return "CLI";
}

function notifyAuthChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("kipivo:auth-changed"));
  }
}

export function AuthForm({ mode, nativeSurface, apiBaseUrl = "" }: AuthFormProps) {
  const navigate = useNavigate();
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<"info" | "error">("info");
  const [existingSession, setExistingSession] = useState<AuthSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [approving, setApproving] = useState(false);

  // Magic link verification state (triggered when user submits the built-in Magic link tab or opens ?magic_token=...)
  const [magicPendingEmail, setMagicPendingEmail] = useState<string | null>(null);
  const [magicTokenInput, setMagicTokenInput] = useState("");
  const [devMagicToken, setDevMagicToken] = useState<string | null>(null);

  const authClient = useMemo(() => createAuthClient({ apiBaseUrl }), [apiBaseUrl]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tokenFromUrl = params.get("magic_token");
      if (tokenFromUrl) {
        setMagicPendingEmail("your email link");
        setMagicTokenInput(tokenFromUrl);
      }
    }

    let cancelled = false;
    void authClient
      .getSession()
      .then((session) => {
        if (!cancelled) setExistingSession(session);
      })
      .catch(() => {
        if (!cancelled) setExistingSession(null);
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authClient]);

  const completeNativeRedirect = useCallback(async (): Promise<boolean> => {
    if (!nativeSurface) return false;
    const params = new URLSearchParams(window.location.search);
    const codeChallenge = params.get("code_challenge");
    const state = params.get("state");
    const redirectUri = params.get("redirect_uri");
    if (!codeChallenge || !state || !redirectUri) {
      return false;
    }

    const res = await fetch(`${apiBaseUrl}/api/auth/native/issue`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: nativeSurface, codeChallenge, redirectUri }),
    });
    if (!res.ok) throw new Error("Failed to issue native authorization code");
    const data = (await res.json()) as { code: string };
    const target = new URL(redirectUri);
    target.searchParams.set("code", data.code);
    target.searchParams.set("state", state);
    setStatusTone("info");
    setStatusMsg(`Authorized Kipivo ${surfaceLabel(nativeSurface)}. Returning to app...`);
    window.location.href = target.toString();
    return true;
  }, [apiBaseUrl, nativeSurface]);

  async function handleOneClickApprove() {
    setApproving(true);
    setStatusMsg(null);
    try {
      const redirected = await completeNativeRedirect();
      if (!redirected) {
        await navigate({ to: "/devices" });
      }
    } catch (err) {
      setStatusTone("error");
      setStatusMsg(err instanceof Error ? err.message : "Failed to approve native client");
    } finally {
      setApproving(false);
    }
  }

  async function handleSwitchAccount() {
    await authClient.signOut().catch(() => {});
    notifyAuthChanged();
    setExistingSession(null);
    setStatusMsg(null);
  }

  async function handleSubmit(payload: AuthSubmitPayload) {
    setStatusMsg(null);
    try {
      if (payload.mode === "magic") {
        const result = await authClient.requestMagicLink({ email: payload.email.trim() });
        setMagicPendingEmail(payload.email.trim());
        setDevMagicToken(result.devToken ?? null);
        if (result.devToken) {
          setMagicTokenInput(result.devToken);
        }
        setStatusTone("info");
        setStatusMsg(
          result.devToken
            ? "One-time Magic Link issued (Preview Outbox token pre-filled below)."
            : "Magic Link sent! Check your inbox and paste the one-time token below.",
        );
        return;
      }

      if (payload.mode === "signup") {
        await authClient.signUpWithEmail({
          email: payload.email,
          password: payload.password ?? "",
          name: payload.name || payload.email.split("@")[0] || "Kipivo User",
        });
      } else {
        await authClient.signInWithEmail({
          email: payload.email,
          password: payload.password ?? "",
        });
      }

      notifyAuthChanged();
      if (await completeNativeRedirect()) {
        return;
      }
      await navigate({ to: "/devices" });
    } catch (err) {
      setStatusTone("error");
      setStatusMsg(err instanceof Error ? err.message : "Authentication failed");
    }
  }

  async function handleVerifyMagicLink() {
    if (!magicTokenInput.trim()) return;
    setStatusMsg(null);
    try {
      await authClient.verifyMagicLink({ token: magicTokenInput.trim() });
      notifyAuthChanged();
      if (await completeNativeRedirect()) {
        return;
      }
      await navigate({ to: "/devices" });
    } catch (err) {
      setStatusTone("error");
      setStatusMsg(err instanceof Error ? err.message : "Invalid or expired magic link");
    }
  }

  function handleProviderSelect(provider: "google" | "github" | "sso") {
    if (provider === "sso") {
      setStatusTone("info");
      setStatusMsg("Enterprise SAML/OIDC SSO is configured per organization.");
      return;
    }
    const returnTo = encodeURIComponent(
      nativeSurface ? window.location.href : `${window.location.origin}/devices`,
    );
    window.location.href = `${apiBaseUrl}/api/auth/oauth/${provider}/start?redirect_to=${returnTo}`;
  }

  if (!checkingSession && existingSession && nativeSurface) {
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-5 rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <Badge tone="success" dot>
            Already Signed In
          </Badge>
          <span className="text-xs text-muted-foreground">PKCE S256 Consent</span>
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-semibold text-foreground">
            Authorize Kipivo {surfaceLabel(nativeSurface)}
          </h1>
          <p className="text-sm text-muted-foreground">
            You are signed in as{" "}
            <strong className="text-foreground">{existingSession.user.email}</strong>. Approve this
            one-time authorization code to return directly to Kipivo {surfaceLabel(nativeSurface)}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            disabled={approving}
            onClick={() => void handleOneClickApprove()}
          >
            {approving
              ? "Authorizing..."
              : `Continue as ${existingSession.user.email} → Approve ${surfaceLabel(nativeSurface)}`}
          </Button>
          <Button variant="ghost" onClick={() => void handleSwitchAccount()}>
            Switch account
          </Button>
        </div>
        {statusMsg && (
          <p className={`text-sm ${statusTone === "error" ? "text-rose-500" : "text-primary"}`}>
            {statusMsg}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-md flex-col gap-4">
      {nativeSurface && (
        <div className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-2.5 text-xs">
          <Badge tone="info" dot>
            Authorize Kipivo {surfaceLabel(nativeSurface)}
          </Badge>
          <span className="text-muted-foreground">PKCE S256 Loopback</span>
        </div>
      )}

      <AuthCard
        brand="Kipivo"
        variant="card"
        defaultMode={mode === "sign-up" ? "signup" : "signin"}
        providers={[
          { id: "github", label: "GitHub" },
          { id: "google", label: "Google" },
        ]}
        onProviderSelect={handleProviderSelect}
        onSubmit={(payload) => void handleSubmit(payload)}
      />

      {magicPendingEmail && (
        <div className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">Verify Magic Link</h2>
            {devMagicToken && <Badge tone="warning">Preview Outbox</Badge>}
          </div>
          <p className="text-xs text-muted-foreground">
            Paste the one-time token issued for <strong>{magicPendingEmail}</strong> to complete
            sign-in.
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={magicTokenInput}
              onChange={(event) => setMagicTokenInput(event.target.value)}
              placeholder="Paste one-time magic link token"
              className="min-w-48 flex-1 rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
            />
            <Button variant="primary" size="sm" onClick={() => void handleVerifyMagicLink()}>
              Verify & Sign In
            </Button>
          </div>
        </div>
      )}

      <div className="flex items-center justify-between px-1 text-xs text-muted-foreground">
        <span>Zero workspace source code is ever stored on Kipivo Cloud.</span>
        <Link
          to="/forgot-password"
          className="shrink-0 font-medium text-foreground underline-offset-4 hover:underline"
        >
          Forgot password?
        </Link>
      </div>

      {statusMsg && (
        <p
          className={`text-center text-sm ${statusTone === "error" ? "text-rose-500" : "text-primary"}`}
        >
          {statusMsg}
        </p>
      )}
    </div>
  );
}
