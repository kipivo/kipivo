import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Notice } from "@kipivo/ui";
import { CheckmarkCircle02Icon, Icon, Shield01Icon } from "@kipivo/ui/icons";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { AuthHeading } from "../../layouts/auth-layout";
import { authRequest, useBrowserSession } from "./auth";
import { AuthLoadingSkeleton } from "./auth-form";
import { BrowserAuth } from "./browser-auth";

const consent = z.object({
  clientName: z.string(),
  clientOrigin: z.string(),
  workspaceName: z.string(),
  scopes: z.array(z.enum(["read:runs", "write:dispatch"])),
});

export function OAuthConsent() {
  const { t } = useLocale();
  const session = useBrowserSession();
  const returnTo = useLocation({ select: (location) => location.href });
  const [record, setRecord] = useState<{ query: string; data: z.infer<typeof consent> } | false>();
  useEffect(() => {
    if (session !== "signed-in") return;
    const query = location.search.slice(1);
    let active = true;
    void authRequest(`kipivo/mcp-consent?${new URLSearchParams({ query })}`)
      .then(consent.parse)
      .then(
        (data) => {
          if (active) setRecord({ query, data });
        },
        () => {
          if (active) setRecord(false);
        },
      );
    return () => {
      active = false;
    };
  }, [session]);
  const heading = t(m.oauthConsentTitle);
  if (session !== "signed-in") return <BrowserAuth heading={heading} search={{ returnTo }} />;
  return (
    <>
      <AuthHeading icon={<Icon icon={Shield01Icon} size={20} aria-hidden />}>{heading}</AuthHeading>
      {record === undefined ? (
        <AuthLoadingSkeleton />
      ) : record === false ? (
        <Notice>{t(m.oauthConsentInvalid)}</Notice>
      ) : (
        <form method="post" action="/api/mcp-consent" className="grid gap-4">
          <input type="hidden" name="oauth_query" value={record.query} />
          <div className="grid gap-2">
            <p className="text-sm leading-relaxed wrap-anywhere text-foreground">
              {t(m.oauthConsentDescription, {
                client: record.data.clientName,
                workspace: record.data.workspaceName,
              })}
            </p>
            <p className="w-fit max-w-full rounded-control border border-border bg-muted/60 px-2.5 py-1 font-mono text-xs wrap-anywhere text-muted-foreground">
              {record.data.clientOrigin}
            </p>
          </div>
          <ul className="divide-y divide-border rounded-control border border-border bg-background text-sm">
            {record.data.scopes.map((scope) => (
              <li key={scope} className="flex items-start gap-2.5 px-3.5 py-2.5">
                <Icon
                  icon={CheckmarkCircle02Icon}
                  size={16}
                  aria-hidden
                  className="mt-0.5 shrink-0 text-success"
                />
                <span className="min-w-0 leading-snug text-foreground">
                  {scope === "read:runs" ? t(m.oauthScopeRead) : t(m.oauthScopeDispatch)}
                </span>
              </li>
            ))}
          </ul>
          <div className="flex items-center gap-2.5">
            <Button
              type="submit"
              name="decision"
              value="allow"
              variant="primary"
              className="flex-1"
            >
              {t(m.oauthConsentAllow)}
            </Button>
            <Button type="submit" name="decision" value="deny">
              {t(m.oauthConsentDeny)}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
