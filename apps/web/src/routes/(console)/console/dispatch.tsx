import { PromptDispatch } from "@kipivo/blocks";
import { promptLink, type PromptLink } from "@kipivo/protocol";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/dispatch")({
  validateSearch: (search): Partial<PromptLink> => promptLink.safeParse(search).data ?? {},
  component: () => <PromptDispatch link={promptLink.safeParse(Route.useSearch()).data} />,
});
