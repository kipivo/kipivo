import { PromptDispatch } from "@kipivo/blocks/dispatch";
import { promptLinkTarget, type PromptLinkTarget } from "@kipivo/protocol";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/(hub)/dispatch")({
  validateSearch: (search): Partial<PromptLinkTarget> =>
    promptLinkTarget.safeParse(search).data ?? {},
  head: () => ({ meta: [{ name: "referrer", content: "no-referrer" }] }),
  component: () => <PromptDispatch link={promptLinkTarget.safeParse(Route.useSearch()).data} />,
});
