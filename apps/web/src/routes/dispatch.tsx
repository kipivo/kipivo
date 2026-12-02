import { useLocale } from "@kipivo/i18n";
import { promptLinkMalformed } from "@kipivo/i18n/messages";
import { Notice } from "@kipivo/ui";
import { promptLinkTarget } from "@kipivo/protocol";
import { createFileRoute, redirect } from "@tanstack/react-router";

import { Landing } from "../layouts/landing";

export const Route = createFileRoute("/dispatch")({
  beforeLoad: ({ location }) => {
    const params = new URLSearchParams(location.searchStr);
    const entries = [...params.entries()];
    const link =
      params.size === new Set(params.keys()).size
        ? promptLinkTarget.safeParse(Object.fromEntries(entries))
        : undefined;
    if (link?.success)
      throw redirect({ href: "/console/dispatch?" + params.toString(), replace: true });
  },
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  component: InvalidPromptLink,
});

function InvalidPromptLink() {
  const locale = useLocale();
  return (
    <Landing locale={locale}>
      <Notice>{promptLinkMalformed({}, { locale })}</Notice>
    </Landing>
  );
}
