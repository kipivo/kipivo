import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Notice } from "@kipivo/ui";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { authRequest, useBrowserSession } from "./auth";
import { BrowserAuth } from "./browser-auth";
import { AuthHeading } from "../../layouts/auth-layout";

const consent = z.object({
  clientName: z.string(),
  clientOrigin: z.string(),
  workspaceName: z.string(),
  scopes: z.array(z.enum(["read:runs", "write:dispatch"])),
});

export function OAuthConsent() {
  const locale = useLocale();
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
  const heading = m.oauthConsentTitle({}, { locale });
  if (session !== "signed-in") return <BrowserAuth heading={heading} search={{ returnTo }} />;
  return (
    <>
      <AuthHeading>{heading}</AuthHeading>
      {record === undefined ? (
        <Notice>{m.publicCheckingSession({}, { locale })}</Notice>
      ) : record === false ? (
        <Notice>{m.oauthConsentInvalid({}, { locale })}</Notice>
      ) : (
        <form method="post" action="/api/mcp-consent" className="grid gap-3">
          <input type="hidden" name="oauth_query" value={record.query} />
          <p className="wrap-anywhere">
            {m.oauthConsentDescription(
              { client: record.data.clientName, workspace: record.data.workspaceName },
              { locale },
            )}
          </p>
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {record.data.clientOrigin}
          </p>
          <ul className="list-disc space-y-1 ps-5 text-sm">
            {record.data.scopes.map((scope) => (
              <li key={scope}>
                {scope === "read:runs"
                  ? m.oauthScopeRead({}, { locale })
                  : m.oauthScopeDispatch({}, { locale })}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button type="submit" name="decision" value="allow" variant="primary">
              {m.oauthConsentAllow({}, { locale })}
            </Button>
            <Button type="submit" name="decision" value="deny">
              {m.oauthConsentDeny({}, { locale })}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
