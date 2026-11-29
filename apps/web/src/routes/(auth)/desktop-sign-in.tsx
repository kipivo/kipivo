import { useLocale } from "@kipivo/i18n";
import {
  publicConnectDesktop,
  publicDesktopInstructions,
  publicOpenDesktop,
  publicStartDesktopSignIn,
} from "@kipivo/i18n/messages";
import { Button, Notice } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { BrowserSignIn, useBrowserSession } from "../../auth";
import { Landing } from "../../landing";

const pkceValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const authorization = z.object({ code_challenge: pkceValue, state: pkceValue });

export const Route = createFileRoute("/(auth)/desktop-sign-in")({
  validateSearch: authorization,
  component: DesktopSignIn,
  errorComponent: DesktopSignInError,
});

function DesktopSignInError() {
  const locale = useLocale();
  return (
    <Landing locale={locale}>
      <Notice>{publicStartDesktopSignIn({}, { locale })}</Notice>
    </Landing>
  );
}

function DesktopSignIn() {
  const locale = useLocale();
  const { code_challenge: challenge, state } = Route.useSearch();
  const session = useBrowserSession();
  if (session !== "signed-in") return <BrowserSignIn />;
  return (
    <Landing locale={locale}>
      <h2 className="text-lg font-semibold">{publicConnectDesktop({}, { locale })}</h2>
      <p className="text-sm text-muted-foreground">{publicDesktopInstructions({}, { locale })}</p>
      <form method="post" action="/api/desktop/authorize">
        <input type="hidden" name="code_challenge" value={challenge} />
        <input type="hidden" name="state" value={state} />
        <Button type="submit" variant="primary">
          {publicOpenDesktop({}, { locale })}
        </Button>
      </form>
    </Landing>
  );
}
