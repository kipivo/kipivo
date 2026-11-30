import { keys } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import type { RpcOutput } from "@kipivo/protocol";
import { Button } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useMessages } from "../shared";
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
  const { t, locale } = useMessages();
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
      className="grid gap-2 rounded-panel border border-line bg-panel p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !update.isPending) update.mutate();
      }}
    >
      <label className="grid gap-1 text-sm font-semibold">
        {t("project.reviewerBot")}
        <select
          className="rounded-control border border-line bg-panel p-2 text-ink"
          value={reviewer}
          disabled={bots.isPending || bots.isError || update.isPending}
          onChange={(event) => {
            setDraft(event.target.value);
            update.reset();
          }}
        >
          <option value="">{t("project.noReviewer")}</option>
          {bots.data?.map((bot) => (
            <option key={bot.id} value={bot.id}>
              {bot.name}
            </option>
          ))}
        </select>
      </label>
      <Button
        size="sm"
        className="justify-self-start"
        type="submit"
        disabled={!changed || bots.isError || update.isPending}
      >
        {t("project.saveReviewer")}
      </Button>
      {(bots.error || update.error) && (
        <p role="alert" className="text-sm text-danger">
          {actionErrorMessage(update.error ?? bots.error, locale)}
        </p>
      )}
      {update.isSuccess && (
        <p role="status" className="text-sm text-positive">
          {t("project.reviewerSaved")}
        </p>
      )}
    </form>
  );
}
