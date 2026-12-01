import { BotConversationView, consoleParams } from "@kipivo/blocks";
import { createFileRoute, notFound, useLocation } from "@tanstack/react-router";

export const Route = createFileRoute("/(console)/console/workspaces/$workspaceId/bots/$botId")({
  params: {
    parse: (raw) => {
      const parsed = consoleParams.bot.safeParse(raw);
      if (!parsed.success) throw notFound();
      return parsed.data;
    },
  },
  component: Page,
});

function Page() {
  const focus = useLocation({ select: ({ hash }) => hash });
  return <BotConversationView {...Route.useParams()} focus={focus} />;
}
