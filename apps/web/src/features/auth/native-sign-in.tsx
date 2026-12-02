import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Notice } from "@kipivo/ui";
import { z } from "zod";
import { useBrowserSession } from "./auth";
import { BrowserSignIn } from "./browser-sign-in";
import { AuthHeading, Landing } from "../../layouts/landing";

const nonce = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const authorization = z.object({
  code_challenge: nonce.optional().catch(undefined),
  state: nonce.optional().catch(undefined),
});
type NativeClient = "desktop" | "mobile";

function NativeSignInError({ client }: { client: NativeClient }) {
  const locale = useLocale();
  const message = client === "desktop" ? m.publicStartDesktopSignIn : m.publicStartMobileSignIn;
  return (
    <Landing locale={locale}>
      <Notice>{message({}, { locale })}</Notice>
    </Landing>
  );
}

export function NativeSignIn({
  client,
  search,
}: {
  client: NativeClient;
  search: z.infer<typeof authorization>;
}) {
  const locale = useLocale();
  const session = useBrowserSession();
  if (!search.code_challenge || !search.state) return <NativeSignInError client={client} />;
  if (session !== "signed-in") return <BrowserSignIn />;
  const title = client === "desktop" ? m.publicConnectDesktop : m.publicConnectMobile;
  const instructions =
    client === "desktop" ? m.publicDesktopInstructions : m.publicMobileInstructions;
  const action = client === "desktop" ? m.publicOpenDesktop : m.publicOpenMobile;
  return (
    <Landing locale={locale}>
      <AuthHeading>{title({}, { locale })}</AuthHeading>
      <p className="text-sm text-muted-foreground">{instructions({}, { locale })}</p>
      <form method="post" action={`/api/${client}/authorize`}>
        <input type="hidden" name="code_challenge" value={search.code_challenge} />
        <input type="hidden" name="state" value={search.state} />
        <Button className="w-full" type="submit" variant="primary">
          {action({}, { locale })}
        </Button>
      </form>
    </Landing>
  );
}
