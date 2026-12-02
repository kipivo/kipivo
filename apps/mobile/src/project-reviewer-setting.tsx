import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSession } from "./session";
import { Action, Badge, Body, LoadError, Pending, Row, Section } from "./ui";

type Project = RpcOutput["projects"]["list"][number];

export function ProjectReviewerSetting({ project }: { project: Project }) {
  const { client, workspaceId } = useSession();
  const { locale, t } = useLocale();
  const cache = useQueryClient();
  const bots = useQuery(client.queries.bots(workspaceId));
  const [draft, setDraft] = useState<string | null>();
  const [editing, setEditing] = useState(false);
  const reviewer = draft === undefined ? (project.reviewerBotId ?? null) : draft;
  const update = useMutation({
    mutationFn: () =>
      client.rpc.projects.update({ projectId: project.id, reviewerBotId: reviewer }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: keys.projects(workspaceId) });
      setDraft(undefined);
      setEditing(false);
    },
  });
  const current = bots.data?.find((bot) => bot.id === project.reviewerBotId);
  const changed = reviewer !== (project.reviewerBotId ?? null);
  function select(value: string | null) {
    if (update.isPending) return;
    setDraft(value);
    update.reset();
  }
  return (
    <Section>
      <Row
        title={t(m.projectReviewerBot)}
        detail={current?.name ?? t(m.projectNoReviewer)}
        expanded={editing}
        onPress={() => setEditing(!editing)}
      />
      {editing &&
        (bots.isPending ? (
          <Pending />
        ) : bots.isError ? (
          <LoadError retry={bots.refetch} />
        ) : (
          <>
            <Row
              title={t(m.projectNoReviewer)}
              badge={reviewer === null ? <Badge label="✓" tone="positive" /> : undefined}
              onPress={() => select(null)}
            />
            {bots.data.map((bot) => (
              <Row
                key={bot.id}
                title={bot.name}
                badge={reviewer === bot.id ? <Badge label="✓" tone="positive" /> : undefined}
                onPress={() => select(bot.id)}
              />
            ))}
            <Action
              label={t(m.projectSaveReviewer)}
              disabled={!changed || update.isPending}
              onPress={() => update.mutate()}
            />
            {update.error && <Body tone="danger">{actionErrorMessage(update.error, locale)}</Body>}
          </>
        ))}
      {update.isSuccess && <Body>{t(m.projectReviewerSaved)}</Body>}
    </Section>
  );
}
