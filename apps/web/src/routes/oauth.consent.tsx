import { Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/oauth/consent")({
  component: OAuthConsentPage,
});

function OAuthConsentPage() {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const surface = params?.get("surface") === "mobile" ? "mobile" : "desktop";
  const state = params?.get("state") ?? "";
  const codeChallenge = params?.get("code_challenge") ?? "";
  const redirectUri = params?.get("redirect_uri") ?? "";

  async function handleAuthorize() {
    setError(null);
    setStatus(null);
    if (!state || !codeChallenge || !redirectUri) {
      setError("Missing required PKCE parameters (state, code_challenge, redirect_uri).");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/native/issue", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ surface, codeChallenge, redirectUri }),
      });
      if (!res.ok) {
        throw new Error("Authorization failed. Please sign in first.");
      }
      const data = (await res.json()) as { code: string };
      const target = new URL(redirectUri);
      target.searchParams.set("code", data.code);
      target.searchParams.set("state", state);
      setStatus(`Authorized ${surface} client. Redirecting back to native app...`);
      if (typeof window !== "undefined") {
        window.location.assign(target.toString());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authorization failed. Please sign in first.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <Panel
        title="Authorize Native Kipivo Client"
        description="This grants Cloud account identity only. Your local Host E2EE private keys never leave native system keychains."
        actions={<Badge tone="info">PKCE · {surface}</Badge>}
      >
        <div className="flex flex-col gap-3 text-xs text-muted-foreground">
          <div className="rounded-md border border-border bg-muted/30 p-3 font-mono">
            <div>surface: {surface}</div>
            <div className="truncate">redirect_uri: {redirectUri || "(missing)"}</div>
            <div className="truncate">code_challenge: {codeChallenge || "(missing)"}</div>
          </div>
          <p>
            Controlling any local machine still requires physical Noise XX QR/code pairing on that
            host. The web portal never sees workspace files, prompts, or E2EE keys.
          </p>
          {error && <p className="text-rose-500">{error}</p>}
          {status && <p className="text-emerald-500">{status}</p>}
          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                if (typeof window !== "undefined") window.history.back();
              }}
            >
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={submitting}
              onClick={() => void handleAuthorize()}
            >
              {submitting ? "Authorizing..." : `Approve ${surface} sign-in`}
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
