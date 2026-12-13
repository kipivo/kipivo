import { Select } from "@kipivo/ui/web";
import { ExecutorTest } from "../bot/bot-context-preview";
import type { CoreRpcClient } from "@kipivo/client";
import type { Bot } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { useEffect, useState } from "react";

import { muted, row } from "./assistant-styles";

type API = CoreRpcClient["assistant"];
type Choice = Awaited<ReturnType<API["executors"]>>[number];
export type Selection = { executor: string; resume: boolean; revision: string; key: string };
export function ExecutorPicker({
  modelRevision,
  run,
  rpc,
  bot,
  turnId,
  projectId,
  value,
  onChange,
}: {
  modelRevision?: string;
  run: (id: string) => void;
  rpc: CoreRpcClient;
  bot: Bot;
  turnId: string;
  projectId: string;
  value?: Selection;
  onChange: (value?: Selection) => void;
}) {
  const t = useTranslations();
  const [choices, setChoices] = useState<Choice[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    rpc.assistant
      .executors({ workspaceId: bot.workspaceId, botId: bot.id, turnId, projectId })
      .then(
        (list) => {
          if (live) setChoices(list);
        },
        () => {
          if (live) setError(true);
        },
      );
    return () => {
      live = false;
    };
  }, [rpc, bot, turnId, projectId]);
  const choice = choices.find((c) => c.id === value?.executor);
  return (
    <div className="space-y-1">
      <Select
        label={t("assistant.executor")}
        size="sm"
        className="w-full"
        value={value?.executor ?? "pi"}
        onChange={(nextValue) => {
          const selected = choices.find((c) => c.id === nextValue);
          onChange(
            selected
              ? {
                  key: JSON.stringify([bot.id, turnId, projectId, bot.environment]),
                  executor: selected.id,
                  revision: selected.revision,
                  resume: false,
                }
              : undefined,
          );
        }}
        options={[
          { value: "pi", label: ["Pi ·", bot.modelProfile].join(" ") },
          ...choices.map((c) => ({
            value: c.id,
            label: [
              c.label,
              "·",
              c.binary,
              "·",
              t(c.available ? "assistant.detected" : "assistant.unknown"),
            ].join(" "),
          })),
        ]}
      />
      {error && <p role="alert">{t("assistant.error")}</p>}
      {(!value || choice) && (
        <ExecutorTest
          key={choice?.revision ?? modelRevision ?? bot.modelProfile}
          modelRevision={modelRevision}
          rpc={rpc}
          bot={bot}
          projectId={projectId}
          turnId={turnId}
          choice={choice}
          run={run}
        />
      )}
      {choice && <p className={muted}>{t("assistant.sandbox")}</p>}
      {choice?.session && value && (
        <label className={row}>
          <input
            type="checkbox"
            checked={value.resume}
            onChange={(e) => onChange({ ...value, resume: e.target.checked })}
          />
          {t("assistant.reuse")}
        </label>
      )}
    </div>
  );
}
