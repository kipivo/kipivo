import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { Button, Checkbox, Input, Notice, Select } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConsole } from "./context";

export function ProjectPathRules({
  workspaceId,
  projectId,
}: {
  workspaceId: string;
  projectId: string;
}) {
  const { client } = useConsole();
  const cache = useQueryClient();
  const { t } = useLocale();
  const [role, setRole] = useState<"owner" | "maintainer">("owner");
  const key = [...keys.workspace(workspaceId), "path-rules", projectId];
  const workspaces = useQuery(client.queries.workspaces());
  const canEdit = workspaces.data?.find(({ id }) => id === workspaceId)?.role === "owner";
  const list = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => client.rpc.projects.listPathRules({ projectId }, { signal }),
  });
  const save = useMutation({
    mutationFn: (data: FormData) =>
      client.rpc.projects.savePathRule({
        projectId,
        globPattern: String(data.get("glob") ?? "").trim(),
        minApproverRole: data.get("role") === "owner" ? "owner" : "maintainer",
        requireManualAsk: data.has("manual"),
      }),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const remove = useMutation({
    mutationFn: (ruleId: string) => client.rpc.projects.removePathRule({ projectId, ruleId }),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  if (!canEdit && !list.data?.length) return null;
  const label = (role: "owner" | "maintainer") =>
    t(role === "owner" ? m.teamRoleOwner : m.teamRoleMaintainer);
  return (
    <section className="grid gap-3 rounded-panel border border-border bg-card p-4 shadow-card">
      <h2 className="font-semibold">{t(m.projectPathRules)}</h2>
      {list.data?.map((rule) => (
        <div
          key={rule.id}
          className="flex flex-wrap items-center gap-3 border-b border-border pb-2 text-sm"
        >
          <code className="wrap-anywhere">{rule.globPattern}</code>
          <span className="text-muted-foreground">{label(rule.minApproverRole)}</span>
          {rule.requireManualAsk && (
            <span className="text-muted-foreground">{t(m.projectPathManual)}</span>
          )}
          {canEdit && (
            <Button size="sm" disabled={remove.isPending} onClick={() => remove.mutate(rule.id)}>
              {t(m.projectPathRemove)}
            </Button>
          )}
        </div>
      ))}
      {canEdit && (
        <form
          className="grid gap-3"
          onReset={() => setRole("owner")}
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            save.mutate(new FormData(form), { onSuccess: () => form.reset() });
          }}
        >
          <label className="grid gap-1 text-sm">
            {t(m.projectPathGlob)}
            <Input name="glob" placeholder="infra/**" required maxLength={200} />
          </label>
          <Select
            label={t(m.projectPathRole)}
            name="role"
            value={role}
            items={[
              { value: "maintainer", label: label("maintainer") },
              { value: "owner", label: label("owner") },
            ]}
            onValueChange={setRole}
          />
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox name="manual" defaultChecked />
            {t(m.projectPathManual)}
          </label>
          <Button type="submit" size="sm" disabled={save.isPending} className="justify-self-start">
            {t(m.projectPathSave)}
          </Button>
        </form>
      )}
      {(list.isError || save.isError || remove.isError) && <Notice>{t(m.settingsFailed)}</Notice>}
    </section>
  );
}
