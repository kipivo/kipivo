import { AccountSettings } from "@kipivo/blocks/settings";
import { z } from "zod";
import { createFileRoute, useLocation } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/settings")({
  validateSearch: z.object({ focus: z.string().optional().catch(undefined) }),
  component: Page,
});

function Page() {
  const { workspaceId } = Route.useParams();
  const hash = useLocation({ select: ({ hash }) => hash });
  const { focus = hash } = Route.useSearch();
  return (
    <AccountSettings key={workspaceId + ":" + focus} workspaceId={workspaceId} focus={focus} />
  );
}
