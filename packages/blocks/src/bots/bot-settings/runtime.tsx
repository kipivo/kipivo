import { parseLabelInput, RunnerLabelsInput } from "../../runner-labels";
import { keys } from "@kipivo/client/react";
import type { RpcInput } from "@kipivo/protocol";
import { Button, useToast } from "@kipivo/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useMessages } from "../../shared";
import { useConsole } from "../../console";
import {
  SettingsError,
  SettingsField,
  SettingsListStatus,
  SettingsSection,
  selectClass,
} from "./shared";
import type { Bot } from "./shared";

type Update = RpcInput["bots"]["update"];
type Draft = Pick<Update, "runtimeMode" | "preferredRunnerId" | "defaultExecutor">;

export function BotRuntimeSettings({ bot }: { bot: Bot }) {
  const { client } = useConsole();
  const { t } = useMessages();
  const cache = useQueryClient();
  const toast = useToast();
  const formId = useId();
  const [draft, setDraft] = useState<Draft>({});
  const [labelText, setLabelText] = useState(bot.requiredLabels?.join(" ") ?? "");
  const labels = parseLabelInput(labelText);
  const labelsChanged =
    labels.success && labels.data.join(" ") !== (bot.requiredLabels ?? []).join(" ");
  const { id: botId, workspaceId } = bot;
  const mode = draft.runtimeMode ?? bot.runtimeMode;
  const local = mode === "runner_executor";
  const runnerId =
    draft.preferredRunnerId === undefined ? bot.preferredRunnerId : draft.preferredRunnerId;
  const executor = draft.defaultExecutor ?? bot.defaultExecutor;
  const runtime = useQuery({
    queryKey: [...keys.workspace(workspaceId), "bot-runtime-options"],
    queryFn: ({ signal }) => client.rpc.bots.runtimeOptions({ workspaceId }, { signal }),
  });
  const runnerQuery = useQuery({ ...client.queries.runners(workspaceId), enabled: local });
  const runners = runnerQuery.data?.filter(({ kind }) => kind === "local") ?? [];
  const runner = runners.find(({ id }) => id === runnerId);
  const advertised = runnerId
    ? (runner?.capabilities?.executors ?? [])
    : runners.flatMap(({ capabilities }) => capabilities?.executors ?? []);
  const executors = [...new Set(advertised)].sort();
  const executorUnavailable = executors.length > 0 && !executors.includes(executor);
  const changed =
    labelsChanged ||
    mode !== bot.runtimeMode ||
    (local && (runnerId !== bot.preferredRunnerId || executor !== bot.defaultExecutor));
  const needsExecutor =
    local &&
    executorUnavailable &&
    (runnerId !== bot.preferredRunnerId || executor !== bot.defaultExecutor);
  const save = useMutation({
    mutationFn: (input: Update) => client.rpc.bots.update(input),
    onSuccess: (updated) => {
      cache.setQueryData(keys.bot(workspaceId, botId), updated);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      setDraft({});
      toast({ title: t("botRuntime.saved") });
    },
  });
  const cloudEnabled = runtime.data?.cloudEnabled === true;
  const canSave =
    labels.success && changed && !save.isPending && !needsExecutor && (local || cloudEnabled);
  const cloudHint = cloudEnabled
    ? "botRuntime.cloudHint"
    : runtime.isPending
      ? "mobile.loading"
      : runtime.isError
        ? "botRuntime.cloudCheckFailed"
        : "botRuntime.cloudUnavailable";

  function saveSettings() {
    if (!canSave) return;
    save.mutate({
      botId,
      runtimeMode: mode,
      ...(labelsChanged && { requiredLabels: labels.data }),
      ...(local && runnerId !== bot.preferredRunnerId && { preferredRunnerId: runnerId }),
      ...(local && executor !== bot.defaultExecutor && { defaultExecutor: executor }),
    });
  }

  return (
    <SettingsSection title="botSettings.runtime" description="botSettings.runtimeHint">
      <form
        method="post"
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          saveSettings();
        }}
      >
        <RunnerLabelsInput value={labelText} onChange={setLabelText} disabled={save.isPending} />
        <fieldset className="grid gap-2" disabled={save.isPending}>
          <legend className="sr-only">{t("botSettings.runtime")}</legend>
          {(
            [
              ["runner_executor", "botRuntime.local", "botRuntime.localHint", false],
              ["cloud_pi", "botRuntime.cloud", cloudHint, !cloudEnabled],
            ] as const
          ).map(([value, label, hint, disabled]) => (
            <label
              key={value}
              className="flex items-start gap-3 rounded-control border border-line px-3 py-2.5 has-checked:bg-raised/50 has-disabled:opacity-70"
            >
              <input
                type="radio"
                name="runtimeMode"
                value={value}
                checked={mode === value}
                disabled={disabled}
                onChange={() => setDraft((current) => ({ ...current, runtimeMode: value }))}
                aria-labelledby={`${formId}-${value}-label`}
                aria-describedby={`${formId}-${value}-hint`}
                className="mt-1 size-4 shrink-0 accent-primary"
              />
              <span className="grid gap-1">
                <span id={`${formId}-${value}-label`} className="text-sm font-medium">
                  {t(label)}
                </span>
                <span id={`${formId}-${value}-hint`} className="text-sm text-muted-foreground">
                  {t(hint)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {runtime.isError && (
          <Button size="sm" className="justify-self-start" onClick={() => void runtime.refetch()}>
            {t("common.tryAgain")}
          </Button>
        )}
        {local && (
          <>
            <SettingsListStatus
              pending={runnerQuery.isPending}
              error={runnerQuery.error}
              retry={() => void runnerQuery.refetch()}
            />
            <SettingsField label="botRuntime.preferredRunner" hint="botRuntime.preferredRunnerHint">
              {(field) => (
                <select
                  {...field}
                  name="preferredRunnerId"
                  className={selectClass}
                  value={runnerId ?? ""}
                  disabled={save.isPending || !runnerQuery.data}
                  onChange={(event) => {
                    const preferredRunnerId = event.target.value || null;
                    setDraft((current) => ({ ...current, preferredRunnerId }));
                  }}
                >
                  <option value="">{t("botRuntime.automaticRunner")}</option>
                  {runnerId && !runner && (
                    <option value={runnerId}>{t("botRuntime.runnerUnavailable")}</option>
                  )}
                  {runners.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {t(item.online ? "mobile.online" : "mobile.offline")}
                    </option>
                  ))}
                </select>
              )}
            </SettingsField>
            {executors.length ? (
              <SettingsField label="command.executor">
                {(field) => (
                  <select
                    {...field}
                    name="defaultExecutor"
                    className={selectClass}
                    value={executorUnavailable ? "" : executor}
                    disabled={save.isPending}
                    onChange={(event) => {
                      const defaultExecutor = event.target.value;
                      setDraft((current) => ({ ...current, defaultExecutor }));
                    }}
                  >
                    {executorUnavailable && (
                      <option value="" disabled>
                        {t("command.selectExecutor")}
                      </option>
                    )}
                    {executors.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                )}
              </SettingsField>
            ) : (
              runnerQuery.isSuccess && (
                <p className="text-sm text-muted-foreground">{t("botRuntime.noExecutors")}</p>
              )
            )}
            {bot.sandboxComputerId && (
              <p className="text-sm text-muted-foreground">{t("botRuntime.sandboxAssigned")}</p>
            )}
          </>
        )}
        <SettingsError error={save.error} />
        <Button type="submit" variant="primary" className="justify-self-end" disabled={!canSave}>
          {t(save.isPending ? "botSettings.saving" : "botSettings.save")}
        </Button>
      </form>
    </SettingsSection>
  );
}
