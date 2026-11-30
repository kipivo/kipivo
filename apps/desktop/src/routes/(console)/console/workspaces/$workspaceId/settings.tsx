import { AccountSettings } from "@kipivo/blocks";
import { createFileRoute, useLocation } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/settings")({
  component: Page,
});

function Page() {
  const params = Route.useParams();
  const focus = useLocation({ select: ({ hash }) => hash });
  return <AccountSettings {...params} focus={focus} />;
}
