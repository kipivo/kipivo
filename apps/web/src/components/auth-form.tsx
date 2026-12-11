import { createAuthClient } from "@kipivo/auth/client";
import { AuthCard, type AuthSubmitPayload } from "@kipivo/ui/web";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";

export interface AuthFormProps {
  mode: "sign-in" | "sign-up";
  nativeSurface?: "desktop" | "mobile";
  apiBaseUrl?: string;
}

export function AuthForm({ mode, nativeSurface, apiBaseUrl = "" }: AuthFormProps) {
  const navigate = useNavigate();
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const authClient = useMemo(() => createAuthClient({ apiBaseUrl }), [apiBaseUrl]);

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

      if (nativeSurface) {
        const params = new URLSearchParams(window.location.search);
        const codeChallenge = params.get("code_challenge");
        const state = params.get("state");
        const redirectUri = params.get("redirect_uri");
        if (codeChallenge && state && redirectUri) {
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
          setStatusMsg(`Authorized ${nativeSurface}. Returning to app...`);
          window.location.href = target.toString();
          return;
        }
      }
      await navigate({ to: "/devices" });
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Authentication failed");
    }
  }

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <AuthCard
        brand="Kipivo"
        variant="split"
        defaultMode={mode === "sign-up" ? "signup" : "signin"}
        headline={
          nativeSurface
            ? `Authorize Kipivo ${nativeSurface === "desktop" ? "Desktop" : "Mobile"}`
            : "Sign in to your Kipivo Cloud account"
        }
        highlights={[
          "Signing in verifies your Cloud identity—host control still requires local Noise pairing.",
          "Zero workspace source code or terminal logs are ever stored on Kipivo Cloud.",
          "Revoke lost phones or laptops anytime from the Devices portal.",
        ]}
        onSubmit={(payload) => void handleSubmit(payload)}
      />
      {statusMsg && <p className="text-center text-sm text-amber-500">{statusMsg}</p>}
    </div>
  );
}
