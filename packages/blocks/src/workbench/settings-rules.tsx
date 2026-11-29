import { keys } from "@kipivo/client/react";
import { approvalEffect, approvalTarget } from "@kipivo/protocol";
import { Button, Input, Notice } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMessages } from "../shared";
import { useWorkbench } from "./context";
import { control, SettingsField } from "./settings-field";

export function WorkspaceRules({ workspaceId }: { workspaceId: string }) {
  const { client } = useWorkbench();
  const { t } = useMessages();
  const cache = useQueryClient();
  const refresh = () => cache.invalidateQueries({ queryKey: keys.approvalRules(workspaceId) });
  const list = useQuery(client.queries.approvalRules(workspaceId));
  const add = useMutation({
    mutationFn: (form: FormData) =>
      client.rpc.approvalRules.upsert({
        workspaceId,
        target: approvalTarget.parse({ kind: form.get("kind"), value: form.get("target") }),
        effect: approvalEffect.parse(form.get("effect")),
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (ruleId: string) => client.rpc.approvalRules.remove({ ruleId }),
    onSuccess: refresh,
  });
  return (
    <section className="grid gap-3 rounded-panel border p-4">
      <h2 className="font-semibold">{t("settings.rules")}</h2>
      {list.data?.length ? (
        <ul className="divide-y">
          {list.data.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="min-w-0 grow wrap-anywhere">
                {t(`settings.${rule.effect}`)} · {t(`approval.target.${rule.target.kind}`)} ·{" "}
                {rule.target.value}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={remove.isPending}
                onClick={() => remove.mutate(rule.id)}
              >
                {t("settings.remove")}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        list.data && <p className="text-sm text-muted-foreground">{t("settings.noRules")}</p>
      )}
      <form
        className="grid items-end gap-3 md:grid-cols-[auto_auto_1fr_auto]"
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          add.mutate(new FormData(form), { onSuccess: () => form.reset() });
        }}
      >
        <SettingsField label={t("settings.ruleEffect")}>
          {(id) => (
            <select id={id} name="effect" className={control}>
              {approvalEffect.options.map((effect) => (
                <option key={effect} value={effect}>
                  {t(`settings.${effect}`)}
                </option>
              ))}
            </select>
          )}
        </SettingsField>
        <SettingsField label={t("settings.ruleKind")}>
          {(id) => (
            <select id={id} name="kind" className={control}>
              {approvalTarget.shape.kind.options.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`approval.target.${kind}`)}
                </option>
              ))}
            </select>
          )}
        </SettingsField>
        <SettingsField label={t("settings.ruleValue")}>
          {(id) => <Input id={id} name="target" required maxLength={4096} />}
        </SettingsField>
        <Button type="submit" disabled={add.isPending}>
          {t("settings.save")}
        </Button>
      </form>
      {(list.isError || add.isError || remove.isError) && <Notice>{t("settings.failed")}</Notice>}
    </section>
  );
}
