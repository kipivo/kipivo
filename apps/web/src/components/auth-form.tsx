import { createAuthClient } from "@kipivo/auth/client";
import { tokens } from "@kipivo/ui/tokens";
import { Button, Input, Panel } from "@kipivo/ui/web";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState, type FormEvent } from "react";

export interface AuthFormProps {
  mode: "sign-in" | "sign-up";
  nativeSurface?: "desktop" | "mobile";
  apiBaseUrl?: string;
}

export function AuthForm({ mode, nativeSurface, apiBaseUrl = "" }: AuthFormProps) {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const authClient = useMemo(() => createAuthClient({ apiBaseUrl }), [apiBaseUrl]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    try {
      if (mode === "sign-up") {
        await authClient.signUpWithEmail({ email, password, name });
      } else {
        await authClient.signInWithEmail({ email, password });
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

  const title = nativeSurface
    ? `Authorize Kipivo ${nativeSurface === "desktop" ? "Desktop" : "Mobile"}`
    : mode === "sign-up"
      ? "Create Kipivo Account"
      : "Sign In to Kipivo";

  return (
    <div style={{ maxWidth: "420px", margin: "0 auto" }}>
      <Panel title={title}>
        <form
          onSubmit={handleSubmit}
          style={{ display: "flex", flexDirection: "column", gap: "12px" }}
        >
          {mode === "sign-up" && (
            <Input
              placeholder="Display name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          )}
          <Input
            type="email"
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <Input
            type="password"
            placeholder="Password (min 10 chars)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <Button type="submit" variant="primary">
            {mode === "sign-up" ? "Create Account" : "Continue"}
          </Button>
          {statusMsg && (
            <span style={{ fontSize: "12px", color: tokens.color.warning }}>{statusMsg}</span>
          )}
        </form>
      </Panel>
    </div>
  );
}
