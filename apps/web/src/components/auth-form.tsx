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

export function AuthForm({ mode, nativeSurface, apiBaseUrl = "" }: AuthFormProps) {
  const navigate = useNavigate();
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [existingSession, setExistingSession] = useState<AuthSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [approving, setApproving] = useState(false);

  // Magic link state
  const [showMagicLink, setShowMagicLink] = useState(false);
  const [magicEmail, setMagicEmail] = useState("");
  const [magicTokenInput, setMagicTokenInput] = useState("");
  const [devMagicToken, setDevMagicToken] = useState<string | null>(null);

  const authClient = useMemo(() => createAuthClient({ apiBaseUrl }), [apiBaseUrl]);

  useEffect(() => {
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
      setStatusMsg(err instanceof Error ? err.message : "Failed to approve native client");
    } finally {
      setApproving(false);
    }
  }

  async function handleSwitchAccount() {
    await authClient.signOut().catch(() => {});
    setExistingSession(null);
    setStatusMsg(null);
  }

  async function handleSubmit(payload: AuthSubmitPayload) {
    setStatusMsg(null);
    try {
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

      if (await completeNativeRedirect()) {
        return;
      }
      await navigate({ to: "/devices" });
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Authentication failed");
    }
  }

  async function handleRequestMagicLink() {
    if (!magicEmail.trim()) return;
    setStatusMsg(null);
    try {
      const result = await authClient.requestMagicLink({ email: magicEmail.trim() });
      setDevMagicToken(result.devToken ?? null);
      if (result.devToken) {
        setMagicTokenInput(result.devToken);
      }
      setStatusMsg(
        result.devToken
          ? "Magic link issued (Dev Outbox token pre-filled below)."
          : "Magic link sent. Check your inbox and paste the one-time token below.",
      );
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to request magic link");
    }
  }

  async function handleVerifyMagicLink() {
    if (!magicTokenInput.trim()) return;
    setStatusMsg(null);
    try {
      await authClient.verifyMagicLink({ token: magicTokenInput.trim() });
      if (await completeNativeRedirect()) {
        return;
      }
      await navigate({ to: "/devices" });
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Invalid or expired magic link");
    }
  }

  function startOAuth(provider: "github" | "google") {
    const returnTo = encodeURIComponent(window.location.href);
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
        {statusMsg && <p className="text-sm text-amber-500">{statusMsg}</p>}
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <AuthCard
        brand="Kipivo"
        variant="split"
        defaultMode={mode === "sign-up" ? "signup" : "signin"}
        headline={
          nativeSurface
            ? `Authorize Kipivo ${surfaceLabel(nativeSurface)}`
            : "Sign in to your Kipivo Cloud account"
        }
        highlights={[
          "Signing in verifies your Cloud identity—host control still requires local Noise pairing.",
          "Zero workspace source code or terminal logs are ever stored on Kipivo Cloud.",
          "Revoke lost phones or laptops anytime from the Devices portal.",
        ]}
        onSubmit={(payload) => void handleSubmit(payload)}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => startOAuth("github")}>
            Continue with GitHub
          </Button>
          <Button variant="secondary" size="sm" onClick={() => startOAuth("google")}>
            Continue with Google
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setShowMagicLink((prev) => !prev)}>
            {showMagicLink ? "Hide Magic Link" : "Sign in with Magic Link"}
          </Button>
        </div>
        <Link
          to="/forgot-password"
          className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          Forgot password?
        </Link>
      </div>

      {showMagicLink && (
        <div className="space-y-3 rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">Passwordless Magic Link</h2>
            {devMagicToken && <Badge tone="warning">Dev Outbox Active</Badge>}
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="email"
              value={magicEmail}
              onChange={(event) => setMagicEmail(event.target.value)}
              placeholder="you@company.com"
              className="min-w-56 flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm"
            />
            <Button variant="secondary" size="sm" onClick={() => void handleRequestMagicLink()}>
              Send Magic Link
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              value={magicTokenInput}
              onChange={(event) => setMagicTokenInput(event.target.value)}
              placeholder="Paste one-time magic link token"
              className="min-w-56 flex-1 rounded-md border border-border bg-background px-3 py-1.5 font-mono text-xs"
            />
            <Button variant="primary" size="sm" onClick={() => void handleVerifyMagicLink()}>
              Verify & Sign In
            </Button>
          </div>
        </div>
      )}

      {statusMsg && <p className="text-center text-sm text-amber-500">{statusMsg}</p>}
    </div>
  );
}
