import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Notice } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { authRequest, useBrowserSession } from "../../../auth";
import { BrowserSignIn } from "../../../browser-sign-in";
import { Landing } from "../../../landing";

const consent = z.object({
  clientName: z.string(),
  clientOrigin: z.string(),
  workspaceName: z.string(),
  scopes: z.array(z.enum(["read:runs", "write:dispatch"])),
});

export const Route = createFileRoute("/(auth)/oauth/consent")({
  component: ConsentScreen,
  head: () => ({
    meta: [
      { name: "robots", content: "noindex, nofollow" },
      { name: "referrer", content: "no-referrer" },
    ],
  }),
});

function ConsentScreen() {
  const locale = useLocale();
  const session = useBrowserSession();
  const [query, setQuery] = useState("");
  const [record, setRecord] = useState<z.infer<typeof consent> | false>();
  useEffect(() => {
    if (session !== "signed-in") return;
    const query = location.search.slice(1);
    setQuery(query);
    let active = true;
    void authRequest(`kipivo/mcp-consent?${new URLSearchParams({ query })}`)
      .then(consent.parse)
      .then(
        (result) => {
          if (active) setRecord(result);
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
  if (session !== "signed-in") return <BrowserSignIn heading={heading} />;
  return (
    <Landing locale={locale}>
      <h2 className="text-lg font-semibold">{heading}</h2>
      {record === undefined ? (
        <Notice>{m.publicCheckingSession({}, { locale })}</Notice>
      ) : record === false ? (
        <Notice>{m.oauthConsentInvalid({}, { locale })}</Notice>
      ) : (
        <form method="post" action="/api/mcp-consent" className="grid gap-3">
          <input type="hidden" name="oauth_query" value={query} />
          <p className="wrap-anywhere">
            {m.oauthConsentDescription(
              { client: record.clientName, workspace: record.workspaceName },
              { locale },
            )}
          </p>
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
            {record.clientOrigin}
          </p>
          <ul className="list-disc space-y-1 ps-5 text-sm">
            {record.scopes.map((scope) => (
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
    </Landing>
  );
}
