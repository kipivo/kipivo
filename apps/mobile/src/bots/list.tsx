import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useSession } from "../session";
import { Body, LoadError, Pending, Row, Screen, Section, useCopy } from "../ui";

export function BotsScreen() {
  const { client, workspaceId } = useSession();
  const bots = useQuery(client.queries.bots(workspaceId));
  const router = useRouter();
  const t = useCopy();
  return (
    <Screen>
      <Section>
        {bots.isPending ? (
          <Pending />
        ) : bots.isError ? (
          <LoadError retry={bots.refetch} />
        ) : bots.data.length ? (
          bots.data.map((bot) => (
            <Row
              key={bot.id}
              title={bot.name}
              onPress={() =>
                router.push({ pathname: "/bots/[botId]", params: { botId: bot.id, workspaceId } })
              }
            />
          ))
        ) : (
          <Body tone="muted">{t("bot.empty")}</Body>
        )}
      </Section>
    </Screen>
  );
}
