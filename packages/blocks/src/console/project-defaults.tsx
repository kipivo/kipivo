import { useState } from "react";
import { parseLabelInput, RunnerLabelsInput } from "../runner-labels";
import { keys } from "@kipivo/client/react";
import { approvalMode, type RpcOutput } from "@kipivo/protocol";
import { Button, Input } from "@kipivo/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMessages } from "../shared";
import { useConsole } from "./context";

type Project = RpcOutput["projects"]["list"][number];
const modeLabel = { ask: "settings.ask", auto: "settings.auto", never: "settings.never" } as const;

export function ProjectDefaults({ project }: { project: Project }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const cache = useQueryClient();
  const [labels, setLabels] = useState(project.requiredLabels?.join(" ") ?? "");
  const requiredLabels = parseLabelInput(labels);
  const save = useMutation({
    mutationFn: (fields: {
      defaultModel: string | null;
      requiredLabels: string[];
      defaultApprovalMode: typeof approvalMode._output | null;
    }) => client.rpc.projects.update({ projectId: project.id, ...fields }),
    onSuccess: () => cache.invalidateQueries({ queryKey: keys.projects(project.workspaceId) }),
  });
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!requiredLabels.success) return;
        const form = new FormData(event.currentTarget);
        save.mutate({
          requiredLabels: requiredLabels.data,
          defaultModel: String(form.get("model") ?? "").trim() || null,
          defaultApprovalMode: approvalMode.safeParse(form.get("approval")).data ?? null,
        });
      }}
    >
      <label className="grid gap-1 text-sm">
        {t("project.defaultModel")}
        <Input name="model" defaultValue={project.defaultModel ?? ""} maxLength={160} />
      </label>
      <label className="grid gap-1 text-sm">
        {t("project.defaultApproval")}
        <select
          name="approval"
          defaultValue={project.defaultApprovalMode ?? ""}
          className="h-10 rounded-control border border-line bg-panel px-2"
        >
          <option value="">{t("project.useDefault")}</option>
          {approvalMode.options.map((mode) => (
            <option value={mode} key={mode}>
              {t(modeLabel[mode])}
            </option>
          ))}
        </select>
      </label>
      <RunnerLabelsInput value={labels} onChange={setLabels} disabled={save.isPending} />
      <Button type="submit" disabled={save.isPending || !requiredLabels.success}>
        {t("botSettings.save")}
      </Button>
      {save.isError && (
        <p role="alert" className="basis-full text-sm text-danger">
          {t("settings.failed")}
        </p>
      )}
    </form>
  );
}
