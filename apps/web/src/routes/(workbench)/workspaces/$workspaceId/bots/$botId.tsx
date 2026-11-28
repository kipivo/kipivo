import { Bots } from "@kipivo/blocks";
import { workbenchParams } from "@kipivo/blocks/workbench-paths";
import { createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/(workbench)/workspaces/$workspaceId/bots/$botId")({
  params: {
    parse: (raw) => {
      const parsed = workbenchParams.bot.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  component: Page,
});

function Page() {
  return <Bots {...Route.useParams()} />;
}
