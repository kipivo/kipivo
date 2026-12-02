import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useState } from "react";
import { useSession } from "../session";
import { Action, Body, LoadError, Pending, Row, Screen, Section } from "../ui";
import { CreateBot } from "./create";

export function BotsScreen() {
  const { client, workspaceId } = useSession();
  const bots = useQuery(client.queries.bots(workspaceId));
  const router = useRouter();
  const { t } = useLocale();
  const [creating, setCreating] = useState(false);
  if (creating) {
    const close = () => setCreating(false);
    return (
      <Screen adjustForKeyboard>
        <CreateBot cancel={close} done={close} />
      </Screen>
    );
  }
  return (
    <Screen>
      <Action label={t(m.botNew)} onPress={() => setCreating(true)} />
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
          <Body tone="muted">{t(m.botCreateHint)}</Body>
        )}
      </Section>
    </Screen>
  );
}
