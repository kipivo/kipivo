import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useState } from "react";
import { parseLabelInput, RunnerLabelsInput } from "../runner-labels";
import { keys } from "@kipivo/client/react";
import { approvalMode, type RpcOutput } from "@kipivo/protocol";
import { Button, Card, Input, Select } from "@kipivo/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useConsole } from "./context";

type Project = RpcOutput["projects"]["list"][number];
const modeLabel = { ask: m.settingsAsk, auto: m.settingsAuto, never: m.settingsNever } as const;

export function ProjectDefaults({ project }: { project: Project }) {
  const { client } = useConsole();
  const { t } = useLocale();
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
      <Card className="grid gap-3 p-4">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3">
          <label className="grid gap-1.5 text-xs font-semibold text-muted-foreground">
            {t(m.projectDefaultModel)}
            <Input name="model" defaultValue={project.defaultModel ?? ""} maxLength={160} />
          </label>
          <Select
            label={t(m.projectDefaultApproval)}
            name="approval"
            defaultValue={project.defaultApprovalMode ?? ""}
            items={[
              { value: "", label: t(m.projectUseDefault) },
              ...approvalMode.options.map((value) => ({
                value,
                label: t(modeLabel[value]),
              })),
            ]}
          />
        </div>
        <RunnerLabelsInput value={labels} onChange={setLabels} disabled={save.isPending} />
        <Button
          type="submit"
          size="sm"
          className="justify-self-start"
          disabled={save.isPending || !requiredLabels.success}
        >
          {t(m.botSettingsSave)}
        </Button>
        {save.isError && (
          <p role="alert" className="text-sm text-destructive">
            {t(m.settingsFailed)}
          </p>
        )}
      </Card>
    </form>
  );
}
