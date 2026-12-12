import { useTranslations } from "@kipivo/i18n/web";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute, useRouterState } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/oauth/consent")({
  component: OAuthConsentPage,
});

function OAuthConsentPage() {
  const t = useTranslations();
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const params = new URLSearchParams(useRouterState({ select: (s) => s.location.searchStr }));
  const surface = params.get("surface") === "mobile" ? "mobile" : "desktop";
  const state = params.get("state") ?? "";
  const codeChallenge = params.get("code_challenge") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";

  async function handleAuthorize() {
    setError(null);
    setStatus(null);
    if (!state || !codeChallenge || !redirectUri) {
      setError(t("consent.parameters"));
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
        throw new Error(t("consent.error"));
      }
      const data = (await res.json()) as { code: string };
      const target = new URL(redirectUri);
      target.searchParams.set("code", data.code);
      target.searchParams.set("state", state);
      setStatus(t("consent.redirect", { surface: t(`auth.${surface}`) }));
      if (typeof window !== "undefined") {
        window.location.assign(target.toString());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("consent.error"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-lg">
      <Panel
        title={t("consent.title")}
        description={t("consent.description")}
        actions={<Badge tone="info">PKCE · {surface}</Badge>}
      >
        <div className="flex flex-col gap-3 text-xs text-muted-foreground">
          <div className="rounded-md border border-border bg-muted/30 p-3 font-mono">
            <div>surface: {surface}</div>
            <div className="truncate">redirect_uri: {redirectUri || t("consent.missing")}</div>
            <div className="truncate">code_challenge: {codeChallenge || t("consent.missing")}</div>
          </div>
          <p>{t("consent.pairing")}</p>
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
              {t("common.cancel")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={submitting}
              onClick={() => void handleAuthorize()}
            >
              {submitting
                ? t("consent.authorizing")
                : t("consent.approve", { surface: t(`auth.${surface}`) })}
            </Button>
          </div>
        </div>
      </Panel>
    </div>
  );
}
