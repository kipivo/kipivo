import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Button, Select } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConsole } from "./context";

type Project = RpcOutput["projects"]["list"][number];

export function ProjectReviewerSetting({
  workspaceId,
  project,
}: {
  workspaceId: string;
  project: Project;
}) {
  const { client } = useConsole();
  const { locale, t } = useLocale();
  const cache = useQueryClient();
  const bots = useQuery(client.queries.bots(workspaceId));
  const [draft, setDraft] = useState<string>();
  const reviewer = draft ?? project.reviewerBotId ?? "";
  const changed = reviewer !== (project.reviewerBotId ?? "");
  const update = useMutation({
    mutationFn: () =>
      client.rpc.projects.update({ projectId: project.id, reviewerBotId: reviewer || null }),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: keys.projects(workspaceId) });
      setDraft(undefined);
    },
  });
  return (
    <form
      className="grid gap-3 rounded-panel border border-border bg-card p-4 shadow-card"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !update.isPending) update.mutate();
      }}
    >
      <Select
        label={t(m.projectReviewerBot)}
        value={bots.data?.some((bot) => bot.id === reviewer) ? reviewer : ""}
        items={[
          { value: "", label: t(m.projectNoReviewer) },
          ...(bots.data ?? []).map((bot) => ({ value: bot.id, label: bot.name })),
        ]}
        disabled={bots.isPending || bots.isError || update.isPending}
        onValueChange={(value) => {
          setDraft(value);
          update.reset();
        }}
      />
      <Button
        size="sm"
        className="justify-self-start"
        type="submit"
        disabled={!changed || bots.isError || update.isPending}
      >
        {t(m.projectSaveReviewer)}
      </Button>
      {(bots.error || update.error) && (
        <p role="alert" className="text-sm text-destructive">
          {actionErrorMessage(update.error ?? bots.error, locale)}
        </p>
      )}
      {update.isSuccess && (
        <p role="status" className="text-sm text-success">
          {t(m.projectReviewerSaved)}
        </p>
      )}
    </form>
  );
}
