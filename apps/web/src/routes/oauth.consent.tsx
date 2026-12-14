import { useTranslations } from "@kipivo/i18n/web";
import { AUTH_ROUTES } from "@kipivo/auth";
import { Alert, Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useState } from "react";
import { useStore } from "zustand";
import { useAccount } from "../stores/account-provider";

export const Route = createFileRoute("/oauth/consent")({
  component: OAuthConsentPage,
});

function parseSurface(raw: string | null): "desktop" | "mobile" | "cli" {
  if (raw === "mobile" || raw === "cli") return raw;
  return "desktop";
}

function OAuthConsentPage() {
  const t = useTranslations();
  const navigate = useNavigate();
  const account = useAccount();
  const session = useStore(account.store, (s) => s.session);
  const checking = useStore(account.store, (s) => s.checking);

  const [status, setStatus] = useState<string | null>(null);
  const [redirectUrl, setRedirectUrl] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const searchStr = useRouterState({ select: (s) => s.location.searchStr });
  const params = new URLSearchParams(searchStr);
  const surface = parseSurface(params.get("surface"));
  const surfaceLabel = t(`auth.${surface}`);
  const state = params.get("state") ?? "";
  const codeChallenge = params.get("code_challenge") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const missingParams = !state || !codeChallenge || !redirectUri;

  async function handleAuthorize() {
    setError(null);
    setStatus(null);
    setRedirectUrl(null);
    setCancelled(false);
    if (missingParams) {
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
      const href = target.toString();
      setRedirectUrl(href);
      setStatus(t("consent.redirect", { surface: surfaceLabel }));
      if (typeof window !== "undefined") {
        window.location.assign(href);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("consent.error"));
    } finally {
      setSubmitting(false);
    }
  }

  function handleCancel() {
    setError(null);
    setStatus(null);
    if (typeof window !== "undefined" && window.history.length > 1 && document.referrer) {
      try {
        if (new URL(document.referrer).origin === window.location.origin) {
          window.history.back();
          return;
        }
      } catch {
        // Ignore malformed referrer and show cancelled state.
      }
    }
    setCancelled(true);
  }

  function handleGoSignIn() {
    const returnTo = `/oauth/consent${searchStr}`;
    void navigate({ to: AUTH_ROUTES.signIn, search: { redirect_to: returnTo } as never });
  }

  return (
    <div className="mx-auto max-w-lg space-y-4 py-6">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t("consent.title")}
          </h1>
          <p className="text-sm text-muted-foreground">{t("consent.description")}</p>
        </div>
        <Badge tone="info" className="shrink-0">
          {surfaceLabel}
        </Badge>
      </div>

      <Panel>
        <div className="flex flex-col gap-3.5 text-sm text-muted-foreground">
          {checking ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{t("auth.busy")}</p>
          ) : !session ? (
            <>
              <Alert tone="info" className="text-xs">
                {t("consent.signInRequired", { surface: surfaceLabel })}
              </Alert>
              <p className="text-xs leading-relaxed">{t("consent.pairing")}</p>
              {cancelled && (
                <Alert tone="info" className="text-xs">
                  {t("consent.cancelled")}
                </Alert>
              )}
              <div className="flex items-center justify-end gap-2 pt-1">
                <Button size="sm" variant="secondary" onClick={handleCancel}>
                  {t("common.cancel")}
                </Button>
                <Button size="sm" variant="primary" onClick={handleGoSignIn}>
                  {t("consent.signInButton")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="leading-relaxed text-foreground">
                {t.rich(
                  "consent.account",
                  {
                    strong: (chunks) => <strong className="font-semibold">{chunks}</strong>,
                  },
                  {
                    email: session.user.email,
                    surface: surfaceLabel,
                  },
                )}
              </p>
              <p className="text-xs leading-relaxed">{t("consent.pairing")}</p>

              <details className="rounded-control border border-border bg-muted/35 px-3 py-2 text-xs">
                <summary className="cursor-pointer font-medium text-foreground">
                  {t("consent.details")}
                </summary>
                <div className="mt-2 space-y-1 font-mono text-[11px] text-muted-foreground">
                  <div>surface: {surface}</div>
                  <div className="truncate">
                    redirect_uri: {redirectUri || t("consent.missing")}
                  </div>
                  <div className="truncate">
                    code_challenge: {codeChallenge || t("consent.missing")}
                  </div>
                </div>
              </details>

              {(missingParams || error) && (
                <Alert tone="error" className="text-xs">
                  {error ?? t("consent.parameters")}
                </Alert>
              )}
              {cancelled && (
                <Alert tone="info" className="text-xs">
                  {t("consent.cancelled")}
                </Alert>
              )}
              {status && (
                <Alert tone="info" className="text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>{status}</span>
                    {redirectUrl && (
                      <a
                        href={redirectUrl}
                        className="font-medium text-foreground underline underline-offset-4"
                      >
                        {t("consent.reopen", { surface: surfaceLabel })}
                      </a>
                    )}
                  </div>
                </Alert>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <Button size="sm" variant="secondary" disabled={submitting} onClick={handleCancel}>
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  loading={submitting}
                  disabled={submitting || missingParams}
                  onClick={() => void handleAuthorize()}
                >
                  {submitting
                    ? t("consent.authorizing")
                    : t("consent.approve", { surface: surfaceLabel })}
                </Button>
              </div>
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}
