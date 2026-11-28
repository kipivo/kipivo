import { Notice } from "@kipivo/blocks";
import { Button } from "@kipivo/ui";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { BrowserSignIn, useBrowserSession } from "../../auth";
import { Landing } from "../../landing";

const pkceValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const authorization = z.object({ code_challenge: pkceValue, state: pkceValue });

export const Route = createFileRoute("/(auth)/desktop-sign-in")({
  validateSearch: authorization,
  component: DesktopSignIn,
  errorComponent: () => (
    <Landing>
      <Notice>Start a new sign-in from the Kipivo desktop app.</Notice>
    </Landing>
  ),
});

function DesktopSignIn() {
  const { code_challenge: challenge, state } = Route.useSearch();
  const session = useBrowserSession();
  if (session !== "signed-in") return <BrowserSignIn />;
  return (
    <Landing>
      <h2 className="text-lg font-semibold">Connect Kipivo Desktop</h2>
      <p className="text-sm text-muted-foreground">
        Continue if you just requested sign-in from Kipivo Desktop.
      </p>
      <form method="post" action="/api/desktop/authorize">
        <input type="hidden" name="code_challenge" value={challenge} />
        <input type="hidden" name="state" value={state} />
        <Button type="submit" variant="primary">
          Open Kipivo Desktop
        </Button>
      </form>
    </Landing>
  );
}
