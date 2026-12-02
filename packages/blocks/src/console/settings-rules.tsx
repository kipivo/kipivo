import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import { approvalEffect, approvalTarget } from "@kipivo/protocol";
import { Button, Input, Notice, Select } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useConsole } from "./context";
import { SettingsField } from "./settings-field";

const effects = approvalEffect.options;
const kinds = approvalTarget.shape.kind.options;
const effectLabels = {
  allow: m.settingsAllow,
  block: m.settingsBlock,
} satisfies Record<(typeof effects)[number], typeof m.settingsAllow>;
const kindLabels = {
  tool: m.approvalTargetTool,
  command: m.approvalTargetCommand,
  domain: m.approvalTargetDomain,
} satisfies Record<(typeof kinds)[number], typeof m.approvalTargetTool>;

export function WorkspaceRules({ workspaceId }: { workspaceId: string }) {
  const { client } = useConsole();
  const { t } = useLocale();
  const cache = useQueryClient();
  const [effect, setEffect] = useState<(typeof effects)[number]>("allow");
  const [kind, setKind] = useState<(typeof kinds)[number]>("tool");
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
    <section className="grid gap-3 rounded-panel border border-border bg-card p-4 sm:p-5">
      <h2 className="font-semibold">{t(m.settingsRules)}</h2>
      {list.data?.length ? (
        <ul className="divide-y divide-border">
          {list.data.map((rule) => (
            <li key={rule.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="min-w-0 grow wrap-anywhere">
                {t(effectLabels[rule.effect])} · {t(kindLabels[rule.target.kind])} ·{" "}
                {rule.target.value}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={remove.isPending}
                onClick={() => remove.mutate(rule.id)}
              >
                {t(m.settingsRemove)}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        list.data && <p className="text-sm text-muted-foreground">{t(m.settingsNoRules)}</p>
      )}
      <form
        className="grid items-end gap-3 md:grid-cols-[auto_auto_1fr_auto]"
        onReset={() => {
          setEffect("allow");
          setKind("tool");
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          add.mutate(new FormData(form), { onSuccess: () => form.reset() });
        }}
      >
        <Select
          label={t(m.settingsRuleEffect)}
          name="effect"
          value={effect}
          items={effects.map((value) => ({ value, label: t(effectLabels[value]) }))}
          onValueChange={setEffect}
        />
        <Select
          label={t(m.settingsRuleKind)}
          name="kind"
          value={kind}
          items={kinds.map((value) => ({ value, label: t(kindLabels[value]) }))}
          onValueChange={setKind}
        />
        <SettingsField label={t(m.settingsRuleValue)}>
          {(id) => <Input id={id} name="target" required maxLength={4096} />}
        </SettingsField>
        <Button type="submit" disabled={add.isPending}>
          {t(m.settingsSave)}
        </Button>
      </form>
      {(list.isError || add.isError || remove.isError) && <Notice>{t(m.settingsFailed)}</Notice>}
    </section>
  );
}
